export async function onRequest({ request, env }) {
  const headers = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };

  if (request.method !== 'GET') {
    return Response.json(
      { ok: false, error: 'method_not_allowed' },
      { status: 405, headers: { ...headers, Allow: 'GET' } },
    );
  }

  if (!env?.SCIA_DB) {
    return Response.json(
      { ok: false, database: 'not_configured' },
      { status: 503, headers },
    );
  }

  try {
    const result = await env.SCIA_DB.prepare('SELECT 1 AS ready').first();
    if (result?.ready !== 1) {
      return Response.json(
        { ok: false, database: 'unavailable' },
        { status: 503, headers },
      );
    }

    return Response.json(
      { ok: true, database: 'available' },
      { status: 200, headers },
    );
  } catch {
    return Response.json(
      { ok: false, database: 'unavailable' },
      { status: 503, headers },
    );
  }
}
