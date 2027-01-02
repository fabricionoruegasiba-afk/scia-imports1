import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { onRequest } from '../functions/api/orders.js';
import { createD1Binding } from './helpers/d1-mock.mjs';
import { isCanonicalOrigin, OFFICIAL_ORIGIN, validateRequestOrigin } from '../lib/orders/origin.js';
import { MAX_BODY_BYTES, ValidationError } from '../lib/orders/validation.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/^\uFEFF/, '');
const SQL_0001 = readText('migrations/0001_initial_schema.sql');
const SQL_0002 = readText('migrations/0002_orders_idempotency_and_catalog.sql');
const CATALOG = JSON.parse(readText('catalog/products.json'));
const P1 = CATALOG[0].product_id;
const KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const URL = 'https://scia-imports.pages.dev/api/orders';

function setup(options = {}) {
  const { withDb = true } = options;
  const allowedOrigins = Object.hasOwn(options, 'allowedOrigins') ? options.allowedOrigins : OFFICIAL_ORIGIN;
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
  const env = { SCIA_DB: withDb ? createD1Binding(sqlite) : undefined };
  if (allowedOrigins !== undefined) env.ALLOWED_ORIGINS = allowedOrigins;
  return { env, sqlite, orderCount: () => sqlite.prepare('SELECT count(*) AS n FROM orders').get().n };
}

function makeRequest(options = {}) {
  const {
    method = 'POST',
    body = { items: [{ productId: P1, quantity: 1 }] },
    headers = {},
  } = options;
  const origin = Object.hasOwn(options, 'origin') ? options.origin : OFFICIAL_ORIGIN;
  const contentType = Object.hasOwn(options, 'contentType')
    ? options.contentType
    : (method === 'OPTIONS' ? undefined : 'application/json');
  const h = {};
  if (origin !== undefined) h.Origin = origin;
  if (contentType !== undefined) h['Content-Type'] = contentType;
  if (method === 'POST') h['Idempotency-Key'] = KEY;
  Object.assign(h, headers);
  return new Request(URL, {
    method,
    headers: h,
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
}

function makeByteStream(bytesOrLength, chunkSize = 1024) {
  const bytes = typeof bytesOrLength === 'number'
    ? new Uint8Array(bytesOrLength).fill(0x78)
    : bytesOrLength;
  const state = { cancelled: false, emitted: 0 };
  let offset = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + chunkSize, bytes.byteLength);
      controller.enqueue(bytes.slice(offset, end));
      state.emitted += end - offset;
      offset = end;
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

function makeFailingByteStream(firstChunk, error) {
  let sent = false;
  return new ReadableStream({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(firstChunk);
      } else {
        controller.error(error);
      }
    },
  });
}

async function call(options, env) {
  const res = await onRequest({ request: makeRequest(options), env });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { res, json, text };
}

function assertNoPermissiveCors(res) {
  assert.notEqual(res.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(res.headers.get('Access-Control-Allow-Credentials'), null);
  assert.equal(res.headers.get('Vary'), 'Origin');
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
}

test('1. Origin oficial permitido: ACAO exato, sem credenciais', async () => {
  const { env, sqlite } = setup();
  const { res, json } = await call({}, env);
  assert.equal(res.status, 201);
  assert.equal(json.ok, true);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), OFFICIAL_ORIGIN);
  assertNoPermissiveCors(res);
  sqlite.close();
});

test('2. Origin não autorizado é rejeitado sem refletir o header', async () => {
  const { env, sqlite } = setup();
  for (const origin of ['https://evil.example', 'http://scia-imports.pages.dev']) {
    const { res, json } = await call({ origin }, env);
    assert.equal(res.status, 403);
    assert.equal(json.error, 'origin_not_allowed');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
    assertNoPermissiveCors(res);
  }
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
  sqlite.close();
});

test('3. Origin: null é rejeitado', async () => {
  const { env, sqlite } = setup();
  const { res, json } = await call({ origin: 'null' }, env);
  assert.equal(res.status, 403);
  assert.equal(json.error, 'origin_not_allowed');
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  sqlite.close();
});

test('4. Origens malformadas são rejeitadas', async () => {
  const { env, sqlite } = setup();
  const malformed = [
    '*', 'not-an-origin', 'https://', 'https://scia-imports.pages.dev/path',
    'https://scia-imports.pages.dev?x=1', 'https://user@scia-imports.pages.dev',
    'https://SCIA-IMPORTS.PAGES.DEV', 'https://scia-imports.pages.dev/',
  ];
  for (const origin of malformed) {
    const { res, json } = await call({ origin }, env);
    assert.equal(res.status, 403, `origin=${origin}`);
    assert.equal(json.error, 'origin_not_allowed');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  }

  // Fetch Headers trims leading/trailing OWS, so validate exact whitespace rejection directly.
  for (const padded of ['https://scia-imports.pages.dev ', ' https://scia-imports.pages.dev']) {
    assert.equal(isCanonicalOrigin(padded), false);
    const stubRequest = { headers: { get: (name) => (name === 'Origin' ? padded : null) } };
    assert.throws(
      () => validateRequestOrigin(stubRequest, OFFICIAL_ORIGIN),
      (err) => err instanceof ValidationError && err.status === 403 && err.code === 'origin_not_allowed',
    );
  }
  sqlite.close();
});

test('5. Hostnames parecidos (substring / sufixo / userinfo) são rejeitados', async () => {
  const { env, sqlite } = setup();
  const lookalikes = [
    'https://scia-imports.pages.dev.evil.example',
    'https://evil-scia-imports.pages.dev',
    'https://scia-imports-pages.dev',
    'https://scia-imports.pages.dev@evil.example',
    'https://sub.scia-imports.pages.dev',
    'https://scia-imports.pages.dev.evil',
  ];
  for (const origin of lookalikes) {
    const { res, json } = await call({ origin }, env);
    assert.equal(res.status, 403, `origin=${origin}`);
    assert.equal(json.error, 'origin_not_allowed');
  }
  sqlite.close();
});

test('6. Porta inesperada é rejeitada (comparação exata)', async () => {
  const { env, sqlite } = setup();
  for (const origin of [
    'https://scia-imports.pages.dev:8443',
    'https://scia-imports.pages.dev:443',
    'https://scia-imports.pages.dev:8080',
  ]) {
    const { res, json } = await call({ origin }, env);
    assert.equal(res.status, 403, `origin=${origin}`);
    assert.equal(json.error, 'origin_not_allowed');
  }
  sqlite.close();
});

test('7. Ausência, valor vazio ou não-string de ALLOWED_ORIGINS falha de forma segura (503)', async () => {
  for (const value of [undefined, '', ['https://scia-imports.pages.dev']]) {
    const { env, sqlite } = setup({ allowedOrigins: value });
    const { res, json } = await call({}, env);
    assert.equal(res.status, 503, `config=${String(value)}`);
    assert.equal(json.error, 'origin_policy_unconfigured');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
    sqlite.close();
  }
});

test('8. ALLOWED_ORIGINS inválida falha de forma segura (503, nunca libera tudo)', async () => {
  assert.equal(isCanonicalOrigin(''), false);
  assert.equal(isCanonicalOrigin(['https://scia-imports.pages.dev']), false);
  const invalid = [
    '*', 'null', 'http://scia-imports.pages.dev',
    'https://*.pages.dev', 'https://scia-imports.pages.dev/',
    'https://scia-imports.pages.dev, https://other.example',
    'https://scia-imports.pages.dev:99999',
    'https://scia-imports.pages.dev:0',
  ];
  for (const value of invalid) {
    assert.equal(isCanonicalOrigin(value), false, `should reject ${String(value)}`);
    const { env, sqlite } = setup({ allowedOrigins: value });
    const { res, json } = await call({}, env);
    assert.equal(res.status, 503, `config=${String(value)}`);
    assert.equal(json.error, 'origin_policy_invalid');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
    sqlite.close();
  }
  assert.equal(isCanonicalOrigin(OFFICIAL_ORIGIN), true);
});

test('9. Requisição sem header Origin é rejeitada', async () => {
  const { env, sqlite } = setup();
  const { res, json } = await call({ origin: undefined }, env);
  assert.equal(res.status, 403);
  assert.equal(json.error, 'origin_required');
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  sqlite.close();
});

test('10. Preflight OPTIONS restrito à origem configurada (sem body e sem Content-Type)', async () => {
  const { env, sqlite } = setup();
  const validReq = makeRequest({
    method: 'OPTIONS',
    origin: OFFICIAL_ORIGIN,
    headers: {
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type, idempotency-key',
    },
  });
  assert.equal(validReq.headers.get('Content-Type'), null);
  assert.equal(validReq.body, null);

  const valid = await onRequest({ request: validReq, env });
  assert.equal(valid.status, 204);
  assert.equal(valid.headers.get('Access-Control-Allow-Origin'), OFFICIAL_ORIGIN);
  assert.equal(valid.headers.get('Access-Control-Allow-Methods'), 'POST');
  assert.equal(valid.headers.get('Access-Control-Allow-Headers'), 'content-type, idempotency-key');
  assert.equal(valid.headers.get('Access-Control-Max-Age'), '600');
  assertNoPermissiveCors(valid);

  const badOrigin = await onRequest({
    request: makeRequest({
      method: 'OPTIONS',
      origin: 'https://evil.example',
      headers: { 'Access-Control-Request-Method': 'POST' },
    }),
    env,
  });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.headers.get('Access-Control-Allow-Origin'), null);
  assertNoPermissiveCors(badOrigin);

  const noOrigin = await onRequest({
    request: makeRequest({
      method: 'OPTIONS',
      origin: undefined,
      headers: { 'Access-Control-Request-Method': 'POST' },
    }),
    env,
  });
  assert.equal(noOrigin.status, 403);
  assert.equal(noOrigin.headers.get('Access-Control-Allow-Origin'), null);

  const missingAcrMethod = await onRequest({
    request: makeRequest({
      method: 'OPTIONS',
      origin: OFFICIAL_ORIGIN,
    }),
    env,
  });
  assert.equal(missingAcrMethod.status, 405);
  assert.equal(missingAcrMethod.headers.get('Allow'), 'POST');
  assert.equal(missingAcrMethod.headers.get('Access-Control-Allow-Origin'), null);

  const badMethod = await onRequest({
    request: makeRequest({
      method: 'OPTIONS',
      headers: { 'Access-Control-Request-Method': 'GET' },
    }),
    env,
  });
  assert.equal(badMethod.status, 405);
  assert.equal(badMethod.headers.get('Allow'), 'POST');
  assert.equal(badMethod.headers.get('Access-Control-Allow-Origin'), null);

  const badHeader = await onRequest({
    request: makeRequest({
      method: 'OPTIONS',
      headers: {
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization',
      },
    }),
    env,
  });
  assert.equal(badHeader.status, 403);
  assert.equal(badHeader.headers.get('Access-Control-Allow-Origin'), null);

  for (const extra of [
    { 'Access-Control-Request-Credentials': 'true' },
    { Cookie: 'session=abc' },
    { Authorization: 'Bearer token' },
  ]) {
    const res = await onRequest({
      request: makeRequest({
        method: 'OPTIONS',
        headers: { 'Access-Control-Request-Method': 'POST', ...extra },
      }),
      env,
    });
    assert.equal(res.status, 403, `header=${Object.keys(extra)[0]}`);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
    assertNoPermissiveCors(res);
  }

  const unconfigured = setup({ allowedOrigins: undefined });
  const unconfRes = await onRequest({
    request: makeRequest({
      method: 'OPTIONS',
      headers: { 'Access-Control-Request-Method': 'POST' },
    }),
    env: unconfigured.env,
  });
  assert.equal(unconfRes.status, 503);
  assert.equal((await unconfRes.json()).error, 'origin_policy_unconfigured');
  assert.equal(unconfRes.headers.get('Access-Control-Allow-Origin'), null);
  unconfigured.sqlite.close();
  sqlite.close();
});

test('11. Content-Type incorreto, JSON malformado, UTF-8 inválido e Content-Length malformado', async () => {
  const { env, sqlite } = setup();
  assert.equal((await call({ contentType: 'text/plain' }, env)).json.error, 'unsupported_media_type');
  assert.equal((await call({ contentType: undefined }, env)).json.error, 'unsupported_media_type');
  assert.equal((await call({ body: '{broken' }, env)).json.error, 'invalid_json');

  const invalidUtf8 = new Request(URL, {
    method: 'POST',
    headers: {
      Origin: OFFICIAL_ORIGIN,
      'Content-Type': 'application/json',
      'Idempotency-Key': KEY,
      'Content-Length': '4',
    },
    body: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
  });
  const utf8Res = await onRequest({ request: invalidUtf8, env });
  assert.equal(utf8Res.status, 400);
  assert.equal((await utf8Res.json()).error, 'invalid_json');

  const badLength = await onRequest({
    request: new Request(URL, {
      method: 'POST',
      headers: {
        Origin: OFFICIAL_ORIGIN,
        'Content-Type': 'application/json',
        'Idempotency-Key': KEY,
        'Content-Length': 'abc',
      },
      body: '{}',
    }),
    env,
  });
  assert.equal(badLength.status, 400);
  assert.equal((await badLength.json()).error, 'invalid_content_length');
  const duplicateLength = await onRequest({
    request: new Request(URL, {
      method: 'POST',
      headers: {
        Origin: OFFICIAL_ORIGIN,
        'Content-Type': 'application/json',
        'Idempotency-Key': KEY,
        'Content-Length': '10, 10',
      },
      body: '{}',
    }),
    env,
  });
  assert.equal(duplicateLength.status, 400);
  assert.equal((await duplicateLength.json()).error, 'invalid_content_length');
  assertNoPermissiveCors(duplicateLength);

  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
  sqlite.close();
});

test('12. Corpo acima de 8 KB é bloqueado durante a leitura em streaming (inclusive com Content-Length menor)', async () => {
  const { env, sqlite } = setup();

  // Real streaming > 8 KB with no Content-Length header.
  const { stream, state } = makeByteStream(MAX_BODY_BYTES + 1, 1024);
  const streamedReq = new Request(URL, {
    method: 'POST',
    headers: { Origin: OFFICIAL_ORIGIN, 'Content-Type': 'application/json', 'Idempotency-Key': KEY },
    body: stream,
    duplex: 'half',
  });
  assert.equal(streamedReq.headers.get('Content-Length'), null);
  const streamed = await onRequest({ request: streamedReq, env });
  assert.equal(streamed.status, 413);
  assert.equal((await streamed.json()).error, 'payload_too_large');
  assert.equal(state.cancelled, true);
  assert.equal(streamed.headers.get('Access-Control-Allow-Origin'), OFFICIAL_ORIGIN);
  assertNoPermissiveCors(streamed);

  // Content-Length declared smaller than the actual streamed body.
  const spoofed = makeByteStream(MAX_BODY_BYTES + 1, 2048);
  const spoofedReq = new Request(URL, {
    method: 'POST',
    headers: {
      Origin: OFFICIAL_ORIGIN,
      'Content-Type': 'application/json',
      'Idempotency-Key': KEY,
      'Content-Length': '20',
    },
    body: spoofed.stream,
    duplex: 'half',
  });
  const spoofedRes = await onRequest({ request: spoofedReq, env });
  assert.equal(spoofedRes.status, 413);
  assert.equal((await spoofedRes.json()).error, 'payload_too_large');
  assert.equal(spoofed.state.cancelled, true);
  assert.equal(spoofedRes.headers.get('Access-Control-Allow-Origin'), OFFICIAL_ORIGIN);
  assertNoPermissiveCors(spoofedRes);

  // Declared Content-Length above 8 KB.
  const declared = await onRequest({
    request: new Request(URL, {
      method: 'POST',
      headers: {
        Origin: OFFICIAL_ORIGIN,
        'Content-Type': 'application/json',
        'Idempotency-Key': KEY,
        'Content-Length': String(MAX_BODY_BYTES + 1),
      },
      body: '{}',
    }),
    env,
  });
  assert.equal(declared.status, 413);
  assert.equal((await declared.json()).error, 'payload_too_large');
  assert.equal(declared.headers.get('Access-Control-Allow-Origin'), OFFICIAL_ORIGIN);
  assertNoPermissiveCors(declared);

  // Multi-byte UTF-8: fewer than 8192 characters, more than 8192 bytes.
  const multiBytePayload = new TextEncoder().encode('{"a":"' + 'é'.repeat(4200) + '"}');
  assert.ok(multiBytePayload.byteLength > MAX_BODY_BYTES);
  assert.ok(('{"a":"' + 'é'.repeat(4200) + '"}').length < MAX_BODY_BYTES);
  const utf8Stream = makeByteStream(multiBytePayload, 1024);
  const utf8Res = await onRequest({
    request: new Request(URL, {
      method: 'POST',
      headers: { Origin: OFFICIAL_ORIGIN, 'Content-Type': 'application/json', 'Idempotency-Key': KEY },
      body: utf8Stream.stream,
      duplex: 'half',
    }),
    env,
  });
  assert.equal(utf8Res.status, 413);
  assert.equal((await utf8Res.json()).error, 'payload_too_large');
  assert.equal(utf8Stream.state.cancelled, true);
  assertNoPermissiveCors(utf8Res);

  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
  sqlite.close();
});

test('12b. Limite exato de 8192 bytes é aceito e 8193 bytes é rejeitado', async () => {
  const { env, sqlite } = setup();
  const base = JSON.stringify({ items: [{ productId: P1, quantity: 1 }] });
  const exact = base + ' '.repeat(MAX_BODY_BYTES - Buffer.byteLength(base, 'utf8'));
  const over = exact + ' ';
  assert.equal(Buffer.byteLength(exact, 'utf8'), MAX_BODY_BYTES);
  assert.equal(Buffer.byteLength(over, 'utf8'), MAX_BODY_BYTES + 1);

  const exactStream = makeByteStream(new TextEncoder().encode(exact), 1024);
  const okRes = await onRequest({
    request: new Request(URL, {
      method: 'POST',
      headers: { Origin: OFFICIAL_ORIGIN, 'Content-Type': 'application/json', 'Idempotency-Key': KEY },
      body: exactStream.stream,
      duplex: 'half',
    }),
    env,
  });
  assert.equal(okRes.status, 201);
  assert.equal((await okRes.json()).ok, true);
  assert.equal(exactStream.state.cancelled, false);
  assertNoPermissiveCors(okRes);

  const overStream = makeByteStream(new TextEncoder().encode(over), 1024);
  const overRes = await onRequest({
    request: new Request(URL, {
      method: 'POST',
      headers: { Origin: OFFICIAL_ORIGIN, 'Content-Type': 'application/json', 'Idempotency-Key': KEY },
      body: overStream.stream,
      duplex: 'half',
    }),
    env,
  });
  assert.equal(overRes.status, 413);
  assert.equal((await overRes.json()).error, 'payload_too_large');
  assert.equal(overStream.state.cancelled, true);
  assertNoPermissiveCors(overRes);

  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM orders').get().n, 1);
  sqlite.close();
});

test('13. Falhas em reader.read não aceitam payload parcial e retornam 500 sem detalhes', async () => {
  const { env, sqlite } = setup();
  const validPartialBody = new TextEncoder().encode(JSON.stringify({ items: [{ productId: P1, quantity: 1 }] }));
  const failures = [
    new DOMException('SECRET_ABORT_DETAIL', 'AbortError'),
    new TypeError('SECRET_TYPE_DETAIL'),
  ];
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args);
  try {
    for (const failure of failures) {
      const res = await onRequest({
        request: new Request(URL, {
          method: 'POST',
          headers: { Origin: OFFICIAL_ORIGIN, 'Content-Type': 'application/json', 'Idempotency-Key': KEY },
          body: makeFailingByteStream(validPartialBody, failure),
          duplex: 'half',
        }),
        env,
      });
      const text = await res.text();
      assert.equal(res.status, 500);
      assert.equal(text, JSON.stringify({ ok: false, error: 'internal_error' }));
      assert.ok(!text.includes(failure.message));
      assertNoPermissiveCors(res);
      assert.equal(sqlite.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
    }
  } finally {
    console.error = original;
  }
  assert.deepEqual(logs, [['orders_api_internal_error'], ['orders_api_internal_error']]);
  sqlite.close();
});

test('14. Falha em reader.cancel preserva 413, registra erro estático e cancela uma vez', async () => {
  const { env, sqlite } = setup();
  let cancelCalls = 0;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_BODY_BYTES + 1));
    },
    cancel() {
      cancelCalls += 1;
      return Promise.reject(new Error('SECRET_CANCEL_DETAIL'));
    },
  });
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args);
  try {
    const res = await onRequest({
      request: new Request(URL, {
        method: 'POST',
        headers: { Origin: OFFICIAL_ORIGIN, 'Content-Type': 'application/json', 'Idempotency-Key': KEY },
        body: stream,
        duplex: 'half',
      }),
      env,
    });
    const text = await res.text();
    assert.equal(res.status, 413);
    assert.equal(text, JSON.stringify({ ok: false, error: 'payload_too_large' }));
    assert.ok(!text.includes('SECRET_CANCEL_DETAIL'));
    assert.equal(cancelCalls, 1);
    assertNoPermissiveCors(res);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
  } finally {
    console.error = original;
  }
  assert.deepEqual(logs, [['orders_api_body_cancel_error']]);
  sqlite.close();
});

test('15. Erros internos não vazam SQL, stack, chave, payload nem dados do pedido', async () => {
  const { env, sqlite } = setup();
  sqlite.exec('DROP TABLE order_items');
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args);
  let res;
  let text;
  try {
    ({ res, text } = await call({}, env));
  } finally {
    console.error = original;
  }
  assert.equal(res.status, 503); // no such table -> database_unavailable
  assert.equal(text, JSON.stringify({ ok: false, error: 'database_unavailable' }));
  assert.equal(logs.length, 0);
  assertNoPermissiveCors(res);

  // Force a 500 internal_error from loadActiveProducts (.all()) with a static log message.
  let secretThrown = false;
  const brokenDb = {
    prepare: () => ({
      bind: () => ({
        all: async () => {
          secretThrown = true;
          throw new Error(`SECRET_SQL_DETAIL with key ${KEY} and product ${P1}`);
        },
        first: async () => {
          secretThrown = true;
          throw new Error(`SECRET_SQL_DETAIL with key ${KEY} and product ${P1}`);
        },
      }),
    }),
  };
  console.error = (...args) => logs.push(args);
  try {
    const internal = await call({}, { ...env, SCIA_DB: brokenDb });
    const body = internal.text;
    assert.equal(secretThrown, true);
    assert.equal(internal.res.status, 500);
    assert.equal(body, JSON.stringify({ ok: false, error: 'internal_error' }));
    assert.ok(!body.includes('SECRET_SQL_DETAIL'));
    assert.ok(!body.includes(KEY));
    assert.ok(!body.includes(P1));
    assertNoPermissiveCors(internal.res);
  } finally {
    console.error = original;
  }
  assert.deepEqual(logs, [['orders_api_internal_error']]);
  sqlite.close();
});

test('16. Ausência de CORS permissivo em todas as respostas', async () => {
  const { env, sqlite } = setup();
  const cases = [
    (await call({}, env)).res,
    (await call({ origin: 'https://evil.example' }, env)).res,
    (await call({ origin: undefined }, env)).res,
    (await call({ contentType: 'text/plain' }, env)).res,
    (await call({ body: '{bad' }, env)).res,
    await onRequest({ request: makeRequest({ method: 'GET' }), env }),
    await onRequest({
      request: makeRequest({
        method: 'OPTIONS',
        origin: OFFICIAL_ORIGIN,
        headers: {
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type, idempotency-key',
        },
      }),
      env,
    }),
    await onRequest({
      request: makeRequest({
        method: 'OPTIONS',
        origin: 'https://evil.example',
        headers: { 'Access-Control-Request-Method': 'POST' },
      }),
      env,
    }),
    await onRequest({
      request: new Request(URL, {
        method: 'POST',
        headers: {
          Origin: OFFICIAL_ORIGIN,
          'Content-Type': 'application/json',
          'Idempotency-Key': KEY,
          'Content-Length': String(MAX_BODY_BYTES + 1),
        },
        body: '{}',
      }),
      env,
    }),
  ];
  for (const res of cases) {
    assertNoPermissiveCors(res);
    const acao = res.headers.get('Access-Control-Allow-Origin');
    assert.ok(acao === null || acao === OFFICIAL_ORIGIN);
  }
  sqlite.close();
});
