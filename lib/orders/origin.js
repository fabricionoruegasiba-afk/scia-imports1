// Strict, fail-closed Origin policy for POST /api/orders.
// Origin is a browser-request check, NOT authentication.

import { ValidationError } from './validation.js';

export const OFFICIAL_ORIGIN = 'https://scia-imports.pages.dev';

// Canonical origin only: https scheme, lowercase DNS host, optional explicit port.
// No wildcards, userinfo, path, query, fragment, whitespace or leading/trailing dots.
const CANONICAL_ORIGIN = /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?$/;

const ALLOWED_PREFLIGHT_HEADERS = new Set(['content-type', 'idempotency-key']);

export function isCanonicalOrigin(value) {
  if (typeof value !== 'string' || !CANONICAL_ORIGIN.test(value)) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.origin !== value || url.protocol !== 'https:' || !url.hostname) return false;
  if (url.port !== '' && (Number(url.port) < 1 || Number(url.port) > 65535)) return false;
  return true;
}

export function resolveAllowedOrigin(env) {
  // ALLOWED_ORIGINS is a non-secret server environment variable holding ONE
  // exact canonical origin (never a list, wildcard or reflected value).
  const configured = env?.ALLOWED_ORIGINS;
  if (typeof configured !== 'string' || configured.length === 0) {
    return { ok: false, error: 'origin_policy_unconfigured', status: 503 };
  }
  if (!isCanonicalOrigin(configured)) {
    return { ok: false, error: 'origin_policy_invalid', status: 503 };
  }
  return { ok: true, origin: configured };
}

export function validateRequestOrigin(request, allowedOrigin) {
  const origin = request.headers.get('Origin');
  if (origin === null) {
    throw new ValidationError('origin_required', 403);
  }
  // Exact string comparison of scheme + hostname + port. No normalization,
  // substring matching, wildcards or reflection of the incoming header.
  if (origin !== allowedOrigin) {
    throw new ValidationError('origin_not_allowed', 403);
  }
}

export function buildAllowedOriginHeaders(allowedOrigin) {
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    Vary: 'Origin',
  };
}

export function validatePreflight(request, allowedOrigin) {
  validateRequestOrigin(request, allowedOrigin);

  const method = request.headers.get('Access-Control-Request-Method');
  if (method === null || method.trim().toUpperCase() !== 'POST') {
    throw new ValidationError('method_not_allowed', 405);
  }

  const requestedHeaders = request.headers.get('Access-Control-Request-Headers');
  if (requestedHeaders !== null) {
    const names = requestedHeaders.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
    if (names.some((name) => !ALLOWED_PREFLIGHT_HEADERS.has(name))) {
      throw new ValidationError('preflight_not_allowed', 403);
    }
  }

  if (request.headers.has('Access-Control-Request-Credentials')
      || request.headers.has('Cookie')
      || request.headers.has('Authorization')) {
    throw new ValidationError('preflight_not_allowed', 403);
  }
}

export function preflightHeaders(allowedOrigin) {
  return {
    ...buildAllowedOriginHeaders(allowedOrigin),
    'Access-Control-Allow-Methods': 'POST',
    'Access-Control-Allow-Headers': 'content-type, idempotency-key',
    'Access-Control-Max-Age': '600',
  };
}
