// POST /api/orders — Cloudflare Pages Function.
// Server-authoritative catalog prices, strict payload validation, idempotency.
// No payments, no personal data, no CORS permissive headers, no sensitive logs.

import { errorResponse, json } from '../../lib/orders/http.js';
import { ValidationError, readJsonBody, validateHeaders, validatePayload } from '../../lib/orders/validation.js';
import { canonicalBody, sha256Hex, sortItemsByProductId } from '../../lib/orders/canonical.js';
import { loadActiveProducts } from '../../lib/orders/catalog.js';
import { calculateOrderLines } from '../../lib/orders/money.js';
import { createOrReplayOrder } from '../../lib/orders/persistence.js';

export async function onRequest({ request, env }) {
  if (request.method !== 'POST') {
    return errorResponse('method_not_allowed', 405, { Allow: 'POST' });
  }

  if (!env?.SCIA_DB) {
    return errorResponse('database_unavailable', 503);
  }

  try {
    const { idempotencyKey } = validateHeaders(request, env);
    const body = await readJsonBody(request);
    const items = validatePayload(body);

    const sortedItems = sortItemsByProductId(items);
    const requestHash = await sha256Hex(canonicalBody(sortedItems));

    const catalog = await loadActiveProducts(env.SCIA_DB, sortedItems);
    if (!catalog.ok) {
      return errorResponse(catalog.error, catalog.status);
    }

    const totals = calculateOrderLines(sortedItems, catalog.products);
    if (!totals.ok) {
      return errorResponse(totals.error, totals.status);
    }

    const outcome = await createOrReplayOrder(env.SCIA_DB, {
      idempotencyKey,
      requestHash,
      lines: totals.lines,
      subtotalCents: totals.subtotalCents,
      totalCents: totals.totalCents,
    });

    if (outcome.conflict) {
      return errorResponse('idempotency_key_conflict', 409);
    }
    if (outcome.missing || !outcome.order) {
      return errorResponse('internal_error', 500);
    }
    if (!outcome.created) {
      return json({ ok: true, replayed: true, order: outcome.order }, 200);
    }
    return json({ ok: true, order: outcome.order }, 201);
  } catch (error) {
    if (error instanceof ValidationError) {
      return errorResponse(error.code, error.status);
    }
    const message = String(error?.message ?? '');
    if (/no such table:|no such column:/i.test(message)) {
      return errorResponse('database_unavailable', 503);
    }
    // Static message only: never log the idempotency key, payload, SQL or stack.
    console.error('orders_api_internal_error');
    return errorResponse('internal_error', 500);
  }
}
