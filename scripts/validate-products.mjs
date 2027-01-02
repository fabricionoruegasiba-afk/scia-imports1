#!/usr/bin/env node
// Read-only validation of catalog/products.json against assets/data/products-data.js.
// No database access, no inserts, no file modifications.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ALLOWED_FIELDS = [
  'product_id', 'name', 'category', 'price_cents',
  'currency', 'active', 'image_path', 'sort_order',
];
const EXPECTED_COUNT = 8;
const EXPECTED_PRICES_CENTS = [35000, 140000, 139990, 130000, 75000, 45000, 39990, 45000];

function readText(path) {
  return readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
}

export function parseFrontendData(text) {
  const match = /^\s*window\.__SCIA_DATA__\s*=\s*(\{.*\})\s*;?\s*$/s.exec(text);
  if (!match) throw new Error('products-data.js is not the expected window.__SCIA_DATA__ JSON assignment');
  const data = JSON.parse(match[1]);
  if (!data || !Array.isArray(data.p)) throw new Error('products-data.js has no products array "p"');
  return data;
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function validateProducts(catalog, frontendData) {
  check(Array.isArray(catalog), 'catalog must be a JSON array');
  check(catalog.length === EXPECTED_COUNT, `expected ${EXPECTED_COUNT} products, got ${catalog.length}`);
  check(Array.isArray(frontendData?.p), 'frontend data has no products array');
  check(frontendData.p.length === EXPECTED_COUNT, `frontend expected ${EXPECTED_COUNT} products, got ${frontendData.p.length}`);

  const seen = new Set();
  const frontendIds = new Set();

  for (let i = 0; i < EXPECTED_COUNT; i++) {
    const item = catalog[i];
    const label = `catalog[${i}]`;
    check(item && typeof item === 'object' && !Array.isArray(item), `${label} must be an object`);

    const keys = Object.keys(item).sort();
    check(
      keys.length === ALLOWED_FIELDS.length && keys.every((k) => ALLOWED_FIELDS.includes(k)),
      `${label} has invalid or missing fields: ${keys.join(', ')}`,
    );

    check(typeof item.product_id === 'string' && UUID_V4.test(item.product_id), `${label}.product_id must be a lowercase UUID v4`);
    check(!seen.has(item.product_id), `${label}.product_id is duplicated: ${item.product_id}`);
    seen.add(item.product_id);

    check(typeof item.name === 'string' && item.name.trim().length >= 1 && item.name.trim().length <= 120, `${label}.name must be non-empty (1..120 chars)`);
    check(typeof item.category === 'string' && item.category.trim().length >= 1 && item.category.trim().length <= 40, `${label}.category must be non-empty (1..40 chars)`);
    check(Number.isSafeInteger(item.price_cents) && item.price_cents >= 0, `${label}.price_cents must be a non-negative integer`);
    check(item.currency === 'BRL', `${label}.currency must be BRL`);
    check(item.active === 0 || item.active === 1, `${label}.active must be 0 or 1`);
    check(typeof item.image_path === 'string' && item.image_path.startsWith('./assets/img/'), `${label}.image_path must be a local asset path`);
    check(Number.isInteger(item.sort_order) && item.sort_order >= 0, `${label}.sort_order must be a non-negative integer`);

    const raw = frontendData.p[i];
    check(Array.isArray(raw) && raw.length >= 7, `frontend p[${i}] is invalid`);
    const id = raw[6];
    check(typeof id === 'string' && UUID_V4.test(id), `frontend p[${i}][6] must be a lowercase UUID v4`);
    check(!frontendIds.has(id), `frontend p[${i}][6] is duplicated: ${id}`);
    frontendIds.add(id);

    const reais = Number(raw[2]);
    check(Number.isFinite(reais) && reais >= 0, `frontend p[${i}][2] has an invalid price`);
    const expectedCents = Math.round(reais * 100);
    check(Math.abs(reais * 100 - expectedCents) < 1e-6, `frontend p[${i}][2] has more than 2 decimal places`);

    check(item.product_id === id, `${label}.product_id does not match frontend p[${i}][6]`);
    check(item.name === raw[0], `${label}.name does not match frontend p[${i}][0]`);
    check(item.category === raw[1], `${label}.category does not match frontend p[${i}][1]`);
    check(item.price_cents === expectedCents, `${label}.price_cents (${item.price_cents}) does not match frontend price (${expectedCents})`);
    check(item.image_path === raw[4], `${label}.image_path does not match frontend p[${i}][4]`);
    check(item.sort_order === i + 1, `${label}.sort_order must be ${i + 1}`);
    check(item.active === 1, `${label}.active must be 1 in the initial catalog (p[3] is "Novo", not availability)`);
    check(item.price_cents === EXPECTED_PRICES_CENTS[i], `${label}.price_cents does not match expected ${EXPECTED_PRICES_CENTS[i]}`);
  }

  return {
    ok: true,
    count: EXPECTED_COUNT,
    pricesCents: catalog.map((item) => item.price_cents),
    products: catalog.map((item) => ({ product_id: item.product_id, name: item.name, price_cents: item.price_cents })),
  };
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const catalogPath = resolve(root, 'catalog/products.json');
  const dataPath = resolve(root, 'assets/data/products-data.js');
  const catalog = JSON.parse(readText(catalogPath));
  const frontendData = parseFrontendData(readText(dataPath));
  const result = validateProducts(catalog, frontendData);
  console.log(`OK: ${result.count} products validated; prices_cents=${result.pricesCents.join(',')}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`VALIDATION FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
