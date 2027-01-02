// POST /api/orders — Cloudflare Pages Function.
// Server-authoritative catalog prices, strict payload validation, idempotency,
// fail-closed Origin policy and restricted CORS preflight.
// No payments, no personal data, no sensitive logs.

import { errorResponse, json } from '../../lib/orders/http.js';
import {
  buildAllowedOriginHeaders,
  preflightHeaders,
  resolveAllowedOrigin,
  validatePreflight,
  validateRequestOrigin,
} from '../../lib/orders/origin.js';
import { ValidationError, readJsonBody, validateHeaders, validatePayload } from '../../lib/orders/validation.js';
import { canonicalBody, sha256Hex, sortItemsByProductId } from '../../lib/orders/canonical.js';
import { loadActiveProducts } from '../../lib/orders/catalog.js';
import { calculateOrderLines } from '../../lib/orders/money.js';
import { createOrReplayOrder } from '../../lib/orders/persistence.js';

function respondError(code, status, extraHeaders = {}) {
  return errorResponse(code, status, { Vary: 'Origin', ...extraHeaders });
}

function respondJson(data, status, extraHeaders = {}) {
  return json(data, status, { Vary: 'Origin', ...extraHeaders });
}

export async function onRequest({ request, env }) {
  const policy = resolveAllowedOrigin(env);
  if (!policy.ok) {
    return respondError(policy.error, policy.status);
  }

  if (request.method === 'OPTIONS') {
    try {
      validatePreflight(request, policy.origin);
      return new Response(null, {
        status: 204,
        headers: {
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...preflightHeaders(policy.origin),
        },
      });
    } catch (error) {
      const code = error instanceof ValidationError ? error.code : 'preflight_not_allowed';
      const status = error instanceof ValidationError ? error.status : 403;
      return respondError(code, status, status === 405 ? { Allow: 'POST' } : {});
    }
  }

  if (request.method !== 'POST') {
    return respondError('method_not_allowed', 405, { Allow: 'POST' });
  }

  let corsHeaders = {};
  try {
    validateRequestOrigin(request, policy.origin);
    corsHeaders = buildAllowedOriginHeaders(policy.origin);

    if (!env?.SCIA_DB) {
      return respondError('database_unavailable', 503, corsHeaders);
    }

    const { idempotencyKey } = validateHeaders(request);
    const body = await readJsonBody(request);
    const items = validatePayload(body);

    const sortedItems = sortItemsByProductId(items);
    const requestHash = await sha256Hex(canonicalBody(sortedItems));

    const catalog = await loadActiveProducts(env.SCIA_DB, sortedItems);
    if (!catalog.ok) {
      return respondError(catalog.error, catalog.status, corsHeaders);
    }

    const totals = calculateOrderLines(sortedItems, catalog.products);
    if (!totals.ok) {
      return respondError(totals.error, totals.status, corsHeaders);
    }

    const outcome = await createOrReplayOrder(env.SCIA_DB, {
      idempotencyKey,
      requestHash,
      lines: totals.lines,
      subtotalCents: totals.subtotalCents,
      totalCents: totals.totalCents,
    });

    if (outcome.conflict) {
      return respondError('idempotency_key_conflict', 409, corsHeaders);
    }
    if (outcome.missing || !outcome.order) {
      return respondError('internal_error', 500, corsHeaders);
    }
    if (!outcome.created) {
      return respondJson({ ok: true, replayed: true, order: outcome.order }, 200, corsHeaders);
    }
    return respondJson({ ok: true, order: outcome.order }, 201, corsHeaders);
  } catch (error) {
    if (error instanceof ValidationError) {
      return respondError(error.code, error.status, corsHeaders);
    }
    const message = String(error?.message ?? '');
    if (/no such table:|no such column:/i.test(message)) {
      return respondError('database_unavailable', 503, corsHeaders);
    }
    // Static message only: never log the idempotency key, payload, SQL or stack.
    console.error('orders_api_internal_error');
    return respondError('internal_error', 500, corsHeaders);
  }
}
