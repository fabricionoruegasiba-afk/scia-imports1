import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { onRequest } from '../functions/api/orders.js';
import { createD1Binding } from './helpers/d1-mock.mjs';
import { canonicalBody, sha256Hex, sortItemsByProductId } from '../lib/orders/canonical.js';
import { MAX_TOTAL_CENTS } from '../lib/orders/money.js';
import { MAX_BODY_BYTES } from '../lib/orders/validation.js';
import { OFFICIAL_ORIGIN } from '../lib/orders/origin.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/^\uFEFF/, '');
const SQL_0001 = readText('migrations/0001_initial_schema.sql');
const SQL_0002 = readText('migrations/0002_orders_idempotency_and_catalog.sql');
const CATALOG = JSON.parse(readText('catalog/products.json'));

const P1 = CATALOG[0].product_id; // 35000 cents
const P2 = CATALOG[1].product_id; // 140000 cents
const P3 = CATALOG[2].product_id; // 139990 cents
const KEY_A = '11111111-1111-4111-8111-111111111111';
const KEY_B = '22222222-2222-4222-9222-222222222222';
const KEY_C = '33333333-3333-4333-8333-333333333333';
const KEY_D = '44444444-4444-4444-9444-444444444444';
const KEY_E = '55555555-5555-4555-8555-555555555555';
const URL = 'https://scia-imports.pages.dev/api/orders';

function createTestEnv({ withDb = true, bindingOptions = {}, allowedOrigins = OFFICIAL_ORIGIN } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(SQL_0001);
  sqlite.exec(SQL_0002);
  const insert = sqlite.prepare(`
    INSERT INTO products (product_id, active, price_cents, currency, updated_at, name, category, image_path, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const p of CATALOG) {
    insert.run(p.product_id, p.active, p.price_cents, p.currency, '2027-01-02T00:00:00.000Z', p.name, p.category, p.image_path, p.sort_order);
  }
  const env = { SCIA_DB: withDb ? createD1Binding(sqlite, bindingOptions) : undefined };
  if (allowedOrigins !== undefined) env.ALLOWED_ORIGINS = allowedOrigins;

  const counts = () => ({
    orders: sqlite.prepare('SELECT count(*) AS n FROM orders').get().n,
    items: sqlite.prepare('SELECT count(*) AS n FROM order_items').get().n,
  });

  return { env, sqlite, counts };
}

function request(body, { key = KEY_A, contentType = 'application/json', method = 'POST', origin = OFFICIAL_ORIGIN, headers = {} } = {}) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  return new Request(URL, {
    method,
    headers: {
      ...(origin === null ? {} : { Origin: origin }),
      ...(contentType === null ? {} : { 'Content-Type': contentType }),
      ...(key === null ? {} : { 'Idempotency-Key': key }),
      ...headers,
    },
    body: method === 'GET' || method === 'HEAD' ? undefined : payload,
  });
}

async function post(body, options, env) {
  return onRequest({ request: request(body, options), env });
}

async function assertError(response, status, code) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Vary'), 'Origin');
  const data = await response.json();
  assert.equal(data.ok, false);
  assert.equal(data.error, code);
  return data;
}

function assertSecurityHeaders(response) {
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('Vary'), 'Origin');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), OFFICIAL_ORIGIN);
  assert.notEqual(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(response.headers.get('Access-Control-Allow-Credentials'), null);
}

test('D1 API contract: first(), all(), run() e batch() retornam os formatos documentados', async () => {
  const { env, sqlite } = createTestEnv();
  const db = env.SCIA_DB;

  const first = await db.prepare('SELECT product_id, name FROM products WHERE product_id = ?').bind(P1).first();
  assert.equal(first.product_id, P1);
  assert.equal(first.name, CATALOG[0].name);
  assert.equal(await db.prepare('SELECT product_id FROM products WHERE product_id = ?').bind('missing').first(), null);
  assert.equal(await db.prepare('SELECT name FROM products WHERE product_id = ?').bind(P1).first('name'), CATALOG[0].name);

  const all = await db.prepare('SELECT product_id FROM products').all();
  assert.equal(all.success, true);
  assert.ok(all.meta && typeof all.meta.duration === 'number');
  assert.equal(all.results.length, 8);

  const runSelect = await db.prepare('SELECT product_id FROM products WHERE product_id = ?').bind(P2).run();
  assert.equal(runSelect.success, true);
  assert.ok(runSelect.meta && Array.isArray(runSelect.results));
  assert.equal(runSelect.results[0].product_id, P2);

  const results = await db.batch([
    db.prepare('INSERT INTO orders (order_id, status, subtotal_cents, total_cents, created_at, updated_at, idempotency_key, request_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(KEY_A, 'created', 0, 0, '2027-01-02T00:00:00.000Z', '2027-01-02T00:00:00.000Z', KEY_B, 'a'.repeat(64)),
  ]);
  assert.equal(results.length, 1);
  assert.equal(results[0].success, true);
  assert.ok(results[0].meta && Array.isArray(results[0].results));
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM orders').get().n, 1);
  sqlite.close();
});

test('1. pedido válido com um produto usa preço do servidor e estado inicial created', async () => {
  const { env, sqlite, counts } = createTestEnv();
  const res = await post({ items: [{ productId: P1, quantity: 2 }] }, { key: KEY_A }, env);
  assert.equal(res.status, 201);
  assertSecurityHeaders(res);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.replayed, undefined);
  assert.match(data.order.orderId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(data.order.status, 'created');
  assert.equal(data.order.currency, 'BRL');
  assert.equal(data.order.subtotalCents, 70000);
  assert.equal(data.order.totalCents, 70000);
  assert.deepEqual(data.order.items, [{
    productId: P1,
    name: CATALOG[0].name,
    unitPriceCents: 35000,
    quantity: 2,
    subtotalCents: 70000,
  }]);
  assert.deepEqual(counts(), { orders: 1, items: 1 });
  const row = sqlite.prepare('SELECT idempotency_key, request_hash, expires_at FROM orders').get();
  assert.equal(row.idempotency_key, KEY_A);
  assert.match(row.request_hash, /^[0-9a-f]{64}$/);
  assert.equal(row.expires_at, null);
  sqlite.close();
});

test('2. pedido válido com múltiplos produtos calcula centavos inteiros', async () => {
  const { env, sqlite, counts } = createTestEnv();
  const res = await post({ items: [
    { productId: P3, quantity: 1 },
    { productId: P1, quantity: 3 },
    { productId: P2, quantity: 2 },
  ] }, { key: KEY_A }, env);
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.order.totalCents, 139990 + 35000 * 3 + 140000 * 2);
  assert.equal(data.order.subtotalCents, data.order.totalCents);
  assert.deepEqual(data.order.items.map((i) => i.productId), [P1, P2, P3].sort());
  assert.equal(data.order.items.find((i) => i.productId === P3).subtotalCents, 139990);
  assert.deepEqual(counts(), { orders: 1, items: 3 });
  sqlite.close();
});

test('2b. preço é exclusivamente o do banco D1, não de products.json nem do frontend', async () => {
  const { env, sqlite } = createTestEnv();
  sqlite.prepare('UPDATE products SET price_cents = 99999 WHERE product_id = ?').run(P1);
  const res = await post({ items: [{ productId: P1, quantity: 1 }] }, { key: KEY_A }, env);
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.order.items[0].unitPriceCents, 99999);
  assert.equal(data.order.totalCents, 99999);
  sqlite.close();
});

test('3. produto inexistente rejeita o pedido inteiro', async () => {
  const { env, sqlite, counts } = createTestEnv();
  const res = await post({ items: [
    { productId: P1, quantity: 1 },
    { productId: '99999999-9999-4999-8999-999999999999', quantity: 1 },
  ] }, { key: KEY_A }, env);
  await assertError(res, 400, 'product_unavailable');
  assert.deepEqual(counts(), { orders: 0, items: 0 });
  sqlite.close();
});

test('4. produto inativo rejeita o pedido inteiro', async () => {
  const { env, sqlite, counts } = createTestEnv();
  sqlite.prepare('UPDATE products SET active = 0 WHERE product_id = ?').run(P2);
  const res = await post({ items: [
    { productId: P1, quantity: 1 },
    { productId: P2, quantity: 1 },
  ] }, { key: KEY_A }, env);
  await assertError(res, 400, 'product_unavailable');
  assert.deepEqual(counts(), { orders: 0, items: 0 });
  sqlite.close();
});

test('5. quantidade inválida (0, 100, fracionária, string)', async () => {
  for (const quantity of [0, 100, 1.5, '2', -1, null]) {
    const { env, sqlite, counts } = createTestEnv();
    const res = await post({ items: [{ productId: P1, quantity }] }, { key: KEY_A }, env);
    await assertError(res, 400, 'invalid_quantity');
    assert.deepEqual(counts(), { orders: 0, items: 0 });
    sqlite.close();
  }
});

test('6. UUID inválido no produto e na Idempotency-Key', async () => {
  const { env, sqlite } = createTestEnv();
  for (const productId of [P1.toUpperCase(), 'not-a-uuid', '11111111-1111-1111-8111-111111111111']) {
    await assertError(await post({ items: [{ productId, quantity: 1 }] }, { key: KEY_A }, env), 400, 'invalid_product_id');
  }
  for (const key of ['AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', 'abc', null]) {
    await assertError(await post({ items: [{ productId: P1, quantity: 1 }] }, { key }, env), 400, 'invalid_idempotency_key');
  }
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
  sqlite.close();
});

test('7. produto duplicado no mesmo pedido', async () => {
  const { env, sqlite, counts } = createTestEnv();
  const res = await post({ items: [
    { productId: P1, quantity: 1 },
    { productId: P1, quantity: 2 },
  ] }, { key: KEY_A }, env);
  await assertError(res, 400, 'duplicate_product');
  assert.deepEqual(counts(), { orders: 0, items: 0 });
  sqlite.close();
});

test('8. lista vazia e lista acima de 20 itens', async () => {
  const { env, sqlite, counts } = createTestEnv();
  await assertError(await post({ items: [] }, { key: KEY_A }, env), 400, 'invalid_items');
  const many = Array.from({ length: 21 }, (_, i) => ({
    productId: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
    quantity: 1,
  }));
  await assertError(await post({ items: many }, { key: KEY_A }, env), 400, 'invalid_items');
  assert.deepEqual(counts(), { orders: 0, items: 0 });
  sqlite.close();


});

test('9. campos extras contendo preço, subtotal, total ou moeda são rejeitados', async () => {
  const { env, sqlite, counts } = createTestEnv();
  const badBodies = [
    { items: [{ productId: P1, quantity: 1, price_cents: 1 }] },
    { items: [{ productId: P1, quantity: 1 }], totalCents: 1 },
    { items: [{ productId: P1, quantity: 1 }], currency: 'USD' },
    { items: [{ productId: P1, quantity: 1 }], customer: { name: 'x' } },
    [{ productId: P1, quantity: 1 }],
    {},
    null,
  ];
  for (const body of badBodies) {
    await assertError(await post(body, { key: KEY_A }, env), 400, 'invalid_payload');
  }
  assert.deepEqual(counts(), { orders: 0, items: 0 });
  sqlite.close();
});

test('10. corpo acima de 8 KB é rejeitado', async () => {
  const { env, sqlite, counts } = createTestEnv();
  const big = JSON.stringify({ items: [{ productId: P1, quantity: 1 }], pad: 'x'.repeat(MAX_BODY_BYTES) });
  assert.ok(new TextEncoder().encode(big).length > MAX_BODY_BYTES);
  await assertError(await post(big, { key: KEY_A }, env), 413, 'payload_too_large');
  await assertError(await post(big, { key: KEY_A, headers: { 'Content-Length': String(big.length) } }, env), 413, 'payload_too_large');
  assert.deepEqual(counts(), { orders: 0, items: 0 });
  sqlite.close();
});

test('11. total acima de R$ 100.000,00 é rejeitado', async () => {
  const { env, sqlite, counts } = createTestEnv();
  // P2 = 140000 cents; 140000 * 99 = 13.860.000 > MAX_TOTAL_CENTS
  assert.ok(140000 * 99 > MAX_TOTAL_CENTS);
  const res = await post({ items: [{ productId: P2, quantity: 99 }] }, { key: KEY_A }, env);
  await assertError(res, 400, 'total_exceeds_limit');
  assert.deepEqual(counts(), { orders: 0, items: 0 });
  sqlite.close();
});

test('12. ausência do binding SCIA_DB retorna 503', async () => {
  const { env } = createTestEnv({ withDb: false });
  await assertError(await post({ items: [{ productId: P1, quantity: 1 }] }, { key: KEY_A }, env), 503, 'database_unavailable');
});

test('13. mesma chave e mesmo conteúdo retornam o pedido já criado', async () => {
  const { env, sqlite, counts } = createTestEnv();
  const body = { items: [{ productId: P1, quantity: 2 }] };
  const first = await post(body, { key: KEY_A }, env);
  assert.equal(first.status, 201);
  const firstData = await first.json();

  const second = await post(body, { key: KEY_A }, env);
  assert.equal(second.status, 200);
  assertSecurityHeaders(second);
  const secondData = await second.json();
  assert.equal(secondData.ok, true);
  assert.equal(secondData.replayed, true);
  assert.deepEqual(secondData.order, firstData.order);
  assert.deepEqual(counts(), { orders: 1, items: 1 });
  sqlite.close();
});

test('14. mesma chave com conteúdo diferente retorna 409', async () => {
  const { env, sqlite, counts } = createTestEnv();
  assert.equal((await post({ items: [{ productId: P1, quantity: 2 }] }, { key: KEY_A }, env)).status, 201);
  await assertError(await post({ items: [{ productId: P1, quantity: 3 }] }, { key: KEY_A }, env), 409, 'idempotency_key_conflict');
  assert.deepEqual(counts(), { orders: 1, items: 1 });
  sqlite.close();
});

test('15. hash canônico independe da ordem dos itens no JSON', async () => {
  const a = [{ productId: P1, quantity: 2 }, { productId: P2, quantity: 1 }];
  const b = [{ productId: P2, quantity: 1 }, { productId: P1, quantity: 2 }];
  assert.equal(canonicalBody(a), canonicalBody(b));
  assert.equal(await sha256Hex(canonicalBody(a)), await sha256Hex(canonicalBody(b)));
  assert.deepEqual(sortItemsByProductId(b).map((i) => i.productId), [P1, P2].sort());

  const { env, sqlite, counts } = createTestEnv();
  const first = await post({ items: a }, { key: KEY_A }, env);
  const second = await post({ items: b }, { key: KEY_A }, env);
  assert.equal(first.status, 201);
  assert.equal(second.status, 200);
  const firstData = await first.json();
  const secondData = await second.json();
  assert.equal(secondData.replayed, true);
  assert.equal(secondData.order.orderId, firstData.order.orderId);
  assert.deepEqual(secondData.order, firstData.order);
  assert.deepEqual(counts(), { orders: 1, items: 2 });
  sqlite.close();
});

test('16. falha na persistência não deixa pedido parcial (rollback do batch)', async () => {
  const { env, sqlite, counts } = createTestEnv();
  sqlite.exec(`
    CREATE TRIGGER fail_second_item BEFORE INSERT ON order_items
    WHEN NEW.product_id = '${P2}'
    BEGIN SELECT RAISE(ABORT, 'simulated persistence failure'); END;
  `);
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args);
  try {
    const res = await post({ items: [{ productId: P1, quantity: 1 }, { productId: P2, quantity: 1 }] }, { key: KEY_A }, env);
    assert.equal(res.status, 500);
    const text = await res.text();
    assert.equal(text, JSON.stringify({ ok: false, error: 'internal_error' }));
    assert.ok(!text.includes('simulated persistence failure'));
    assert.ok(!text.includes('sqlite'));
  } finally {
    console.error = original;
  }
  assert.deepEqual(logs, [['orders_api_internal_error']]);
  assert.deepEqual(counts(), { orders: 0, items: 0 });
  sqlite.close();
});

test('17. duas requisições concorrentes com a mesma chave criam apenas um pedido', async () => {
  let waiting = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const { env, sqlite, counts } = createTestEnv({
    bindingOptions: {
      beforeBatch: async () => {
        waiting += 1;
        if (waiting === 2) release();
        await gate;
      },
    },
  });
  const body = { items: [{ productId: P1, quantity: 1 }] };
  const [resA, resB] = await Promise.all([
    post(body, { key: KEY_A }, env),
    post(body, { key: KEY_A }, env),
  ]);
  assert.deepEqual([resA.status, resB.status].sort(), [200, 201]);
  const dataA = await resA.json();
  const dataB = await resB.json();
  assert.equal(dataA.order.orderId, dataB.order.orderId);
  assert.equal(dataA.order.orderId.length, 36);
  assert.deepEqual(counts(), { orders: 1, items: 1 });
  sqlite.close();
});

test('segurança: método, content-type, JSON inválido, Origin e ausência de logs sensíveis', async () => {
  const { env, sqlite } = createTestEnv();
  for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS']) {
    const res = await onRequest({ request: request(null, { method }), env });
    await assertError(res, 405, 'method_not_allowed');
    assert.equal(res.headers.get('Allow'), 'POST');
  }
  await assertError(await post({ items: [] }, { contentType: 'text/plain' }, env), 415, 'unsupported_media_type');
  await assertError(await post({ items: [] }, { contentType: null }, env), 415, 'unsupported_media_type');
  await assertError(await post('{invalid', { key: KEY_A }, env), 400, 'invalid_json');
  await assertError(await post({ items: [{ productId: P1, quantity: 1 }] }, {
    key: KEY_A,
    headers: { Origin: 'https://evil.example' },
  }, env), 403, 'origin_not_allowed');

  const ok = await post({ items: [{ productId: P1, quantity: 1 }] }, {
    key: KEY_A,
    headers: { Origin: 'https://scia-imports.pages.dev' },
  }, env);
  assert.equal(ok.status, 201);
  assertSecurityHeaders(ok);

  // Chave diferente e payload inválido: ensure no logs of key/payload/SQL.
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args);
  try {
    sqlite.exec('DROP TABLE order_items'); // forces "no such table" -> 503
    await assertError(await post({ items: [{ productId: P1, quantity: 1 }] }, { key: KEY_E }, env), 503, 'database_unavailable');
  } finally {
    console.error = original;
  }
  assert.deepEqual(logs, []);
  sqlite.close();
});
