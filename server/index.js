const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const sqlite3 = require('sqlite3').verbose();

const app = express();
app.use(cors());
app.use(express.json());
app.use(morgan('dev'));

const db = new sqlite3.Database('./database.db');

app.get("/", (req, res) => {
  res.send("🚀 Server is running successfully with SQLite!");
});

// Helpers to use Promises with sqlite3
const run = (sql, params=[]) => new Promise((resolve,reject)=>{
  db.run(sql, params, function(err){
    if (err) reject(err); else resolve(this);
  });
});
const all = (sql, params=[]) => new Promise((resolve,reject)=>{
  db.all(sql, params, (err, rows)=>{
    if (err) reject(err); else resolve(rows);
  });
});
const get = (sql, params=[]) => new Promise((resolve,reject)=>{
  db.get(sql, params, (err, row)=>{
    if (err) reject(err); else resolve(row);
  });
});

// Init schema
db.serialize(async () => {
  await run('PRAGMA foreign_keys = ON');

  await run(`
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      first_name TEXT NOT NULL,
      last_name  TEXT NOT NULL,
      phone_number TEXT NOT NULL UNIQUE,
      has_single_address INTEGER NOT NULL DEFAULT 0
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS addresses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      address_details TEXT NOT NULL,
      city TEXT NOT NULL,
      state TEXT NOT NULL,
      pin_code TEXT NOT NULL,
      FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE CASCADE
    )
  `);
  console.log('✅ SQLite ready');
});

// --- Utilities ---
const toInt = (v, def) => {
  const n = parseInt(v,10);
  return Number.isFinite(n) && n>0 ? n : def;
};
const validPhone = p => /^\d{10}$/.test(String(p||''));

// --- Routes ---

app.get('/api/health', (_,res)=>res.json({ok:true}));

// Create Customer (+ optional first address)
app.post('/api/customers', async (req,res,next)=>{
  try {
    const { first_name, last_name, phone_number, address } = req.body;

    if (!first_name || !last_name || !phone_number)
      return res.status(400).json({error:'first_name, last_name, phone_number are required'});
    if (!validPhone(phone_number))
      return res.status(400).json({error:'phone_number must be 10 digits'});

    const insert = await run(
      `INSERT INTO customers(first_name,last_name,phone_number) VALUES (?,?,?)`,
      [first_name.trim(), last_name.trim(), String(phone_number)]
    );
    const customerId = insert.lastID;

    // Optional: create first address if provided
    if (address && address.address_details && address.city && address.state && address.pin_code) {
      await run(
        `INSERT INTO addresses(customer_id,address_details,city,state,pin_code) VALUES (?,?,?,?,?)`,
        [customerId, address.address_details, address.city, address.state, address.pin_code]
      );
    }

    // Update has_single_address flag
    const cnt = await get(`SELECT COUNT(*) AS c FROM addresses WHERE customer_id=?`, [customerId]);
    await run(`UPDATE customers SET has_single_address=? WHERE id=?`, [cnt.c === 1 ? 1 : 0, customerId]);

    const customer = await get(`SELECT * FROM customers WHERE id=?`, [customerId]);
    res.status(201).json({message:'created', data: customer});
  } catch (e) { next(e); }
});

// List Customers (search/filter/sort/paginate)
app.get('/api/customers', async (req,res,next)=>{
  try {
    const { q, city, state, pin, page=1, limit=10, sortBy='id', order='asc' } = req.query;

    const pageNum = toInt(page,1);
    const limitNum = Math.min(toInt(limit,10), 100);
    const offset = (pageNum-1)*limitNum;

    const allowedSort = new Set(['id','first_name','last_name','phone_number']);
    const sort = allowedSort.has(String(sortBy)) ? String(sortBy) : 'id';
    const ord = String(order).toLowerCase()==='desc' ? 'DESC' : 'ASC';

    const where = [];
    const params = [];

    if (q) {
      where.push(`(LOWER(first_name) LIKE ? OR LOWER(last_name) LIKE ? OR phone_number LIKE ?)`);
      params.push(`%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`, `%${q}%`);
    }
    if (city) { where.push(`EXISTS(SELECT 1 FROM addresses a WHERE a.customer_id=c.id AND LOWER(a.city)=?)`); params.push(city.toLowerCase()); }
    if (state){ where.push(`EXISTS(SELECT 1 FROM addresses a WHERE a.customer_id=c.id AND LOWER(a.state)=?)`); params.push(state.toLowerCase()); }
    if (pin)  { where.push(`EXISTS(SELECT 1 FROM addresses a WHERE a.customer_id=c.id AND a.pin_code=?)`); params.push(pin); }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const total = await get(`SELECT COUNT(*) AS t FROM customers c ${whereSql}`, params);
    const rows = await all(
      `
      SELECT c.*,
        (SELECT COUNT(*) FROM addresses a WHERE a.customer_id=c.id) AS address_count
      FROM customers c
      ${whereSql}
      ORDER BY ${sort} ${ord}
      LIMIT ? OFFSET ?
      `,
      [...params, limitNum, offset]
    );

    res.json({ message:'success', data: rows, page: pageNum, limit: limitNum, total: total.t });
  } catch (e) { next(e); }
});

// Get single customer + addresses
app.get('/api/customers/:id', async (req,res,next)=>{
  try {
    const id = Number(req.params.id);
    const customer = await get(`SELECT * FROM customers WHERE id=?`, [id]);
    if (!customer) return res.status(404).json({error:'not found'});
    const addresses = await all(`SELECT * FROM addresses WHERE customer_id=? ORDER BY id DESC`, [id]);
    res.json({ message:'success', data: {...customer, addresses} });
  } catch (e) { next(e); }
});

// Update customer
app.put('/api/customers/:id', async (req,res,next)=>{
  try {
    const id = Number(req.params.id);
    const { first_name, last_name, phone_number } = req.body;
    if (phone_number && !validPhone(phone_number))
      return res.status(400).json({error:'phone_number must be 10 digits'});
    const existing = await get(`SELECT * FROM customers WHERE id=?`, [id]);
    if (!existing) return res.status(404).json({error:'not found'});

    await run(
      `UPDATE customers SET first_name=?, last_name=?, phone_number=? WHERE id=?`,
      [
        first_name ?? existing.first_name,
        last_name ?? existing.last_name,
        phone_number ?? existing.phone_number,
        id
      ]
    );
    const updated = await get(`SELECT * FROM customers WHERE id=?`, [id]);
    res.json({message:'updated', data: updated});
  } catch (e) {
    // handle unique phone violation
    if (e && /UNIQUE/.test(String(e.message))) return res.status(409).json({error:'phone_number already exists'});
    next(e);
  }
});

// Delete customer (blocks if linked addresses exist unless force=1)
app.delete('/api/customers/:id', async (req,res,next)=>{
  try {
    const id = Number(req.params.id);
    const force = String(req.query.force||'') === '1';
    const exists = await get(`SELECT id FROM customers WHERE id=?`, [id]);
    if (!exists) return res.status(404).json({error:'not found'});

    const cnt = await get(`SELECT COUNT(*) AS c FROM addresses WHERE customer_id=?`, [id]);
    if (cnt.c > 0 && !force) {
      return res.status(409).json({error:'linked addresses exist; pass ?force=1 to delete with cascade'});
    }
    await run(`DELETE FROM customers WHERE id=?`, [id]);
    res.json({message:'deleted'});
  } catch (e) { next(e); }
});

// Addresses CRUD
app.post('/api/customers/:id/addresses', async (req,res,next)=>{
  try {
    const customer_id = Number(req.params.id);
    const { address_details, city, state, pin_code } = req.body;
    if (!address_details || !city || !state || !pin_code)
      return res.status(400).json({error:'address_details, city, state, pin_code are required'});

    const parent = await get(`SELECT id FROM customers WHERE id=?`, [customer_id]);
    if (!parent) return res.status(404).json({error:'customer not found'});

    const ins = await run(
      `INSERT INTO addresses(customer_id,address_details,city,state,pin_code) VALUES (?,?,?,?,?)`,
      [customer_id, address_details, city, state, pin_code]
    );

    // Update has_single_address flag
    const cnt = await get(`SELECT COUNT(*) AS c FROM addresses WHERE customer_id=?`, [customer_id]);
    await run(`UPDATE customers SET has_single_address=? WHERE id=?`, [cnt.c === 1 ? 1 : 0, customer_id]);

    const row = await get(`SELECT * FROM addresses WHERE id=?`, [ins.lastID]);
    res.status(201).json({message:'created', data: row});
  } catch (e) { next(e); }
});

app.get('/api/customers/:id/addresses', async (req,res,next)=>{
  try {
    const customer_id = Number(req.params.id);
    const list = await all(`SELECT * FROM addresses WHERE customer_id=? ORDER BY id DESC`, [customer_id]);
    res.json({message:'success', data: list});
  } catch (e) { next(e); }
});

app.put('/api/addresses/:addressId', async (req,res,next)=>{
  try {
    const addressId = Number(req.params.addressId);
    const existing = await get(`SELECT * FROM addresses WHERE id=?`, [addressId]);
    if (!existing) return res.status(404).json({error:'address not found'});

    const { address_details, city, state, pin_code } = req.body;
    await run(
      `UPDATE addresses SET address_details=?, city=?, state=?, pin_code=? WHERE id=?`,
      [
        address_details ?? existing.address_details,
        city ?? existing.city,
        state ?? existing.state,
        pin_code ?? existing.pin_code,
        addressId
      ]
    );

    // Recompute has_single_address for parent
    const cnt = await get(`SELECT COUNT(*) AS c FROM addresses WHERE customer_id=?`, [existing.customer_id]);
    await run(`UPDATE customers SET has_single_address=? WHERE id=?`, [cnt.c === 1 ? 1 : 0, existing.customer_id]);

    const updated = await get(`SELECT * FROM addresses WHERE id=?`, [addressId]);
    res.json({message:'updated', data: updated});
  } catch (e) { next(e); }
});

app.delete('/api/addresses/:addressId', async (req,res,next)=>{
  try {
    const addressId = Number(req.params.addressId);
    const existing = await get(`SELECT * FROM addresses WHERE id=?`, [addressId]);
    if (!existing) return res.status(404).json({error:'address not found'});

    await run(`DELETE FROM addresses WHERE id=?`, [addressId]);

    // Recompute has_single_address for parent
    const cnt = await get(`SELECT COUNT(*) AS c FROM addresses WHERE customer_id=?`, [existing.customer_id]);
    await run(`UPDATE customers SET has_single_address=? WHERE id=?`, [cnt.c === 1 ? 1 : 0, existing.customer_id]);

    res.json({message:'deleted'});
  } catch (e) { next(e); }
});

// Multi-address finder
app.get('/api/customers-with-multiple-addresses', async (req,res,next)=>{
  try {
    const rows = await all(`
      SELECT c.*, 
        (SELECT COUNT(*) FROM addresses a WHERE a.customer_id=c.id) AS address_count
      FROM customers c
      HAVING address_count >= 2
      ORDER BY address_count DESC, id ASC
    `);
    res.json({message:'success', data: rows});
  } catch (e) { next(e); }
});

// Mark has_single_address flag based on actual count
app.post('/api/customers/:id/mark-single-address', async (req,res,next)=>{
  try {
    const id = Number(req.params.id);
    const cnt = await get(`SELECT COUNT(*) AS c FROM addresses WHERE customer_id=?`, [id]);
    if (!cnt) return res.status(404).json({error:'customer not found'});
    const value = cnt.c === 1 ? 1 : 0;
    await run(`UPDATE customers SET has_single_address=? WHERE id=?`, [value, id]);
    res.json({message:'updated', has_single_address: value});
  } catch (e) { next(e); }
});

// Global error handler
app.use((err, req, res, _next) => {
  console.error(err);
  res.status(500).json({error:'internal_error', detail: String(err.message||err)});
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, ()=> console.log(`🚀 API on http://localhost:${PORT}`));
