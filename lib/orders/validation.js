// Strict HTTP and payload validation for POST /api/orders.
// No monetary values are accepted from the client.

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const MAX_BODY_BYTES = 8192; // 8 KB
export const MIN_ITEMS = 1;
export const MAX_ITEMS = 20;
export const MIN_QUANTITY = 1;
export const MAX_QUANTITY = 99;

export class ValidationError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.name = 'ValidationError';
    this.code = code;
    this.status = status;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(obj, expected) {
  const keys = Object.keys(obj).sort();
  return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

export function validateHeaders(request) {
  const contentType = request.headers.get('Content-Type');
  const mediaType = contentType ? contentType.split(';')[0].trim().toLowerCase() : '';
  if (mediaType !== 'application/json') {
    throw new ValidationError('unsupported_media_type', 415);
  }

  const contentLength = request.headers.get('Content-Length');
  if (contentLength !== null) {
    const declared = contentLength.trim();
    if (!/^\d+$/.test(declared)) {
      throw new ValidationError('invalid_content_length', 400);
    }
    if (Number(declared) > MAX_BODY_BYTES) {
      throw new ValidationError('payload_too_large', 413);
    }
  }

  const key = request.headers.get('Idempotency-Key');
  if (typeof key !== 'string' || !UUID_V4.test(key)) {
    throw new ValidationError('invalid_idempotency_key', 400);
  }

  return { idempotencyKey: key };
}

export async function readJsonBody(request) {
  if (!request.body) {
    throw new ValidationError('invalid_json', 400);
  }

  // Enforce the 8 KB limit while streaming, not only via Content-Length.
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        try {
          await reader.cancel();
        } catch {
          console.error('orders_api_body_cancel_error');
        }
        throw new ValidationError('payload_too_large', 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ValidationError('invalid_json', 400);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ValidationError('invalid_json', 400);
  }
}

export function validatePayload(body) {
  if (!isPlainObject(body) || !exactKeys(body, ['items'])) {
    throw new ValidationError('invalid_payload', 400);
  }
  if (!Array.isArray(body.items) || body.items.length < MIN_ITEMS || body.items.length > MAX_ITEMS) {
    throw new ValidationError('invalid_items', 400);
  }

  const seen = new Set();
  const items = [];
  for (const raw of body.items) {
    if (!isPlainObject(raw) || !exactKeys(raw, ['productId', 'quantity'])) {
      throw new ValidationError('invalid_payload', 400);
    }
    if (typeof raw.productId !== 'string' || !UUID_V4.test(raw.productId)) {
      throw new ValidationError('invalid_product_id', 400);
    }
    if (seen.has(raw.productId)) {
      throw new ValidationError('duplicate_product', 400);
    }
    if (!Number.isInteger(raw.quantity) || raw.quantity < MIN_QUANTITY || raw.quantity > MAX_QUANTITY) {
      throw new ValidationError('invalid_quantity', 400);
    }
    seen.add(raw.productId);
    items.push({ productId: raw.productId, quantity: raw.quantity });
  }
  return items;
}
