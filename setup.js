// Creates the tables and the first admin account.
// Usage: set DATABASE_URL, ADMIN_USERNAME, ADMIN_PASSWORD in .env, then: npm run setup
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

(async () => {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is missing. Put your Neon connection string in the .env file.');
    process.exit(1);
  }
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  });
  try {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
    await pool.query(sql);
    console.log('Tables are ready.');

    const { rows } = await pool.query("SELECT count(*)::int AS n FROM users WHERE role = 'admin'");
    if (rows[0].n > 0) {
      console.log('An admin account already exists. Nothing more to do.');
    } else {
      const username = (process.env.ADMIN_USERNAME || '').trim();
      const password = process.env.ADMIN_PASSWORD || '';
      if (!username || password.length < 8) {
        console.error('Set ADMIN_USERNAME and an ADMIN_PASSWORD of at least 8 characters in .env, then run again.');
        process.exit(1);
      }
      const hash = await bcrypt.hash(password, 12);
      await pool.query(
        "INSERT INTO users (name, username, password_hash, role) VALUES ($1, $2, $3, 'admin')",
        [process.env.ADMIN_NAME || 'Admin', username, hash]
      );
      console.log(`Admin account "${username}" created. You can now remove ADMIN_PASSWORD from .env.`);
    }
  } catch (err) {
    console.error('Setup failed:', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
