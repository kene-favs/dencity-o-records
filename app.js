(() => {
  'use strict';

  // ---------- helpers ----------
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const naira = (n) => '₦' + Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });
  const lagosToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
  const addDays = (iso, n) => {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + n));
    return dt.toISOString().slice(0, 10);
  };
  const fmtDate = (s) => {
    const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  };
  const fmtTime = (ts) =>
    new Date(ts).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  const S = { user: null, labels: {}, products: [] };
  const view = () => $('#view');

  async function api(path, method = 'GET', body) {
    const res = await fetch('/api' + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
    let data = {};
    try {
      data = await res.json();
    } catch (_) {}
    if (res.status === 401 && path !== '/login') {
      S.user = null;
      showLogin(data.error);
      throw new Error(data.error || 'Please log in.');
    }
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  }

  let toastTimer;
  function toast(msg, isErr) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (isErr ? ' err' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), isErr ? 5000 : 2500);
  }
  const fail = (e) => toast(e.message || 'Something went wrong.', true);

  function openModal(html) {
    const m = $('#modal');
    m.innerHTML = '<div class="modal" role="dialog" aria-modal="true">' + html + '</div>';
    m.hidden = false;
  }
  function closeModal() {
    const m = $('#modal');
    m.hidden = true;
    m.innerHTML = '';
  }
  $('#modal').addEventListener('click', (e) => {
    if (e.target.id === 'modal') closeModal();
  });

  const can = (p) => !!(S.user && S.user.permissions[p]);
  const isAdmin = () => S.user && S.user.role === 'admin';
  const confirmAsk = (msg) => window.confirm(msg);

  async function loadProducts() {
    const d = await api('/products');
    S.products = d.products;
  }

  function stockBadge(p) {
    if (p.quantity <= 0) return '<span class="badge out">Out of stock</span>';
    if (p.quantity <= p.low_stock_level) return '<span class="badge low">Low: ' + p.quantity + '</span>';
    return '<span class="badge ok">' + p.quantity + ' in stock</span>';
  }

  // ---------- login and shell ----------
  function showLogin(msg) {
    $('#app').innerHTML = `
      <div class="login">
        <h1>Dencity O Nigeria Limited</h1>
        <form class="card" data-form="login" autocomplete="on">
          <p class="muted small" style="margin-top:0">Sign in to the records system.</p>
          ${msg ? '<p class="small" style="color:var(--bad)">' + esc(msg) + '</p>' : ''}
          <label for="u">Username</label>
          <input id="u" name="username" autocomplete="username" autocapitalize="none" required>
          <label for="p">Password</label>
          <input id="p" name="password" type="password" autocomplete="current-password" required>
          <p><button class="btn block" type="submit">Log in</button></p>
        </form>
      </div>`;
  }

  const NAV = [
    { id: 'home', label: 'Home', ico: '\u{1F3E0}', show: () => true },
    { id: 'sell', label: 'Sell', ico: '\u{1F6D2}', show: () => can('record_sales') },
    { id: 'sales', label: 'Sales', ico: '\u{1F9FE}', show: () => can('record_sales') || can('edit_sales') || can('delete_sales') || can('view_reports') },
    { id: 'products', label: 'Products', ico: '\u{1F6DE}', show: () => true },
    { id: 'stock', label: 'Stock', ico: '\u{1F4E6}', show: () => can('receive_stock') || can('adjust_stock') || can('manage_products') || can('view_reports') },
    { id: 'inquiries', label: 'Inquiries', ico: '\u{1F4AC}', show: () => true },
    { id: 'reports', label: 'Reports', ico: '\u{1F4CA}', show: () => can('view_reports') },
    { id: 'staff', label: 'Staff', ico: '\u{1F465}', show: () => isAdmin() },
    { id: 'activity', label: 'Activity', ico: '\u{1F4DC}', show: () => isAdmin() },
    { id: 'account', label: 'Account', ico: '⚙️', show: () => true },
  ];

  function shell() {
    $('#app').innerHTML = `
      <header class="topbar"><span class="brand">Dencity O</span><span class="who">${esc(S.user.name)}${isAdmin() ? ' (admin)' : ''}</span></header>
      <nav class="nav" id="nav"></nav>
      <main id="view"></main>`;
  }

  function drawNav(page) {
    $('#nav').innerHTML = NAV.filter((n) => n.show())
      .map((n) => `<a href="#/${n.id}" class="${n.id === page ? 'on' : ''}"><span class="ico">${n.ico}</span>${n.label}</a>`)
      .join('');
  }

  const PAGES = {};
  async function route() {
    if (!S.user) return;
    const page = (location.hash.replace(/^#\//, '') || 'home').split('?')[0];
    const entry = NAV.find((n) => n.id === page && n.show()) ? page : 'home';
    drawNav(entry);
    view().innerHTML = '<p class="muted">Loading…</p>';
    window.scrollTo(0, 0);
    try {
      await PAGES[entry]();
    } catch (e) {
      if (S.user) view().innerHTML = '<div class="alert red">' + esc(e.message) + '</div>';
    }
  }
  window.addEventListener('hashchange', route);

  async function start() {
    try {
      const d = await api('/me');
      S.user = d.user;
      S.labels = d.permission_labels;
      shell();
      await route();
    } catch (_) {
      if (!S.user) showLogin();
    }
  }

  // ---------- home ----------
  PAGES.home = async () => {
    const d = await api('/dashboard');
    const low = d.low_stock;
    const out = low.filter((p) => p.quantity <= 0);
    view().innerHTML = `
      <h1>Hello, ${esc(S.user.name.split(' ')[0])}</h1>
      <div class="grid" style="margin-bottom:.75rem">
        <div class="stat"><div class="muted small">Sales today</div><div class="n">${d.today.sales_count}</div></div>
        ${d.today.revenue !== undefined ? `<div class="stat"><div class="muted small">Money today</div><div class="n">${naira(d.today.revenue)}</div></div>` : ''}
        <div class="stat"><div class="muted small">Open inquiries</div><div class="n">${d.open_inquiries}</div></div>
        <div class="stat"><div class="muted small">Stock alerts</div><div class="n">${low.length}</div></div>
      </div>
      ${can('record_sales') ? '<p><a class="btn block" href="#/sell">Record a sale</a></p>' : ''}
      ${
        low.length
          ? `<div class="${out.length ? 'alert red' : 'alert'}">
              <h2>Stock alerts</h2>
              ${low
                .map(
                  (p) => `<div class="item"><span>${esc(p.name)}</span>
                    <span class="badge ${p.quantity <= 0 ? 'out' : 'low'}">${p.quantity <= 0 ? 'Out of stock' : p.quantity + ' left (alert at ' + p.low_stock_level + ')'}</span></div>`
                )
                .join('')}
            </div>`
          : '<div class="card"><span class="badge ok">All stock levels are fine</span></div>'
      }`;
  };

  // ---------- selling ----------
  const sell = { cart: [], editing: null, form: null, q: '' };
  const blankForm = () => ({ customer_name: '', customer_phone: '', payment_method: 'cash', note: '', sale_date: lagosToday() });

  PAGES.sell = async () => {
    await loadProducts();
    if (!sell.form) sell.form = blankForm();
    drawSell();
  };

  function cartTotal() {
    return sell.cart.reduce((t, l) => t + l.quantity * l.unit_price, 0);
  }

  function drawSell() {
    const canPrice = can('override_price') || (sell.editing && can('edit_sales'));
    view().innerHTML = `
      <h1>${sell.editing ? 'Edit sale #' + sell.editing : 'Record a sale'}</h1>
      ${sell.editing ? '<div class="alert">You are editing an old sale. Stock is corrected automatically when you save. <button class="btn alt small" data-act="cancel-edit">Cancel edit</button></div>' : ''}
      <div class="card">
        <h2>1. Choose products</h2>
        <input id="psearch" type="search" placeholder="Search by name, brand or size" value="${esc(sell.q)}" autocomplete="off">
        <div id="plist"></div>
      </div>
      <div class="card">
        <h2>2. Items in this sale</h2>
        <div id="cart"></div>
      </div>
      <form class="card" data-form="sale">
        <h2>3. Details</h2>
        <div class="two">
          <div><label for="cn">Customer name (optional)</label><input id="cn" name="customer_name" value="${esc(sell.form.customer_name)}" maxlength="100"></div>
          <div><label for="cp">Phone (optional)</label><input id="cp" name="customer_phone" inputmode="tel" value="${esc(sell.form.customer_phone)}" maxlength="30"></div>
        </div>
        <div class="two">
          <div><label for="pm">Paid by</label>
            <select id="pm" name="payment_method">
              ${['cash', 'transfer', 'pos'].map((m) => `<option value="${m}" ${sell.form.payment_method === m ? 'selected' : ''}>${{ cash: 'Cash', transfer: 'Bank transfer', pos: 'POS' }[m]}</option>`).join('')}
            </select></div>
          ${can('edit_sales') ? `<div><label for="sd">Sale date</label><input id="sd" name="sale_date" type="date" max="${lagosToday()}" value="${esc(sell.form.sale_date)}"></div>` : '<div></div>'}
        </div>
        <label for="nt">Note (optional)</label>
        <input id="nt" name="note" value="${esc(sell.form.note)}" maxlength="300">
        <p class="row between" style="margin:.9rem 0 .4rem"><strong>Total</strong><strong id="grand" style="font-size:1.3rem"></strong></p>
        <button class="btn block" type="submit">${sell.editing ? 'Save changes' : 'Save sale'}</button>
      </form>`;
    drawPList();
    drawCart(canPrice);
  }

  function drawPList() {
    const q = sell.q.toLowerCase().trim();
    const words = q.split(/\s+/).filter(Boolean);
    const list = S.products.filter((p) => words.every((w) => (p.name + ' ' + p.brand + ' ' + p.size).toLowerCase().includes(w))).slice(0, 25);
    $('#plist').innerHTML = list.length
      ? list
          .map(
            (p) => `<button type="button" class="item tap" data-act="add" data-id="${p.id}" ${p.quantity <= 0 ? 'disabled' : ''}>
              <span class="grow"><strong>${esc(p.name)}</strong><br><span class="muted small">${naira(p.sell_price)}</span></span>${stockBadge(p)}</button>`
          )
          .join('')
      : '<p class="muted">No products match. ' + (can('manage_products') ? 'Add it on the Products page.' : '') + '</p>';
  }

  function drawCart(canPriceArg) {
    const canPrice = canPriceArg !== undefined ? canPriceArg : can('override_price') || (sell.editing && can('edit_sales'));
    const c = $('#cart');
    if (!sell.cart.length) {
      c.innerHTML = '<p class="muted">Nothing added yet. Tap a product above.</p>';
    } else {
      c.innerHTML = sell.cart
        .map(
          (l, i) => `<div class="item" style="align-items:flex-start">
            <div class="grow"><strong>${esc(l.name)}</strong>
              <div class="row wrap" style="margin-top:.35rem">
                <span class="qty"><button type="button" class="btn alt" data-act="dec" data-i="${i}" aria-label="Less">−</button>
                  <input type="number" min="1" step="1" inputmode="numeric" value="${l.quantity}" data-in="qty" data-i="${i}" aria-label="Quantity">
                  <button type="button" class="btn alt" data-act="inc" data-i="${i}" aria-label="More">+</button></span>
                <span>×</span>
                ${canPrice ? `<input type="number" min="0" step="any" inputmode="decimal" style="width:120px" value="${l.unit_price}" data-in="price" data-i="${i}" aria-label="Price each">` : '<span>' + naira(l.unit_price) + '</span>'}
              </div></div>
            <div class="right"><strong data-line="${i}">${naira(l.quantity * l.unit_price)}</strong><br>
              <button type="button" class="btn alt small" data-act="remove" data-i="${i}">Remove</button></div></div>`
        )
        .join('');
    }
    updateTotal();
  }

  function updateTotal() {
    const g = $('#grand');
    if (g) g.textContent = naira(cartTotal());
    sell.cart.forEach((l, i) => {
      const el = $('[data-line="' + i + '"]');
      if (el) el.textContent = naira(l.quantity * l.unit_price);
    });
  }

  function addToCart(id) {
    const p = S.products.find((x) => x.id === id);
    if (!p) return;
    const line = sell.cart.find((l) => l.product_id === id);
    if (line) {
      if (line.quantity + 1 > p.quantity) return toast('Only ' + p.quantity + ' of ' + p.name + ' in stock.', true);
      line.quantity += 1;
    } else {
      sell.cart.push({ product_id: id, name: p.name, quantity: 1, unit_price: p.sell_price });
    }
    drawCart();
  }

  function resetSell() {
    sell.cart = [];
    sell.editing = null;
    sell.form = blankForm();
    sell.q = '';
  }

  async function saveSale(form) {
    const fd = new FormData(form);
    const body = {
      customer_name: fd.get('customer_name'),
      customer_phone: fd.get('customer_phone'),
      payment_method: fd.get('payment_method'),
      note: fd.get('note'),
      items: sell.cart.map((l) => ({ product_id: l.product_id, quantity: l.quantity, unit_price: l.unit_price })),
    };
    if (fd.get('sale_date')) body.sale_date = fd.get('sale_date');
    if (!sell.cart.length) return toast('Add at least one product first.', true);
    for (const l of sell.cart) if (!Number.isInteger(l.quantity) || l.quantity < 1) return toast('Check the quantities.', true);
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      if (sell.editing) {
        await api('/sales/' + sell.editing, 'PUT', body);
        toast('Sale updated.');
        resetSell();
        location.hash = '#/sales';
      } else {
        await api('/sales', 'POST', body);
        toast('Sale saved. Stock updated.');
        resetSell();
        await loadProducts();
        drawSell();
      }
    } catch (e) {
      fail(e);
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- sales list ----------
  const salesRange = { from: null, to: null };
  PAGES.sales = async () => {
    const today = lagosToday();
    if (!salesRange.from) {
      salesRange.from = today;
      salesRange.to = today;
    }
    await drawSales();
  };

  async function drawSales() {
    const d = await api('/sales?from=' + salesRange.from + '&to=' + salesRange.to);
    salesRange.from = d.from;
    salesRange.to = d.to;
    const sum = d.sales.reduce((t, s) => t + s.total, 0);
    const today = lagosToday();
    view().innerHTML = `
      <h1>Sales</h1>
      <div class="card">
        <div class="row wrap">
          <button class="btn alt small" data-act="range" data-from="${today}" data-to="${today}">Today</button>
          <button class="btn alt small" data-act="range" data-from="${addDays(today, -1)}" data-to="${addDays(today, -1)}">Yesterday</button>
          <button class="btn alt small" data-act="range" data-from="${addDays(today, -6)}" data-to="${today}">Last 7 days</button>
        </div>
        <div class="two" style="margin-top:.4rem">
          <div><label for="rf">From</label><input id="rf" type="date" value="${d.from}" data-in="rfrom"></div>
          <div><label for="rt">To</label><input id="rt" type="date" value="${d.to}" data-in="rto"></div>
        </div>
        ${!can('view_reports') ? '<p class="muted small" style="margin-bottom:0">You can see the last 7 days.</p>' : ''}
      </div>
      <p class="row between"><span class="muted">${d.sales.length} sale${d.sales.length === 1 ? '' : 's'}</span><strong>${naira(sum)}</strong></p>
      ${d.sales.length ? '' : '<div class="card muted">No sales in this period.</div>'}
      ${d.sales
        .map(
          (s) => `<div class="card">
            <div class="row between"><strong>#${s.id} · ${fmtDate(s.sale_date)}</strong><strong>${naira(s.total)}</strong></div>
            <div class="muted small">${esc(s.staff_name || '')} · ${{ cash: 'Cash', transfer: 'Transfer', pos: 'POS' }[s.payment_method] || esc(s.payment_method)}${s.customer_name ? ' · ' + esc(s.customer_name) : ''}${s.customer_phone ? ' · ' + esc(s.customer_phone) : ''}</div>
            <div style="margin:.4rem 0">${(s.items || []).map((i) => esc(i.name) + ' × ' + i.quantity + ' @ ' + naira(i.unit_price)).join('<br>')}</div>
            ${s.note ? '<div class="small muted">Note: ' + esc(s.note) + '</div>' : ''}
            ${s.updated_at ? '<div class="small muted">Edited ' + fmtTime(s.updated_at) + '</div>' : ''}
            <div class="row" style="margin-top:.5rem">
              ${can('edit_sales') ? `<button class="btn alt small" data-act="edit-sale" data-id="${s.id}">Edit</button>` : ''}
              ${can('delete_sales') ? `<button class="btn danger small" data-act="delete-sale" data-id="${s.id}">Delete</button>` : ''}
            </div></div>`
        )
        .join('')}`;
    window.__sales = d.sales;
  }

  async function startEditSale(id) {
    const s = (window.__sales || []).find((x) => x.id === id);
    if (!s) return;
    await loadProducts();
    sell.cart = (s.items || []).map((i) => ({ product_id: i.product_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price }));
    sell.editing = id;
    sell.form = {
      customer_name: s.customer_name,
      customer_phone: s.customer_phone,
      payment_method: s.payment_method,
      note: s.note,
      sale_date: String(s.sale_date).slice(0, 10),
    };
    sell.q = '';
    location.hash = '#/sell';
  }

  // ---------- products ----------
  const prod = { q: '', cat: '' };
  PAGES.products = async () => {
    await loadProducts();
    drawProducts();
  };

  function drawProducts() {
    const withCost = S.products.length && S.products[0].buy_price !== undefined;
    view().innerHTML = `
      <div class="row between"><h1>Products</h1>${can('manage_products') ? '<button class="btn" data-act="new-product">+ Add product</button>' : ''}</div>
      <div class="row wrap" style="margin-bottom:.75rem">
        <div class="grow"><input id="prsearch" type="search" placeholder="Search products" value="${esc(prod.q)}" autocomplete="off"></div>
        <select id="prcat" style="width:auto"><option value="">All types</option>${['Tyre', 'Tube', 'Other'].map((c) => `<option ${prod.cat === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
      </div>
      <div class="card" id="prlist"></div>`;
    drawProductList(withCost);
  }

  function drawProductList(withCostArg) {
    const withCost = withCostArg !== undefined ? withCostArg : S.products.length && S.products[0].buy_price !== undefined;
    const words = prod.q.toLowerCase().split(/\s+/).filter(Boolean);
    const list = S.products.filter(
      (p) => (!prod.cat || p.category === prod.cat) && words.every((w) => (p.name + ' ' + p.brand + ' ' + p.size).toLowerCase().includes(w))
    );
    $('#prlist').innerHTML = list.length
      ? list
          .map(
            (p) => `<div class="item"><div class="grow"><strong>${esc(p.name)}</strong><br>
              <span class="muted small">${esc(p.category)} · Sells ${naira(p.sell_price)}${withCost ? ' · Cost ' + naira(p.buy_price) : ''}</span></div>
              <div class="right">${stockBadge(p)}${can('manage_products') ? `<br><button class="btn alt small" style="margin-top:.3rem" data-act="edit-product" data-id="${p.id}">Edit</button>` : ''}</div></div>`
          )
          .join('')
      : '<p class="muted">' + (S.products.length ? 'No products match.' : 'No products yet.' + (can('manage_products') ? ' Tap "Add product" to start.' : '')) + '</p>';
  }

  function productForm(p) {
    const isNew = !p;
    p = p || { category: 'Tyre', brand: '', size: '', name: '', buy_price: '', sell_price: '', low_stock_level: 5 };
    openModal(`
      <h2>${isNew ? 'Add product' : 'Edit product'}</h2>
      <form data-form="product" data-id="${p.id || ''}">
        <label for="pc">Type</label>
        <select id="pc" name="category">${['Tyre', 'Tube', 'Other'].map((c) => `<option ${p.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
        <div class="two">
          <div><label for="pb">Brand</label><input id="pb" name="brand" value="${esc(p.brand)}" placeholder="e.g. Michelin"></div>
          <div><label for="ps">Size</label><input id="ps" name="size" value="${esc(p.size)}" placeholder="e.g. 2.75-17"></div>
        </div>
        <label for="pn">Name <span class="small">(leave empty to build it from brand, size and type)</span></label>
        <input id="pn" name="name" value="${esc(p.name)}">
        <div class="two">
          <div><label for="pbuy">Buying price (₦)</label><input id="pbuy" name="buy_price" type="number" min="0" step="any" inputmode="decimal" value="${p.buy_price === undefined ? '' : p.buy_price}"></div>
          <div><label for="psell">Selling price (₦)</label><input id="psell" name="sell_price" type="number" min="0" step="any" inputmode="decimal" required value="${p.sell_price}"></div>
        </div>
        <div class="two">
          ${isNew ? '<div><label for="pq">Stock you have now</label><input id="pq" name="quantity" type="number" min="0" step="1" inputmode="numeric" value="0"></div>' : '<div></div>'}
          <div><label for="pl">Alert me when stock is at or below</label><input id="pl" name="low_stock_level" type="number" min="0" step="1" inputmode="numeric" value="${p.low_stock_level}"></div>
        </div>
        ${!isNew ? '<p class="muted small">To change how many are in stock, use the Stock page so the change is recorded.</p>' : ''}
        <div class="row" style="margin-top:1rem">
          <button class="btn grow" type="submit">Save</button>
          <button class="btn alt" type="button" data-act="close">Cancel</button>
        </div>
        ${!isNew && can('delete_products') ? `<p><button class="btn danger small" type="button" data-act="delete-product" data-id="${p.id}">Delete this product</button></p>` : ''}
      </form>`);
  }

  // ---------- stock ----------
  const stockState = { pid: '' };
  PAGES.stock = async () => {
    await loadProducts();
    await drawStock();
  };

  async function drawStock() {
    const mv = await api('/stock/movements' + (stockState.pid ? '?product_id=' + stockState.pid : ''));
    const opts = '<option value="">Choose a product</option>' + S.products.map((p) => `<option value="${p.id}">${esc(p.name)} (${p.quantity})</option>`).join('');
    const reasons = { opening: 'Opening stock', restock: 'Stock received', sale: 'Sold', sale_edit: 'Sale edited', sale_delete: 'Sale deleted', adjustment: 'Count corrected' };
    view().innerHTML = `
      <h1>Stock</h1>
      ${
        can('receive_stock')
          ? `<form class="card" data-form="receive"><h2>New stock arrived</h2>
              <label for="rp">Product</label><select id="rp" name="product_id" required>${opts}</select>
              <div class="two"><div><label for="rq">How many arrived</label><input id="rq" name="quantity" type="number" min="1" step="1" inputmode="numeric" required></div>
              <div><label for="rn">Note (optional)</label><input id="rn" name="note" placeholder="e.g. supplier name"></div></div>
              <p><button class="btn block" type="submit">Add to stock</button></p></form>`
          : ''
      }
      ${
        can('adjust_stock')
          ? `<form class="card" data-form="adjust"><h2>Correct a stock count</h2>
              <p class="muted small" style="margin-top:0">Counted the shelf and it is different? Enter what you counted.</p>
              <label for="ap">Product</label><select id="ap" name="product_id" required>${opts}</select>
              <div class="two"><div><label for="ac">Counted quantity</label><input id="ac" name="counted" type="number" min="0" step="1" inputmode="numeric" required></div>
              <div><label for="an">Reason (required)</label><input id="an" name="note" required placeholder="e.g. damaged, miscount"></div></div>
              <p><button class="btn block" type="submit">Save correction</button></p></form>`
          : ''
      }
      <div class="card"><h2>History</h2>
        <select id="mvfilter" style="margin-bottom:.5rem"><option value="">All products</option>${S.products.map((p) => `<option value="${p.id}" ${String(p.id) === String(stockState.pid) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        ${
          mv.movements.length
            ? `<div class="scroll"><table><thead><tr><th>When</th><th>Product</th><th class="num">Change</th><th class="num">Balance</th><th>What</th></tr></thead><tbody>
              ${mv.movements
                .map(
                  (m) => `<tr><td>${fmtTime(m.created_at)}</td><td>${esc(m.product_name)}</td>
                    <td class="num" style="color:${m.change < 0 ? 'var(--bad)' : 'var(--ok)'}">${m.change > 0 ? '+' : ''}${m.change}</td><td class="num">${m.balance}</td>
                    <td>${reasons[m.reason] || esc(m.reason)}${m.note ? '<br><span class="muted small">' + esc(m.note) + '</span>' : ''}<br><span class="muted small">${esc(m.staff_name || '')}</span></td></tr>`
                )
                .join('')}</tbody></table></div>`
            : '<p class="muted">No stock movements yet.</p>'
        }</div>`;
  }

  // ---------- inquiries ----------
  const inqState = { status: '' };
  PAGES.inquiries = async () => {
    const d = await api('/inquiries' + (inqState.status ? '?status=' + inqState.status : ''));
    const names = { open: 'Open', followed_up: 'Followed up', closed: 'Closed' };
    view().innerHTML = `
      <div class="row between"><h1>Inquiries</h1>${can('handle_inquiries') ? '<button class="btn" data-act="new-inquiry">+ Add</button>' : ''}</div>
      <div class="row wrap" style="margin-bottom:.75rem">
        ${[['', 'All'], ['open', 'Open'], ['followed_up', 'Followed up'], ['closed', 'Closed']].map(([v, l]) => `<button class="btn ${inqState.status === v ? '' : 'alt'} small" data-act="inq-filter" data-v="${v}">${l}</button>`).join('')}
      </div>
      ${d.inquiries.length ? '' : '<div class="card muted">Nothing here yet.</div>'}
      ${d.inquiries
        .map(
          (q) => `<div class="card">
            <div class="row between"><strong>${esc(q.product_text || 'Inquiry')}</strong><span class="badge ${q.status === 'open' ? 'low' : q.status === 'closed' ? '' : 'ok'}">${names[q.status]}</span></div>
            <div class="small muted">${esc(q.customer_name || 'No name')}${q.phone ? ' · <a href="tel:' + esc(q.phone) + '">' + esc(q.phone) + '</a>' : ''} · ${fmtTime(q.created_at)} · ${esc(q.staff_name || '')}</div>
            ${q.note ? '<div style="margin-top:.3rem">' + esc(q.note) + '</div>' : ''}
            ${can('handle_inquiries') ? `<div class="row wrap" style="margin-top:.5rem">
              ${q.status !== 'followed_up' ? `<button class="btn alt small" data-act="inq-status" data-id="${q.id}" data-v="followed_up">Mark followed up</button>` : ''}
              ${q.status !== 'closed' ? `<button class="btn alt small" data-act="inq-status" data-id="${q.id}" data-v="closed">Close</button>` : `<button class="btn alt small" data-act="inq-status" data-id="${q.id}" data-v="open">Reopen</button>`}
              <button class="btn alt small" data-act="edit-inquiry" data-id="${q.id}">Edit</button>
              <button class="btn danger small" data-act="delete-inquiry" data-id="${q.id}">Delete</button></div>` : ''}
          </div>`
        )
        .join('')}`;
    window.__inq = d.inquiries;
  };

  function inquiryForm(q) {
    q = q || { customer_name: '', phone: '', product_text: '', note: '' };
    openModal(`
      <h2>${q.id ? 'Edit inquiry' : 'New inquiry'}</h2>
      <form data-form="inquiry" data-id="${q.id || ''}">
        <label for="iq">What did they ask for?</label><input id="iq" name="product_text" value="${esc(q.product_text)}" placeholder="e.g. 3.00-18 tyre, 2 pieces">
        <div class="two"><div><label for="in">Customer name</label><input id="in" name="customer_name" value="${esc(q.customer_name)}"></div>
        <div><label for="ip">Phone</label><input id="ip" name="phone" inputmode="tel" value="${esc(q.phone)}"></div></div>
        <label for="ino">Note</label><textarea id="ino" name="note" rows="3">${esc(q.note)}</textarea>
        <div class="row" style="margin-top:1rem"><button class="btn grow" type="submit">Save</button><button class="btn alt" type="button" data-act="close">Cancel</button></div>
      </form>`);
  }

  // ---------- reports ----------
  const repRange = { from: null, to: null };
  PAGES.reports = async () => {
    const q = repRange.from ? '?from=' + repRange.from + '&to=' + repRange.to : '';
    const d = await api('/reports' + q);
    repRange.from = d.from;
    repRange.to = d.to;
    const today = lagosToday();
    const t = d.totals;
    const methods = { cash: 'Cash', transfer: 'Transfer', pos: 'POS' };
    view().innerHTML = `
      <h1>Reports</h1>
      <div class="card">
        <div class="row wrap">
          <button class="btn alt small" data-act="rrange" data-from="${today}" data-to="${today}">Today</button>
          <button class="btn alt small" data-act="rrange" data-from="${addDays(today, -6)}" data-to="${today}">7 days</button>
          <button class="btn alt small" data-act="rrange" data-from="${addDays(today, -29)}" data-to="${today}">30 days</button>
          <button class="btn alt small" data-act="rrange" data-from="${today.slice(0, 8)}01" data-to="${today}">This month</button>
        </div>
        <div class="two" style="margin-top:.4rem">
          <div><label for="rf">From</label><input id="rf" type="date" value="${d.from}" data-in="rpfrom"></div>
          <div><label for="rt">To</label><input id="rt" type="date" value="${d.to}" data-in="rpto"></div>
        </div>
      </div>
      <div class="grid" style="margin-bottom:.75rem">
        <div class="stat"><div class="muted small">Sales made</div><div class="n">${t.sales_count}</div></div>
        <div class="stat"><div class="muted small">Items sold</div><div class="n">${t.items_sold}</div></div>
        <div class="stat"><div class="muted small">Money in</div><div class="n">${naira(t.revenue)}</div></div>
        <div class="stat"><div class="muted small">Profit</div><div class="n">${naira(t.profit)}</div></div>
      </div>
      <div class="card"><h2>Stock you hold now</h2>
        <p class="muted small" style="margin:0">${d.stock_value.units} items · cost value ${naira(d.stock_value.at_cost)} · selling value ${naira(d.stock_value.at_selling)}</p></div>
      <div class="card"><h2>Best sellers</h2>${
        d.top_products.length
          ? `<div class="scroll"><table><thead><tr><th>Product</th><th class="num">Sold</th><th class="num">Money</th><th class="num">Profit</th></tr></thead><tbody>${d.top_products
              .map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${p.quantity}</td><td class="num">${naira(p.revenue)}</td><td class="num">${naira(p.profit)}</td></tr>`)
              .join('')}</tbody></table></div>`
          : '<p class="muted">No sales in this period.</p>'
      }</div>
      <div class="card"><h2>Day by day</h2>${
        d.by_day.length
          ? `<div class="scroll"><table><thead><tr><th>Date</th><th class="num">Sales</th><th class="num">Money</th><th class="num">Profit</th></tr></thead><tbody>${d.by_day
              .map((r) => `<tr><td>${fmtDate(r.day)}</td><td class="num">${r.sales_count}</td><td class="num">${naira(r.revenue)}</td><td class="num">${naira(r.profit)}</td></tr>`)
              .join('')}</tbody></table></div>`
          : '<p class="muted">No sales in this period.</p>'
      }</div>
      <div class="card"><h2>By staff</h2>${
        d.by_staff.length
          ? `<table><thead><tr><th>Staff</th><th class="num">Sales</th><th class="num">Money</th></tr></thead><tbody>${d.by_staff
              .map((r) => `<tr><td>${esc(r.name)}</td><td class="num">${r.sales_count}</td><td class="num">${naira(r.revenue)}</td></tr>`)
              .join('')}</tbody></table>`
          : '<p class="muted">No sales in this period.</p>'
      }</div>
      <div class="card"><h2>How customers paid</h2>${
        d.by_payment.length
          ? `<table><thead><tr><th>Method</th><th class="num">Sales</th><th class="num">Money</th></tr></thead><tbody>${d.by_payment
              .map((r) => `<tr><td>${methods[r.method] || esc(r.method)}</td><td class="num">${r.sales_count}</td><td class="num">${naira(r.revenue)}</td></tr>`)
              .join('')}</tbody></table>`
          : '<p class="muted">No sales in this period.</p>'
      }</div>`;
  };

  // ---------- staff (admin) ----------
  PAGES.staff = async () => {
    const d = await api('/users');
    S.labels = d.permission_labels;
    window.__users = d.users;
    view().innerHTML = `
      <div class="row between"><h1>Staff</h1><button class="btn" data-act="new-staff">+ Add staff</button></div>
      <p class="muted small">Each person has their own login. Tap Edit to choose what they are allowed to do.</p>
      ${d.users
        .map((u) => {
          const granted = Object.keys(S.labels).filter((k) => u.role === 'admin' || u.permissions[k]);
          return `<div class="card">
            <div class="row between"><strong>${esc(u.name)}</strong><span class="badge ${u.active ? 'ok' : 'out'}">${u.active ? (u.role === 'admin' ? 'Admin' : 'Active') : 'Switched off'}</span></div>
            <div class="muted small">Username: ${esc(u.username)}</div>
            <div class="small" style="margin:.4rem 0">${u.role === 'admin' ? 'Can do everything.' : granted.length ? 'Can: ' + granted.map((k) => esc(S.labels[k])).join(', ') + '.' : 'Can only look. No other permissions switched on.'}</div>
            <button class="btn alt small" data-act="edit-staff" data-id="${u.id}">Edit</button></div>`;
        })
        .join('')}`;
  };

  function staffForm(u) {
    const isNew = !u;
    u = u || { name: '', username: '', role: 'staff', active: true, permissions: { record_sales: true } };
    const self = !isNew && u.id === S.user.id;
    openModal(`
      <h2>${isNew ? 'Add staff' : 'Edit ' + esc(u.name)}</h2>
      <form data-form="staff" data-id="${u.id || ''}">
        <label for="sn">Full name</label><input id="sn" name="name" required value="${esc(u.name)}">
        ${isNew ? `<label for="su">Username (for logging in)</label><input id="su" name="username" required autocapitalize="none" value="${esc(u.username)}">` : ''}
        <label for="sp">${isNew ? 'Password (8+ characters)' : 'New password (leave empty to keep the old one)'}</label>
        <input id="sp" name="password" type="text" autocomplete="off" ${isNew ? 'required' : ''} minlength="8">
        <label for="sr">Role</label>
        <select id="sr" name="role" ${self ? 'disabled' : ''}><option value="staff" ${u.role === 'staff' ? 'selected' : ''}>Staff</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin (can do everything)</option></select>
        ${!isNew ? `<div class="perm" style="margin-top:.6rem"><input id="sa" type="checkbox" name="active" ${u.active ? 'checked' : ''} ${self ? 'disabled' : ''}><label for="sa" style="margin:0;color:var(--ink)">Account is switched on (can log in)</label></div>` : ''}
        <h2 style="margin-top:1rem">What can this person do?</h2>
        <p class="muted small" style="margin-top:0">Admins always can do everything. These switches apply to staff.</p>
        ${Object.keys(S.labels)
          .map((k) => `<div class="perm"><input type="checkbox" id="pm_${k}" name="perm_${k}" ${u.permissions[k] ? 'checked' : ''}><label for="pm_${k}" style="margin:0;color:var(--ink)">${esc(S.labels[k])}</label></div>`)
          .join('')}
        <div class="row" style="margin-top:1rem"><button class="btn grow" type="submit">Save</button><button class="btn alt" type="button" data-act="close">Cancel</button></div>
      </form>`);
  }

  // ---------- activity (admin) ----------
  PAGES.activity = async () => {
    const d = await api('/audit');
    const names = {
      sale_created: 'Recorded a sale', sale_edited: 'Edited a sale', sale_deleted: 'Deleted a sale',
      product_created: 'Added a product', product_updated: 'Changed a product', product_deleted: 'Deleted a product',
      stock_received: 'Received stock', stock_adjusted: 'Corrected stock count',
      staff_created: 'Added a staff member', staff_updated: 'Changed a staff member', password_changed: 'Changed own password', inquiry_deleted: 'Deleted an inquiry',
    };
    const summary = (r) => {
      const x = r.details || {};
      if (r.action === 'sale_created') return naira(x.total) + ' · ' + (x.items || []).map((i) => i.quantity + ' × ' + esc(i.name)).join(', ');
      if (r.action === 'sale_edited') return 'was ' + naira(x.before && x.before.total) + ', now ' + naira(x.after && x.after.total);
      if (r.action === 'sale_deleted') return naira(x.total) + ' · ' + (x.items || []).map((i) => i.quantity + ' × ' + esc(i.name)).join(', ');
      if (r.action === 'product_created' || r.action === 'product_deleted') return esc(x.name);
      if (r.action === 'product_updated') return esc(x.before && x.before.name) + (x.before && x.after && x.before.sell_price !== x.after.sell_price ? ': price ' + naira(x.before.sell_price) + ' → ' + naira(x.after.sell_price) : '');
      if (r.action === 'stock_received') return x.quantity + ' × ' + esc(x.name);
      if (r.action === 'stock_adjusted') return esc(x.name) + ': ' + x.from + ' → ' + x.to + (x.note ? ' (' + esc(x.note) + ')' : '');
      if (r.action === 'staff_created' || r.action === 'staff_updated') return esc(x.name) + (x.password_reset ? ' (password reset)' : '');
      return '';
    };
    view().innerHTML = `
      <h1>Activity</h1><p class="muted small">Who did what, newest first. This cannot be edited.</p>
      <div class="card">${
        d.log.length
          ? d.log
              .map(
                (r) => `<div class="item" style="align-items:flex-start"><div class="grow"><strong>${esc(r.user_name || 'System')}</strong> · ${names[r.action] || esc(r.action)}${r.entity_id ? ' #' + r.entity_id : ''}
                  <div class="small muted">${summary(r)}</div></div><span class="small muted right">${fmtTime(r.created_at)}</span></div>`
              )
              .join('')
          : '<p class="muted">Nothing recorded yet.</p>'
      }</div>`;
  };

  // ---------- account ----------
  PAGES.account = async () => {
    view().innerHTML = `
      <h1>My account</h1>
      <div class="card"><strong>${esc(S.user.name)}</strong><div class="muted small">Username: ${esc(S.user.username)} · ${isAdmin() ? 'Admin' : 'Staff'}</div></div>
      <form class="card" data-form="password"><h2>Change my password</h2>
        <label for="cp1">Current password</label><input id="cp1" name="current" type="password" autocomplete="current-password" required>
        <label for="cp2">New password (8+ characters)</label><input id="cp2" name="next" type="password" autocomplete="new-password" minlength="8" required>
        <p><button class="btn block" type="submit">Change password</button></p></form>
      <p><button class="btn alt block" data-act="logout">Log out</button></p>`;
  };

  // ---------- events ----------
  document.addEventListener('submit', async (e) => {
    const form = e.target.closest('form[data-form]');
    if (!form) return;
    e.preventDefault();
    const kind = form.dataset.form;
    const fd = new FormData(form);
    const btn = form.querySelector('button[type=submit]');
    try {
      if (kind === 'login') {
        btn.disabled = true;
        const d = await api('/login', 'POST', { username: fd.get('username'), password: fd.get('password') });
        S.user = d.user;
        const me = await api('/me');
        S.labels = me.permission_labels;
        shell();
        if (!location.hash) location.hash = '#/home';
        await route();
      } else if (kind === 'sale') {
        sell.form = {
          customer_name: fd.get('customer_name') || '',
          customer_phone: fd.get('customer_phone') || '',
          payment_method: fd.get('payment_method') || 'cash',
          note: fd.get('note') || '',
          sale_date: fd.get('sale_date') || lagosToday(),
        };
        await saveSale(form);
      } else if (kind === 'product') {
        btn.disabled = true;
        const id = form.dataset.id;
        const body = Object.fromEntries(fd.entries());
        await api(id ? '/products/' + id : '/products', id ? 'PUT' : 'POST', body);
        closeModal();
        toast('Product saved.');
        await loadProducts();
        drawProducts();
      } else if (kind === 'receive') {
        btn.disabled = true;
        const d = await api('/stock/receive', 'POST', Object.fromEntries(fd.entries()));
        toast('Stock added. Now ' + d.balance + ' in stock.');
        await loadProducts();
        await drawStock();
      } else if (kind === 'adjust') {
        btn.disabled = true;
        const d = await api('/stock/adjust', 'POST', Object.fromEntries(fd.entries()));
        toast('Stock corrected. Now ' + d.balance + '.');
        await loadProducts();
        await drawStock();
      } else if (kind === 'inquiry') {
        btn.disabled = true;
        const id = form.dataset.id;
        await api(id ? '/inquiries/' + id : '/inquiries', id ? 'PUT' : 'POST', Object.fromEntries(fd.entries()));
        closeModal();
        toast('Inquiry saved.');
        await PAGES.inquiries();
      } else if (kind === 'staff') {
        btn.disabled = true;
        const id = form.dataset.id;
        const permissions = {};
        Object.keys(S.labels).forEach((k) => (permissions[k] = fd.get('perm_' + k) === 'on'));
        const body = { name: fd.get('name'), permissions };
        if (fd.get('password')) body.password = fd.get('password');
        if (!id) {
          body.username = fd.get('username');
          body.role = fd.get('role');
          await api('/users', 'POST', body);
        } else {
          if (!form.querySelector('[name=role]').disabled) body.role = fd.get('role');
          const act = form.querySelector('[name=active]');
          if (act && !act.disabled) body.active = act.checked;
          await api('/users/' + id, 'PUT', body);
        }
        closeModal();
        toast('Staff saved.');
        await PAGES.staff();
      } else if (kind === 'password') {
        btn.disabled = true;
        await api('/me/password', 'POST', { current: fd.get('current'), next: fd.get('next') });
        form.reset();
        toast('Password changed.');
      }
    } catch (err) {
      fail(err);
      if (kind === 'login') showLogin(err.message);
    } finally {
      if (btn && document.body.contains(btn)) btn.disabled = false;
    }
  });

  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    const id = el.dataset.id ? Number(el.dataset.id) : null;
    const i = el.dataset.i !== undefined ? Number(el.dataset.i) : null;
    try {
      if (act === 'close') closeModal();
      else if (act === 'logout') {
        await api('/logout', 'POST');
        S.user = null;
        sell.form = null;
        resetSell();
        location.hash = '';
        showLogin();
      }
      // selling
      else if (act === 'add') addToCart(id);
      else if (act === 'inc' || act === 'dec') {
        const l = sell.cart[i];
        const p = S.products.find((x) => x.id === l.product_id);
        const next = l.quantity + (act === 'inc' ? 1 : -1);
        if (next < 1) return;
        if (p && !sell.editing && next > p.quantity) return toast('Only ' + p.quantity + ' of ' + l.name + ' in stock.', true);
        l.quantity = next;
        drawCart();
      } else if (act === 'remove') {
        sell.cart.splice(i, 1);
        drawCart();
      } else if (act === 'cancel-edit') {
        resetSell();
        location.hash = '#/sales';
      }
      // sales
      else if (act === 'range') {
        salesRange.from = el.dataset.from;
        salesRange.to = el.dataset.to;
        await drawSales();
      } else if (act === 'edit-sale') await startEditSale(id);
      else if (act === 'delete-sale') {
        if (!confirmAsk('Delete sale #' + id + '? The items go back into stock.')) return;
        await api('/sales/' + id, 'DELETE');
        toast('Sale deleted. Stock restored.');
        await drawSales();
      }
      // products
      else if (act === 'new-product') productForm(null);
      else if (act === 'edit-product') productForm(S.products.find((p) => p.id === id));
      else if (act === 'delete-product') {
        if (!confirmAsk('Delete this product? Old sales are kept.')) return;
        await api('/products/' + id, 'DELETE');
        closeModal();
        toast('Product deleted.');
        await loadProducts();
        drawProducts();
      }
      // inquiries
      else if (act === 'new-inquiry') inquiryForm(null);
      else if (act === 'edit-inquiry') inquiryForm((window.__inq || []).find((q) => q.id === id));
      else if (act === 'inq-filter') {
        inqState.status = el.dataset.v;
        await PAGES.inquiries();
      } else if (act === 'inq-status') {
        await api('/inquiries/' + id, 'PUT', { status: el.dataset.v });
        await PAGES.inquiries();
      } else if (act === 'delete-inquiry') {
        if (!confirmAsk('Delete this inquiry?')) return;
        await api('/inquiries/' + id, 'DELETE');
        await PAGES.inquiries();
      }
      // reports
      else if (act === 'rrange') {
        repRange.from = el.dataset.from;
        repRange.to = el.dataset.to;
        await PAGES.reports();
      }
      // staff
      else if (act === 'new-staff') staffForm(null);
      else if (act === 'edit-staff') staffForm((window.__users || []).find((u) => u.id === id));
    } catch (err) {
      fail(err);
    }
  });

  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.id === 'psearch') {
      sell.q = t.value;
      drawPList();
    } else if (t.id === 'prsearch') {
      prod.q = t.value;
      drawProductList();
    } else if (t.dataset && t.dataset.in === 'qty') {
      const l = sell.cart[Number(t.dataset.i)];
      const n = parseInt(t.value, 10);
      if (l && Number.isInteger(n) && n >= 1) {
        l.quantity = n;
        updateTotal();
      }
    } else if (t.dataset && t.dataset.in === 'price') {
      const l = sell.cart[Number(t.dataset.i)];
      const n = Number(t.value);
      if (l && Number.isFinite(n) && n >= 0) {
        l.unit_price = n;
        updateTotal();
      }
    }
  });

  document.addEventListener('change', async (e) => {
    const t = e.target;
    try {
      if (t.id === 'prcat') {
        prod.cat = t.value;
        drawProductList();
      } else if (t.id === 'mvfilter') {
        stockState.pid = t.value;
        await drawStock();
      } else if (t.dataset && t.dataset.in === 'qty') {
        // check against stock when the field is left
        const l = sell.cart[Number(t.dataset.i)];
        const p = l && S.products.find((x) => x.id === l.product_id);
        if (l && p && !sell.editing && l.quantity > p.quantity) {
          l.quantity = Math.max(1, p.quantity);
          toast('Only ' + p.quantity + ' of ' + l.name + ' in stock.', true);
        }
        drawCart();
      } else if (t.dataset && t.dataset.in === 'rfrom') {
        salesRange.from = t.value;
        if (salesRange.to < t.value) salesRange.to = t.value;
        await drawSales();
      } else if (t.dataset && t.dataset.in === 'rto') {
        salesRange.to = t.value;
        if (salesRange.from > t.value) salesRange.from = t.value;
        await drawSales();
      } else if (t.dataset && t.dataset.in === 'rpfrom') {
        repRange.from = t.value;
        if (repRange.to < t.value) repRange.to = t.value;
        await PAGES.reports();
      } else if (t.dataset && t.dataset.in === 'rpto') {
        repRange.to = t.value;
        if (repRange.from > t.value) repRange.from = t.value;
        await PAGES.reports();
      }
    } catch (err) {
      fail(err);
    }
  });

  start();
})();
