// HTTP helpers for Cloudflare Pages Functions (Workers-native APIs only).

const BASE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
});

export function json(data, status = 200, extraHeaders = {}) {
  return Response.json(data, {
    status,
    headers: { ...BASE_HEADERS, ...extraHeaders },
  });
}

export function errorResponse(error, status, extraHeaders = {}) {
  return json({ ok: false, error }, status, extraHeaders);
}
