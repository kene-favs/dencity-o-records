require('dotenv').config();
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool, types } = require('pg');

// ---------- config ----------
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is missing. Copy .env.example to .env and fill it in.');
  process.exit(1);
}
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 20) {
  console.error('JWT_SECRET is missing or too short (use 20+ random characters).');
  process.exit(1);
}
const JWT_SECRET = process.env.JWT_SECRET;
const PROD = process.env.NODE_ENV === 'production';

// numbers come back as numbers, not strings
types.setTypeParser(1700, (v) => parseFloat(v)); // NUMERIC
types.setTypeParser(20, (v) => parseInt(v, 10)); // BIGINT
types.setTypeParser(1082, (v) => v); // DATE stays 'YYYY-MM-DD'

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  max: 8,
});

// ---------- permissions ----------
// Admins always have all of these. Staff only have the ones the admin switches on.
const PERMISSIONS = {
  record_sales: 'Record sales',
  override_price: 'Change the price when selling',
  edit_sales: 'Edit past sales',
  delete_sales: 'Delete sales',
  manage_products: 'Add and edit products and prices',
  delete_products: 'Delete (archive) products',
  receive_stock: 'Add new stock that arrives',
  adjust_stock: 'Correct stock counts',
  handle_inquiries: 'Add and manage inquiries',
  view_reports: 'See reports, profit and cost prices',
};
const can = (user, perm) => user.role === 'admin' || user.permissions[perm] === true;

// ---------- small helpers ----------
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (m) => new HttpError(400, m);
const forbidden = (m = 'You do not have permission to do that.') => new HttpError(403, m);
const notFound = (m = 'Not found.') => new HttpError(404, m);

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v) => {
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
};
const money = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1e12) return null;
  return Math.round(n * 100) / 100;
};
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    try {
      await c.query('ROLLBACK');
    } catch (_) {}
    throw e;
  } finally {
    c.release();
  }
}

async function audit(db, user, action, entity, entityId, details = {}) {
  await db.query(
    'INSERT INTO audit_log (user_id, user_name, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5,$6)',
    [user ? user.id : null, user ? user.name : '', action, entity, entityId || null, JSON.stringify(details)]
  );
}

async function moveStock(c, productId, change, reason, refId, note, userId) {
  const r = await c.query('UPDATE products SET quantity = quantity + $2 WHERE id = $1 RETURNING quantity', [productId, change]);
  await c.query(
    'INSERT INTO stock_movements (product_id, change, reason, ref_id, note, balance, user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [productId, change, reason, refId || null, note || '', r.rows[0].quantity, userId]
  );
  return r.rows[0].quantity;
}

const todaySql = "(now() AT TIME ZONE 'Africa/Lagos')::date";

// ---------- app ----------
const app = express();
app.set('trust proxy', 1);
app.use(helmet());
app.use(express.json({ limit: '200kb' }));
app.use(cookieParser());

app.get('/healthz', (req, res) => res.json({ ok: true }));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please wait 15 minutes and try again.' },
});

function cookieOptions() {
  return { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 7 * 24 * 3600 * 1000, path: '/' };
}

function publicUser(u) {
  const perms = {};
  for (const k of Object.keys(PERMISSIONS)) perms[k] = can(u, k);
  return { id: u.id, name: u.name, username: u.username, role: u.role, permissions: perms };
}

// ---------- auth ----------
app.post(
  '/api/login',
  loginLimiter,
  wrap(async (req, res) => {
    const username = str(req.body.username, 60);
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const { rows } = await pool.query('SELECT * FROM users WHERE lower(username) = lower($1)', [username]);
    const u = rows[0];
    // compare even when the user is missing, so response time does not reveal usernames
    const ok = await bcrypt.compare(password, u ? u.password_hash : '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali');
    if (!u || !ok) throw new HttpError(401, 'Wrong username or password.');
    if (!u.active) throw new HttpError(403, 'This account has been switched off. Please ask the admin.');
    const token = jwt.sign({ id: u.id }, JWT_SECRET, { expiresIn: '7d' });
    res.cookie('token', token, cookieOptions());
    res.json({ user: publicUser(u) });
  })
);

app.post('/api/logout', (req, res) => {
  res.clearCookie('token', { path: '/' });
  res.json({ ok: true });
});

// everything below needs a valid login; the user is re-read from the database every time,
// so permission changes and switched-off accounts take effect immediately
app.use(
  '/api',
  wrap(async (req, res, next) => {
    const token = req.cookies && req.cookies.token;
    if (!token) throw new HttpError(401, 'Please log in.');
    let payload;
    try {
      payload = jwt.verify(token, JWT_SECRET);
    } catch (_) {
      throw new HttpError(401, 'Your login has expired. Please log in again.');
    }
    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [payload.id]);
    const u = rows[0];
    if (!u || !u.active) throw new HttpError(401, 'Please log in.');
    req.user = u;
    next();
  })
);

const need = (perm) => (req, res, next) => (can(req.user, perm) ? next() : next(forbidden()));
const needAny = (...perms) => (req, res, next) => (perms.some((p) => can(req.user, p)) ? next() : next(forbidden()));
const needAdmin = (req, res, next) => (req.user.role === 'admin' ? next() : next(forbidden('Admin only.')));

app.get('/api/me', (req, res) => res.json({ user: publicUser(req.user), permission_labels: PERMISSIONS }));

app.post(
  '/api/me/password',
  wrap(async (req, res) => {
    const current = typeof req.body.current === 'string' ? req.body.current : '';
    const next = typeof req.body.next === 'string' ? req.body.next : '';
    if (next.length < 8) throw bad('The new password must be at least 8 characters.');
    if (!(await bcrypt.compare(current, req.user.password_hash))) throw bad('Your current password is wrong.');
    const hash = await bcrypt.hash(next, 12);
    await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, req.user.id]);
    await audit(pool, req.user, 'password_changed', 'user', req.user.id);
    res.json({ ok: true });
  })
);

// ---------- staff (admin only) ----------
function cleanPermissions(input) {
  const out = {};
  for (const k of Object.keys(PERMISSIONS)) out[k] = !!(input && input[k] === true);
  return out;
}

app.get(
  '/api/users',
  needAdmin,
  wrap(async (req, res) => {
    const { rows } = await pool.query(
      'SELECT id, name, username, role, active, permissions, created_at FROM users ORDER BY role, lower(name)'
    );
    res.json({ users: rows, permission_labels: PERMISSIONS });
  })
);

app.post(
  '/api/users',
  needAdmin,
  wrap(async (req, res) => {
    const name = str(req.body.name, 80);
    const username = str(req.body.username, 40);
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const role = req.body.role === 'admin' ? 'admin' : 'staff';
    if (!name || !username) throw bad('Name and username are required.');
    if (!/^[A-Za-z0-9._-]+$/.test(username)) throw bad('Username can only use letters, numbers, dot, dash and underscore.');
    if (password.length < 8) throw bad('Password must be at least 8 characters.');
    const hash = await bcrypt.hash(password, 12);
    try {
      const { rows } = await pool.query(
        'INSERT INTO users (name, username, password_hash, role, permissions) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [name, username, hash, role, JSON.stringify(cleanPermissions(req.body.permissions))]
      );
      await audit(pool, req.user, 'staff_created', 'user', rows[0].id, { name, username, role });
      res.json({ id: rows[0].id });
    } catch (e) {
      if (e.code === '23505') throw bad('That username is already taken.');
      throw e;
    }
  })
);

app.put(
  '/api/users/:id',
  needAdmin,
  wrap(async (req, res) => {
    const id = int(req.params.id);
    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
    const u = rows[0];
    if (!u) throw notFound('Staff member not found.');

    const name = req.body.name !== undefined ? str(req.body.name, 80) : u.name;
    const role = req.body.role !== undefined ? (req.body.role === 'admin' ? 'admin' : 'staff') : u.role;
    const active = req.body.active !== undefined ? !!req.body.active : u.active;
    const permissions = req.body.permissions !== undefined ? cleanPermissions(req.body.permissions) : u.permissions;
    if (!name) throw bad('Name is required.');

    if (id === req.user.id && (role !== 'admin' || !active)) {
      throw bad('You cannot remove your own admin access or switch yourself off.');
    }
    let hash = u.password_hash;
    if (req.body.password) {
      if (typeof req.body.password !== 'string' || req.body.password.length < 8) throw bad('Password must be at least 8 characters.');
      hash = await bcrypt.hash(req.body.password, 12);
    }
    await pool.query('UPDATE users SET name=$1, role=$2, active=$3, permissions=$4, password_hash=$5 WHERE id=$6', [
      name,
      role,
      active,
      JSON.stringify(permissions),
      hash,
      id,
    ]);
    await audit(pool, req.user, 'staff_updated', 'user', id, {
      name,
      role,
      active,
      permissions,
      password_reset: !!req.body.password,
    });
    res.json({ ok: true });
  })
);

// ---------- products ----------
const CATEGORIES = ['Tyre', 'Tube', 'Other'];

function productName(b) {
  const given = str(b.name, 120);
  if (given) return given;
  return [str(b.brand, 60), str(b.size, 40), str(b.category, 20)].filter(Boolean).join(' ');
}

function showCost(user) {
  return can(user, 'view_reports') || can(user, 'manage_products');
}

app.get(
  '/api/products',
  wrap(async (req, res) => {
    const { rows } = await pool.query(
      'SELECT id, name, category, brand, size, buy_price, sell_price, quantity, low_stock_level FROM products WHERE active ORDER BY category, lower(name)'
    );
    const withCost = showCost(req.user);
    res.json({
      products: rows.map((p) => {
        if (!withCost) delete p.buy_price;
        return p;
      }),
    });
  })
);

app.post(
  '/api/products',
  need('manage_products'),
  wrap(async (req, res) => {
    const b = req.body;
    const name = productName(b);
    const category = CATEGORIES.includes(b.category) ? b.category : 'Tyre';
    const sell = money(b.sell_price);
    const buy = b.buy_price === undefined || b.buy_price === '' ? 0 : money(b.buy_price);
    const qty = b.quantity === undefined || b.quantity === '' ? 0 : int(b.quantity);
    const low = b.low_stock_level === undefined || b.low_stock_level === '' ? 5 : int(b.low_stock_level);
    if (!name) throw bad('Give the product a name, or fill in brand and size.');
    if (sell === null) throw bad('Enter a valid selling price.');
    if (buy === null) throw bad('Enter a valid buying price.');
    if (qty === null || qty < 0) throw bad('Quantity must be 0 or more.');
    if (low === null || low < 0) throw bad('Low-stock level must be 0 or more.');
    const id = await tx(async (c) => {
      try {
        const r = await c.query(
          'INSERT INTO products (name, category, brand, size, buy_price, sell_price, low_stock_level, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
          [name, category, str(b.brand, 60), str(b.size, 40), buy, sell, low, req.user.id]
        );
        const pid = r.rows[0].id;
        if (qty > 0) await moveStock(c, pid, qty, 'opening', null, 'Opening stock', req.user.id);
        await audit(c, req.user, 'product_created', 'product', pid, { name, sell_price: sell, buy_price: buy, quantity: qty });
        return pid;
      } catch (e) {
        if (e.code === '23505') throw bad('A product with that name already exists.');
        throw e;
      }
    });
    res.json({ id });
  })
);

app.put(
  '/api/products/:id',
  need('manage_products'),
  wrap(async (req, res) => {
    const id = int(req.params.id);
    const b = req.body;
    await tx(async (c) => {
      const { rows } = await c.query('SELECT * FROM products WHERE id = $1 AND active FOR UPDATE', [id]);
      const p = rows[0];
      if (!p) throw notFound('Product not found.');
      const name = b.name !== undefined || b.brand !== undefined || b.size !== undefined ? productName({ ...p, ...b }) : p.name;
      const category = b.category !== undefined ? (CATEGORIES.includes(b.category) ? b.category : p.category) : p.category;
      const sell = b.sell_price !== undefined ? money(b.sell_price) : p.sell_price;
      const buy = b.buy_price !== undefined ? money(b.buy_price) : p.buy_price;
      const low = b.low_stock_level !== undefined ? int(b.low_stock_level) : p.low_stock_level;
      if (!name) throw bad('Product name is required.');
      if (sell === null || buy === null) throw bad('Enter valid prices.');
      if (low === null || low < 0) throw bad('Low-stock level must be 0 or more.');
      try {
        await c.query(
          'UPDATE products SET name=$1, category=$2, brand=$3, size=$4, buy_price=$5, sell_price=$6, low_stock_level=$7 WHERE id=$8',
          [name, category, b.brand !== undefined ? str(b.brand, 60) : p.brand, b.size !== undefined ? str(b.size, 40) : p.size, buy, sell, low, id]
        );
      } catch (e) {
        if (e.code === '23505') throw bad('A product with that name already exists.');
        throw e;
      }
      await audit(c, req.user, 'product_updated', 'product', id, {
        before: { name: p.name, sell_price: p.sell_price, buy_price: p.buy_price, low_stock_level: p.low_stock_level },
        after: { name, sell_price: sell, buy_price: buy, low_stock_level: low },
      });
    });
    res.json({ ok: true });
  })
);

// "Delete" archives the product: it disappears from lists but old sales and stock history stay correct.
app.delete(
  '/api/products/:id',
  need('delete_products'),
  wrap(async (req, res) => {
    const id = int(req.params.id);
    const { rows } = await pool.query('UPDATE products SET active = FALSE WHERE id = $1 AND active RETURNING name, quantity', [id]);
    if (!rows[0]) throw notFound('Product not found.');
    await audit(pool, req.user, 'product_deleted', 'product', id, rows[0]);
    res.json({ ok: true });
  })
);

// ---------- stock ----------
app.post(
  '/api/stock/receive',
  need('receive_stock'),
  wrap(async (req, res) => {
    const pid = int(req.body.product_id);
    const qty = int(req.body.quantity);
    if (!pid) throw bad('Choose a product.');
    if (!qty || qty < 1 || qty > 100000) throw bad('Quantity must be a whole number of 1 or more.');
    const note = str(req.body.note, 200);
    const balance = await tx(async (c) => {
      const { rows } = await c.query('SELECT id, name FROM products WHERE id = $1 AND active FOR UPDATE', [pid]);
      if (!rows[0]) throw notFound('Product not found.');
      const bal = await moveStock(c, pid, qty, 'restock', null, note, req.user.id);
      await audit(c, req.user, 'stock_received', 'product', pid, { name: rows[0].name, quantity: qty, note, balance: bal });
      return bal;
    });
    res.json({ balance });
  })
);

app.post(
  '/api/stock/adjust',
  need('adjust_stock'),
  wrap(async (req, res) => {
    const pid = int(req.body.product_id);
    const counted = int(req.body.counted);
    const note = str(req.body.note, 200);
    if (!pid) throw bad('Choose a product.');
    if (counted === null || counted < 0 || counted > 1000000) throw bad('Enter the counted quantity (0 or more).');
    if (!note) throw bad('Please write a short reason for the correction.');
    const balance = await tx(async (c) => {
      const { rows } = await c.query('SELECT id, name, quantity FROM products WHERE id = $1 AND active FOR UPDATE', [pid]);
      const p = rows[0];
      if (!p) throw notFound('Product not found.');
      const change = counted - p.quantity;
      if (change === 0) return p.quantity;
      const bal = await moveStock(c, pid, change, 'adjustment', null, note, req.user.id);
      await audit(c, req.user, 'stock_adjusted', 'product', pid, { name: p.name, from: p.quantity, to: counted, note });
      return bal;
    });
    res.json({ balance });
  })
);

app.get(
  '/api/stock/movements',
  needAny('receive_stock', 'adjust_stock', 'manage_products', 'view_reports'),
  wrap(async (req, res) => {
    const pid = int(req.query.product_id);
    const params = [];
    let where = '';
    if (pid) {
      params.push(pid);
      where = 'WHERE m.product_id = $1';
    }
    const { rows } = await pool.query(
      `SELECT m.id, m.product_id, p.name AS product_name, m.change, m.reason, m.note, m.balance, m.created_at, u.name AS staff_name
       FROM stock_movements m JOIN products p ON p.id = m.product_id LEFT JOIN users u ON u.id = m.user_id
       ${where} ORDER BY m.id DESC LIMIT 200`,
      params
    );
    res.json({ movements: rows });
  })
);

// ---------- sales ----------
const PAYMENTS = ['cash', 'transfer', 'pos'];

function normItems(raw) {
  if (!Array.isArray(raw) || raw.length === 0) throw bad('Add at least one item to the sale.');
  if (raw.length > 50) throw bad('Too many items in one sale (maximum 50).');
  const seen = new Set();
  return raw.map((it) => {
    const pid = int(it && it.product_id);
    const qty = int(it && it.quantity);
    if (!pid || !qty || qty < 1 || qty > 100000) throw bad('Each item needs a product and a quantity of 1 or more.');
    if (seen.has(pid)) throw bad('The same product is listed twice. Combine them into one line.');
    seen.add(pid);
    let price = null;
    if (it.unit_price !== undefined && it.unit_price !== null && it.unit_price !== '') {
      price = money(it.unit_price);
      if (price === null) throw bad('Enter valid prices.');
    }
    return { product_id: pid, quantity: qty, unit_price: price };
  });
}

function saleHeader(b) {
  const payment = PAYMENTS.includes(b.payment_method) ? b.payment_method : 'cash';
  return {
    customer_name: str(b.customer_name, 100),
    customer_phone: str(b.customer_phone, 30),
    payment_method: payment,
    note: str(b.note, 300),
  };
}

app.get(
  '/api/sales',
  needAny('record_sales', 'edit_sales', 'delete_sales', 'view_reports'),
  wrap(async (req, res) => {
    const full = can(req.user, 'view_reports');
    const today = (await pool.query(`SELECT ${todaySql} AS d`)).rows[0].d;
    const toIso = (d) => d;
    let to = isDate(req.query.to) ? req.query.to : toIso(today);
    let from = isDate(req.query.from) ? req.query.from : toIso(today);
    if (!full) {
      // without report access, staff only see the last 7 days
      const min = (await pool.query(`SELECT (${todaySql} - 6)::date AS d`)).rows[0].d;
      if (from < min) from = min;
    }
    const { rows } = await pool.query(
      `SELECT s.id, s.sale_date, s.customer_name, s.customer_phone, s.payment_method, s.total, s.note, s.created_at, s.updated_at,
              u.name AS staff_name,
              (SELECT json_agg(json_build_object('product_id', i.product_id, 'name', i.product_name, 'quantity', i.quantity, 'unit_price', i.unit_price) ORDER BY i.id)
                 FROM sale_items i WHERE i.sale_id = s.id) AS items
       FROM sales s LEFT JOIN users u ON u.id = s.created_by
       WHERE s.sale_date BETWEEN $1 AND $2
       ORDER BY s.sale_date DESC, s.id DESC LIMIT 300`,
      [from, to]
    );
    res.json({ sales: rows, from, to });
  })
);

app.post(
  '/api/sales',
  need('record_sales'),
  wrap(async (req, res) => {
    const b = req.body;
    const items = normItems(b.items);
    const head = saleHeader(b);
    const id = await tx(async (c) => {
      const today = (await c.query(`SELECT ${todaySql} AS d`)).rows[0].d;
      let date = today;
      if (b.sale_date && b.sale_date !== today) {
        if (!isDate(b.sale_date)) throw bad('Invalid date.');
        if (!can(req.user, 'edit_sales')) throw forbidden('You are not allowed to record sales for another date.');
        if (b.sale_date > today) throw bad('The sale date cannot be in the future.');
        date = b.sale_date;
      }
      const ids = items.map((i) => i.product_id);
      const { rows: prods } = await c.query('SELECT * FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE', [ids]);
      const pm = new Map(prods.map((p) => [p.id, p]));
      let total = 0;
      const lines = items.map((it) => {
        const p = pm.get(it.product_id);
        if (!p || !p.active) throw bad('A product in this sale no longer exists. Refresh and try again.');
        if (p.quantity < it.quantity) {
          throw bad(`Not enough stock for ${p.name}: ${p.quantity} in stock, ${it.quantity} requested. Add the new stock first.`);
        }
        let price = p.sell_price;
        if (it.unit_price !== null && it.unit_price !== p.sell_price) {
          if (!can(req.user, 'override_price')) {
            throw forbidden(`You are not allowed to change the price of ${p.name}. Ask the admin.`);
          }
          price = it.unit_price;
        }
        total += price * it.quantity;
        return { p, quantity: it.quantity, price };
      });
      total = Math.round(total * 100) / 100;
      const s = await c.query(
        `INSERT INTO sales (sale_date, customer_name, customer_phone, payment_method, total, amount_paid, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$5,$6,$7) RETURNING id`,
        [date, head.customer_name, head.customer_phone, head.payment_method, total, head.note, req.user.id]
      );
      const sid = s.rows[0].id;
      for (const l of lines) {
        await c.query(
          'INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, unit_cost) VALUES ($1,$2,$3,$4,$5,$6)',
          [sid, l.p.id, l.p.name, l.quantity, l.price, l.p.buy_price]
        );
        await moveStock(c, l.p.id, -l.quantity, 'sale', sid, '', req.user.id);
      }
      await audit(c, req.user, 'sale_created', 'sale', sid, { total, items: lines.map((l) => ({ name: l.p.name, quantity: l.quantity, price: l.price })) });
      return sid;
    });
    res.json({ id });
  })
);

app.put(
  '/api/sales/:id',
  need('edit_sales'),
  wrap(async (req, res) => {
    const sid = int(req.params.id);
    const b = req.body;
    const items = normItems(b.items);
    const head = saleHeader(b);
    await tx(async (c) => {
      const { rows: sr } = await c.query('SELECT * FROM sales WHERE id = $1 FOR UPDATE', [sid]);
      const sale = sr[0];
      if (!sale) throw notFound('Sale not found.');
      const { rows: oldItems } = await c.query('SELECT * FROM sale_items WHERE sale_id = $1', [sid]);
      const today = (await c.query(`SELECT ${todaySql} AS d`)).rows[0].d;
      let date = sale.sale_date;
      if (b.sale_date) {
        if (!isDate(b.sale_date)) throw bad('Invalid date.');
        if (b.sale_date > today) throw bad('The sale date cannot be in the future.');
        date = b.sale_date;
      }
      const ids = [...new Set([...oldItems.map((i) => i.product_id), ...items.map((i) => i.product_id)])];
      const { rows: prods } = await c.query('SELECT * FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE', [ids]);
      const pm = new Map(prods.map((p) => [p.id, p]));
      const oldMap = new Map(oldItems.map((i) => [i.product_id, i]));
      const newMap = new Map(items.map((i) => [i.product_id, i]));

      // stock change per product: what the old sale took minus what the edited sale takes
      let total = 0;
      const lines = items.map((it) => {
        const p = pm.get(it.product_id);
        const old = oldMap.get(it.product_id);
        if (!p || (!p.active && !old)) throw bad('A product in this sale no longer exists. Refresh and try again.');
        const price = it.unit_price !== null ? it.unit_price : old ? old.unit_price : p.sell_price;
        total += price * it.quantity;
        return { p, quantity: it.quantity, price, cost: old ? old.unit_cost : p.buy_price };
      });
      total = Math.round(total * 100) / 100;

      for (const pid of ids) {
        const p = pm.get(pid);
        const oldQty = oldMap.has(pid) ? oldMap.get(pid).quantity : 0;
        const newQty = newMap.has(pid) ? newMap.get(pid).quantity : 0;
        const delta = oldQty - newQty; // positive = stock goes back up
        if (delta < 0 && p.quantity + delta < 0) {
          throw bad(`Not enough stock for ${p.name}: ${p.quantity} in stock, ${-delta} more needed.`);
        }
      }
      for (const pid of ids) {
        const oldQty = oldMap.has(pid) ? oldMap.get(pid).quantity : 0;
        const newQty = newMap.has(pid) ? newMap.get(pid).quantity : 0;
        const delta = oldQty - newQty;
        if (delta !== 0) await moveStock(c, pid, delta, 'sale_edit', sid, `Sale #${sid} edited`, req.user.id);
      }
      await c.query('DELETE FROM sale_items WHERE sale_id = $1', [sid]);
      for (const l of lines) {
        await c.query(
          'INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, unit_cost) VALUES ($1,$2,$3,$4,$5,$6)',
          [sid, l.p.id, l.p.name, l.quantity, l.price, l.cost]
        );
      }
      await c.query(
        `UPDATE sales SET sale_date=$1, customer_name=$2, customer_phone=$3, payment_method=$4, total=$5, amount_paid=$5, note=$6,
           updated_by=$7, updated_at=now() WHERE id=$8`,
        [date, head.customer_name, head.customer_phone, head.payment_method, total, head.note, req.user.id, sid]
      );
      await audit(c, req.user, 'sale_edited', 'sale', sid, {
        before: { total: sale.total, items: oldItems.map((i) => ({ name: i.product_name, quantity: i.quantity, price: i.unit_price })) },
        after: { total, items: lines.map((l) => ({ name: l.p.name, quantity: l.quantity, price: l.price })) },
      });
    });
    res.json({ ok: true });
  })
);

app.delete(
  '/api/sales/:id',
  need('delete_sales'),
  wrap(async (req, res) => {
    const sid = int(req.params.id);
    await tx(async (c) => {
      const { rows: sr } = await c.query('SELECT * FROM sales WHERE id = $1 FOR UPDATE', [sid]);
      const sale = sr[0];
      if (!sale) throw notFound('Sale not found.');
      const { rows: its } = await c.query('SELECT * FROM sale_items WHERE sale_id = $1 ORDER BY product_id', [sid]);
      await c.query('SELECT id FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE', [its.map((i) => i.product_id)]);
      for (const i of its) await moveStock(c, i.product_id, i.quantity, 'sale_delete', sid, `Sale #${sid} deleted`, req.user.id);
      await c.query('DELETE FROM sales WHERE id = $1', [sid]);
      await audit(c, req.user, 'sale_deleted', 'sale', sid, {
        total: sale.total,
        date: sale.sale_date,
        items: its.map((i) => ({ name: i.product_name, quantity: i.quantity, price: i.unit_price })),
      });
    });
    res.json({ ok: true });
  })
);

// ---------- inquiries ----------
const STATUSES = ['open', 'followed_up', 'closed'];

app.get(
  '/api/inquiries',
  wrap(async (req, res) => {
    const status = STATUSES.includes(req.query.status) ? req.query.status : null;
    const { rows } = await pool.query(
      `SELECT i.*, u.name AS staff_name FROM inquiries i LEFT JOIN users u ON u.id = i.created_by
       WHERE ($1::text IS NULL OR i.status = $1) ORDER BY (i.status = 'closed'), i.id DESC LIMIT 300`,
      [status]
    );
    res.json({ inquiries: rows });
  })
);

app.post(
  '/api/inquiries',
  need('handle_inquiries'),
  wrap(async (req, res) => {
    const b = req.body;
    const product_text = str(b.product_text, 200);
    const customer_name = str(b.customer_name, 100);
    if (!product_text && !customer_name) throw bad('Write who asked and/or what they asked for.');
    const { rows } = await pool.query(
      'INSERT INTO inquiries (customer_name, phone, product_text, note, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [customer_name, str(b.phone, 30), product_text, str(b.note, 500), req.user.id]
    );
    res.json({ id: rows[0].id });
  })
);

app.put(
  '/api/inquiries/:id',
  need('handle_inquiries'),
  wrap(async (req, res) => {
    const id = int(req.params.id);
    const b = req.body;
    const { rows } = await pool.query('SELECT * FROM inquiries WHERE id = $1', [id]);
    const q = rows[0];
    if (!q) throw notFound('Inquiry not found.');
    const status = b.status !== undefined ? (STATUSES.includes(b.status) ? b.status : q.status) : q.status;
    await pool.query(
      'UPDATE inquiries SET customer_name=$1, phone=$2, product_text=$3, note=$4, status=$5, updated_at=now() WHERE id=$6',
      [
        b.customer_name !== undefined ? str(b.customer_name, 100) : q.customer_name,
        b.phone !== undefined ? str(b.phone, 30) : q.phone,
        b.product_text !== undefined ? str(b.product_text, 200) : q.product_text,
        b.note !== undefined ? str(b.note, 500) : q.note,
        status,
        id,
      ]
    );
    res.json({ ok: true });
  })
);

app.delete(
  '/api/inquiries/:id',
  need('handle_inquiries'),
  wrap(async (req, res) => {
    const id = int(req.params.id);
    const { rowCount } = await pool.query('DELETE FROM inquiries WHERE id = $1', [id]);
    if (!rowCount) throw notFound('Inquiry not found.');
    await audit(pool, req.user, 'inquiry_deleted', 'inquiry', id);
    res.json({ ok: true });
  })
);

// ---------- dashboard and alerts ----------
app.get(
  '/api/dashboard',
  wrap(async (req, res) => {
    const low = await pool.query(
      'SELECT id, name, quantity, low_stock_level FROM products WHERE active AND quantity <= low_stock_level ORDER BY quantity, lower(name)'
    );
    const open = await pool.query("SELECT count(*)::int AS n FROM inquiries WHERE status = 'open'");
    const t = await pool.query(
      `SELECT count(*)::int AS sales_count, COALESCE(sum(total), 0) AS revenue FROM sales WHERE sale_date = ${todaySql}`
    );
    const out = {
      low_stock: low.rows,
      open_inquiries: open.rows[0].n,
      today: { sales_count: t.rows[0].sales_count },
    };
    if (can(req.user, 'view_reports')) out.today.revenue = t.rows[0].revenue;
    res.json(out);
  })
);

// ---------- reports ----------
app.get(
  '/api/reports',
  need('view_reports'),
  wrap(async (req, res) => {
    const today = (await pool.query(`SELECT ${todaySql} AS d`)).rows[0].d;
    const def = (await pool.query(`SELECT (${todaySql} - 29)::date AS d`)).rows[0].d;
    const to = isDate(req.query.to) ? req.query.to : today;
    const from = isDate(req.query.from) ? req.query.from : def;
    const p = [from, to];

    const totals = await pool.query(
      `SELECT count(DISTINCT s.id)::int AS sales_count,
              COALESCE(sum(i.quantity), 0)::int AS items_sold,
              COALESCE(sum(i.quantity * i.unit_price), 0) AS revenue,
              COALESCE(sum(i.quantity * i.unit_cost), 0) AS cost
       FROM sales s JOIN sale_items i ON i.sale_id = s.id WHERE s.sale_date BETWEEN $1 AND $2`,
      p
    );
    const byDay = await pool.query(
      `SELECT s.sale_date AS day, count(DISTINCT s.id)::int AS sales_count,
              sum(i.quantity * i.unit_price) AS revenue, sum(i.quantity * (i.unit_price - i.unit_cost)) AS profit
       FROM sales s JOIN sale_items i ON i.sale_id = s.id WHERE s.sale_date BETWEEN $1 AND $2
       GROUP BY s.sale_date ORDER BY s.sale_date DESC`,
      p
    );
    const top = await pool.query(
      `SELECT i.product_name AS name, sum(i.quantity)::int AS quantity, sum(i.quantity * i.unit_price) AS revenue,
              sum(i.quantity * (i.unit_price - i.unit_cost)) AS profit
       FROM sales s JOIN sale_items i ON i.sale_id = s.id WHERE s.sale_date BETWEEN $1 AND $2
       GROUP BY i.product_name ORDER BY quantity DESC, revenue DESC LIMIT 15`,
      p
    );
    const staff = await pool.query(
      `SELECT COALESCE(u.name, 'Unknown') AS name, count(DISTINCT s.id)::int AS sales_count, sum(i.quantity * i.unit_price) AS revenue
       FROM sales s JOIN sale_items i ON i.sale_id = s.id LEFT JOIN users u ON u.id = s.created_by
       WHERE s.sale_date BETWEEN $1 AND $2 GROUP BY u.name ORDER BY revenue DESC`,
      p
    );
    const pay = await pool.query(
      `SELECT payment_method AS method, count(*)::int AS sales_count, sum(total) AS revenue
       FROM sales WHERE sale_date BETWEEN $1 AND $2 GROUP BY payment_method ORDER BY revenue DESC`,
      p
    );
    const stock = await pool.query(
      `SELECT COALESCE(sum(quantity * buy_price), 0) AS at_cost, COALESCE(sum(quantity * sell_price), 0) AS at_selling,
              COALESCE(sum(quantity), 0)::int AS units FROM products WHERE active`
    );
    const t = totals.rows[0];
    res.json({
      from,
      to,
      totals: { ...t, profit: Math.round((t.revenue - t.cost) * 100) / 100 },
      by_day: byDay.rows,
      top_products: top.rows,
      by_staff: staff.rows,
      by_payment: pay.rows,
      stock_value: stock.rows[0],
    });
  })
);

// ---------- activity log (admin only) ----------
app.get(
  '/api/audit',
  needAdmin,
  wrap(async (req, res) => {
    const { rows } = await pool.query(
      'SELECT id, user_name, action, entity, entity_id, details, created_at FROM audit_log ORDER BY id DESC LIMIT 300'
    );
    res.json({ log: rows });
  })
);

// ---------- static site and errors ----------
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));

app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Bad request.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Dencity O records running on port ${port}`));
