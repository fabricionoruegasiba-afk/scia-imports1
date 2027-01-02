// Deterministic canonicalization and SHA-256 request hashing (Workers-native crypto).

export function sortItemsByProductId(items) {
  return [...items].sort((a, b) => {
    if (a.productId < b.productId) return -1;
    if (a.productId > b.productId) return 1;
    return 0;
  });
}

export function canonicalBody(items) {
  return JSON.stringify({ items: sortItemsByProductId(items) });
}

export async function sha256Hex(text) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
