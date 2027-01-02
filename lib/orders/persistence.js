// Atomic order persistence and idempotency reconciliation via D1.

const ORDER_SELECT = `
  SELECT order_id, status, currency, subtotal_cents, total_cents, created_at, updated_at, request_hash
  FROM orders WHERE order_id = ?
`;
const ITEM_SELECT = `
  SELECT product_id, product_name_snapshot, unit_price_cents, quantity, subtotal_cents
  FROM order_items WHERE order_id = ? ORDER BY product_id
`;

function isIdempotencyRace(error) {
  const message = String(error?.message ?? '');
  return /UNIQUE constraint failed:\s*orders\.idempotency_key/i.test(message)
    || error?.code === 'SQLITE_CONSTRAINT_UNIQUE';
}

async function findByIdempotencyKey(db, idempotencyKey) {
  // first() returns the row object directly or null (no D1Result wrapper).
  return db
    .prepare('SELECT order_id, request_hash FROM orders WHERE idempotency_key = ?')
    .bind(idempotencyKey)
    .first();
}

async function loadOrderResponse(db, orderId) {
  const order = await db.prepare(ORDER_SELECT).bind(orderId).first();
  if (!order) return null;

  // run() returns a D1Result: { success, meta, results }.
  const itemsResult = await db.prepare(ITEM_SELECT).bind(orderId).run();
  if (!itemsResult?.success || !Array.isArray(itemsResult.results)) return null;

  return {
    orderId: order.order_id,
    status: order.status,
    currency: order.currency,
    subtotalCents: order.subtotal_cents,
    totalCents: order.total_cents,
    createdAt: order.created_at,
    items: itemsResult.results.map((row) => ({
      productId: row.product_id,
      name: row.product_name_snapshot,
      unitPriceCents: row.unit_price_cents,
      quantity: row.quantity,
      subtotalCents: row.subtotal_cents,
    })),
  };
}

async function reconcileWithExisting(db, existing, requestHash) {
  if (existing.request_hash !== requestHash) {
    return { created: false, conflict: true, order: null };
  }
  const order = await loadOrderResponse(db, existing.order_id);
  if (!order) return { created: false, missing: true, order: null };
  return { created: false, conflict: false, order };
}

export async function createOrReplayOrder(db, { idempotencyKey, requestHash, lines, subtotalCents, totalCents }) {
  const existing = await findByIdempotencyKey(db, idempotencyKey);
  if (existing) return reconcileWithExisting(db, existing, requestHash);

  const orderId = globalThis.crypto.randomUUID();
  const now = new Date().toISOString();
  const statements = [
    db.prepare(`
      INSERT INTO orders (
        order_id, status, currency, subtotal_cents, total_cents,
        created_at, updated_at, idempotency_key, request_hash, expires_at
      ) VALUES (?, 'created', 'BRL', ?, ?, ?, ?, ?, ?, NULL)
    `).bind(orderId, subtotalCents, totalCents, now, now, idempotencyKey, requestHash),
  ];

  for (const line of lines) {
    statements.push(
      db.prepare(`
        INSERT INTO order_items (
          order_item_id, order_id, product_id, product_name_snapshot,
          unit_price_cents, quantity, subtotal_cents
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).bind(
        globalThis.crypto.randomUUID(),
        orderId,
        line.product_id,
        line.product_name_snapshot,
        line.unit_price_cents,
        line.quantity,
        line.subtotal_cents,
      ),
    );
  }

  try {
    // batch() returns an array of D1Result objects in statement order and runs
    // all statements in a single SQLite transaction (all-or-nothing).
    const results = await db.batch(statements);
    if (!Array.isArray(results) || results.length !== statements.length || results.some((r) => !r?.success)) {
      throw new Error('batch_failed');
    }
  } catch (error) {
    // Concurrent request won the UNIQUE index: re-read the winner's order.
    if (isIdempotencyRace(error)) {
      const winner = await findByIdempotencyKey(db, idempotencyKey);
      if (winner) return reconcileWithExisting(db, winner, requestHash);
    }
    throw error;
  }

  const order = await loadOrderResponse(db, orderId);
  if (!order) throw new Error('order_not_found_after_insert');
  return { created: true, conflict: false, order };
}
