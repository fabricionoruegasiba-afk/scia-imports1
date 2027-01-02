import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync, rmSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontendData, validateProducts } from '../scripts/validate-products.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/^\uFEFF/, '');
const SQL_0001 = readText('migrations/0001_initial_schema.sql');
const SQL_0002 = readText('migrations/0002_orders_idempotency_and_catalog.sql');
const CATALOG = JSON.parse(readText('catalog/products.json'));
const FRONTEND = parseFrontendData(readText('assets/data/products-data.js'));
const EXPECTED_PRICES = [35000, 140000, 139990, 130000, 75000, 45000, 39990, 45000];
const KEY_A = '11111111-1111-4111-8111-111111111111';
const KEY_B = '22222222-2222-4222-9222-222222222222';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const NOW = '2027-01-02T00:00:00.000Z';

function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SQL_0001);
  return db;
}

function insertCatalog(db, items = CATALOG) {
  const stmt = db.prepare(`
    INSERT INTO products (product_id, active, price_cents, currency, updated_at, name, category, image_path, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const p of items) {
    stmt.run(p.product_id, p.active, p.price_cents, p.currency, NOW, p.name, p.category, p.image_path, p.sort_order);
  }
}

function insertOrder(db, id, idempotencyKey, hash, status = 'created') {
  db.prepare(`
    INSERT INTO orders (order_id, status, currency, subtotal_cents, total_cents, created_at, updated_at, idempotency_key, request_hash, expires_at)
    VALUES (?, ?, 'BRL', 70000, 70000, ?, ?, ?, ?, NULL)
  `).run(id, status, NOW, NOW, idempotencyKey, hash);
}

const names = (db, sql) => db.prepare(sql).all().map((row) => row.name);

test('0001 seguida de 0002 aplica em banco vazio e preserva tabelas, índices e foreign keys', () => {
  const db = freshDb();
  db.exec(SQL_0002);

  const tables = names(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  assert.deepEqual(tables, ['order_items', 'orders', 'products']);

  const indexes = names(db, "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  assert.deepEqual(indexes, [
    'idx_order_items_order',
    'idx_order_items_product',
    'idx_orders_idempotency_key',
    'idx_orders_status_created',
    'idx_products_active',
  ]);

  const products = db.prepare('PRAGMA table_info(products)').all().map((row) => row.name);
  for (const col of ['product_id', 'active', 'price_cents', 'currency', 'updated_at', 'name', 'category', 'image_path', 'sort_order']) {
    assert.ok(products.includes(col), `products.${col} ausente`);
  }
  const orders = db.prepare('PRAGMA table_info(orders)').all().map((row) => row.name);
  for (const col of ['order_id', 'status', 'currency', 'subtotal_cents', 'total_cents', 'created_at', 'updated_at', 'idempotency_key', 'request_hash', 'expires_at']) {
    assert.ok(orders.includes(col), `orders.${col} ausente`);
  }

  const fks = db.prepare('PRAGMA foreign_key_list(order_items)').all();
  assert.equal(fks.length, 2);
  assert.ok(fks.some((row) => row.table === 'orders' && row.on_delete === 'RESTRICT'));
  assert.ok(fks.some((row) => row.table === 'products' && row.on_delete === 'RESTRICT'));
  db.close();
});

test('constraints de products: carga válida e rejeição de campos inválidos', () => {
  const db = freshDb();
  db.exec(SQL_0002);
  insertCatalog(db);
  assert.equal(db.prepare('SELECT count(*) AS n FROM products').get().n, 8);

  const base = { ...CATALOG[0] };
  const attempt = (overrides) => {
    const p = { ...base, ...overrides };
    db.prepare(`
      INSERT INTO products (product_id, active, price_cents, currency, updated_at, name, category, image_path, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(p.product_id, p.active, p.price_cents, p.currency, NOW, p.name, p.category, p.image_path, p.sort_order);
  };

  assert.throws(() => attempt({}), /UNIQUE constraint failed: products\.product_id/);
  assert.throws(() => attempt({ product_id: 'E6B9D145-B34F-45FA-83BB-1ABCF7B3DA17' }), /CHECK constraint failed/);
  assert.throws(() => attempt({ product_id: '11111111-1111-4111-8111-111111111111', price_cents: -1 }), /CHECK constraint failed/);
  assert.throws(() => attempt({ product_id: '11111111-1111-4111-8111-111111111111', currency: 'USD' }), /CHECK constraint failed/);
  assert.throws(() => attempt({ product_id: '11111111-1111-4111-8111-111111111111', active: 2 }), /CHECK constraint failed/);
  assert.throws(() => attempt({ product_id: '11111111-1111-4111-8111-111111111111', name: '   ' }), /CHECK constraint failed/);
  assert.throws(() => attempt({ product_id: '11111111-1111-4111-8111-111111111111', name: 'x'.repeat(121) }), /CHECK constraint failed/);
  assert.throws(() => attempt({ product_id: '11111111-1111-4111-8111-111111111111', category: 'c'.repeat(41) }), /CHECK constraint failed/);
  assert.throws(() => attempt({ product_id: '11111111-1111-4111-8111-111111111111', sort_order: -1 }), /CHECK constraint failed/);
  db.close();
});

test('constraints de orders/order_items, idempotência e foreign keys', () => {
  const db = freshDb();
  db.exec(SQL_0002);
  insertCatalog(db);
  const orderId = '33333333-3333-4333-8333-333333333333';
  const itemId = '44444444-4444-4444-9444-444444444444';
  insertOrder(db, orderId, KEY_A, HASH_A);

  assert.throws(() => insertOrder(db, '55555555-5555-4555-8555-555555555555', KEY_A, HASH_A), /UNIQUE constraint failed: orders\.idempotency_key/);
  assert.throws(() => insertOrder(db, '55555555-5555-4555-8555-555555555555', 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', HASH_A), /CHECK constraint failed/);
  assert.throws(() => insertOrder(db, '55555555-5555-4555-8555-555555555555', KEY_B, 'A'.repeat(64)), /CHECK constraint failed/);
  assert.throws(() => insertOrder(db, '55555555-5555-4555-8555-555555555555', KEY_B, 'a'.repeat(63)), /CHECK constraint failed/);
  assert.throws(() => db.prepare("INSERT INTO orders (order_id, status, subtotal_cents, total_cents, created_at, updated_at) VALUES ('55555555-5555-4555-8555-555555555555', 'created', 0, 0, ?, ?)").run(NOW, NOW), /CHECK constraint failed/);

  const p = CATALOG[0];
  const insertItem = (id, oid, pid, qty, sub) => db.prepare(`
    INSERT INTO order_items (order_item_id, order_id, product_id, product_name_snapshot, unit_price_cents, quantity, subtotal_cents)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, oid, pid, p.name, p.price_cents, qty, sub);

  insertItem(itemId, orderId, p.product_id, 2, p.price_cents * 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM order_items').get().n, 1);
  assert.throws(() => insertItem('66666666-6666-4666-8666-666666666666', orderId, p.product_id, 1, p.price_cents), /UNIQUE constraint failed: order_items\.order_id, order_items\.product_id/);
  assert.throws(() => insertItem('66666666-6666-4666-8666-666666666666', orderId, p.product_id, 0, 0), /CHECK constraint failed/);
  assert.throws(() => insertItem('66666666-6666-4666-8666-666666666666', orderId, p.product_id, 100, p.price_cents * 100), /CHECK constraint failed/);
  assert.throws(() => insertItem('66666666-6666-4666-8666-666666666666', orderId, p.product_id, 1, p.price_cents + 1), /CHECK constraint failed/);
  assert.throws(() => insertItem('66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777', p.product_id, 1, p.price_cents), /FOREIGN KEY constraint failed/);
  assert.throws(() => insertItem('66666666-6666-4666-8666-666666666666', orderId, '77777777-7777-4777-8777-777777777777', 1, p.price_cents), /FOREIGN KEY constraint failed/);
  db.close();
});

test('catálogo: oito produtos válidos e detecção de preço divergente, UUID duplicado e campo inválido', () => {
  const ok = validateProducts(CATALOG, FRONTEND);
  assert.equal(ok.count, 8);
  assert.deepEqual(ok.pricesCents, EXPECTED_PRICES);
  assert.ok(CATALOG.every((p) => p.active === 1));

  const clone = () => JSON.parse(JSON.stringify(CATALOG));
  const mutatedPrice = clone();
  mutatedPrice[2].price_cents += 1;
  assert.throws(() => validateProducts(mutatedPrice, FRONTEND), /does not match frontend price/);

  const duplicated = clone();
  duplicated[1].product_id = duplicated[0].product_id;
  assert.throws(() => validateProducts(duplicated, FRONTEND), /duplicated/);

  const extraField = clone();
  extraField[0].price = 350;
  assert.throws(() => validateProducts(extraField, FRONTEND), /invalid or missing fields/);

  const badCurrency = clone();
  badCurrency[0].currency = 'USD';
  assert.throws(() => validateProducts(badCurrency, FRONTEND), /currency must be BRL/);

  const negative = clone();
  negative[0].price_cents = -35000;
  assert.throws(() => validateProducts(negative, FRONTEND), /non-negative integer/);
});

test('reexecução controlada da migration: não é idempotente e falha em 0001 populado', () => {
  const db = freshDb();
  db.exec(SQL_0002);
  assert.throws(() => db.exec(SQL_0002), /duplicate column name: name/);
  db.close();

  const populated = freshDb();
  const p = CATALOG[0];
  populated.prepare(`
    INSERT INTO products (product_id, price_cents, updated_at) VALUES (?, ?, ?)
  `).run(p.product_id, p.price_cents, NOW);
  assert.throws(() => populated.exec(SQL_0002), /CHECK constraint failed/);
  populated.close();
});

test('persistência em arquivo temporário fora do repositório', { skip: false }, () => {
  const base = tmpdir();
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'scia-p532-'));
  const file = join(dir, 'scia-local.sqlite');

  let db;
  let reopened;
  try {
    const rel = relative(ROOT, resolve(file));
    assert.ok(rel.startsWith('..') || isAbsolute(rel), 'temporário deve ficar fora do repositório');

    db = new DatabaseSync(file);
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(SQL_0001);
    db.exec(SQL_0002);
    insertCatalog(db);
    db.close();
    db = undefined;

    reopened = new DatabaseSync(file);
    assert.equal(reopened.prepare('SELECT count(*) AS n FROM products').get().n, 8);
    assert.equal(reopened.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_orders_idempotency_key'").all().length, 1);
    assert.ok(!readdirSync(dir).includes('.wrangler'));
    reopened.close();
    reopened = undefined;
  } finally {
    db?.close();
    reopened?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
