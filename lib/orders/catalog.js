// Server-authoritative catalog lookup: D1 products is the only source of truth.

export async function loadActiveProducts(db, items) {
  const ids = items.map((item) => item.productId);
  const placeholders = ids.map(() => '?').join(', ');
  const result = await db
    .prepare(`SELECT product_id, name, active, price_cents, currency FROM products WHERE product_id IN (${placeholders})`)
    .bind(...ids)
    .all();

  if (!result?.success || !Array.isArray(result.results)) {
    return { ok: false, error: 'database_unavailable', status: 503 };
  }

  const byId = new Map();
  for (const row of result.results) {
    if (
      typeof row.product_id === 'string'
      && typeof row.name === 'string'
      && row.name.trim().length > 0
      && row.active === 1
      && Number.isSafeInteger(row.price_cents)
      && row.price_cents >= 0
      && row.currency === 'BRL'
    ) {
      byId.set(row.product_id, {
        product_id: row.product_id,
        name: row.name,
        price_cents: row.price_cents,
      });
    }
  }

  if (ids.some((id) => !byId.has(id))) {
    return { ok: false, error: 'product_unavailable', status: 400 };
  }
  return { ok: true, products: byId };
}
