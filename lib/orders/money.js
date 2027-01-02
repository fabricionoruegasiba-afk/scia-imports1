// Integer-cent monetary calculation. No floating-point currency arithmetic.

export const MAX_TOTAL_CENTS = 10_000_000; // R$ 100.000,00

export function calculateOrderLines(items, productsById) {
  const lines = [];
  let subtotalCents = 0;

  for (const item of items) {
    const product = productsById.get(item.productId);
    if (!product) return { ok: false, error: 'product_unavailable', status: 400 };

    const lineSubtotalCents = product.price_cents * item.quantity;
    if (!Number.isSafeInteger(lineSubtotalCents)) {
      return { ok: false, error: 'total_exceeds_limit', status: 400 };
    }
    subtotalCents += lineSubtotalCents;
    if (!Number.isSafeInteger(subtotalCents) || subtotalCents > MAX_TOTAL_CENTS) {
      return { ok: false, error: 'total_exceeds_limit', status: 400 };
    }

    lines.push({
      product_id: product.product_id,
      product_name_snapshot: product.name,
      unit_price_cents: product.price_cents,
      quantity: item.quantity,
      subtotal_cents: lineSubtotalCents,
    });
  }

  // No discounts, shipping or taxes in this stage: total equals subtotal.
  return { ok: true, lines, subtotalCents, totalCents: subtotalCents };
}
