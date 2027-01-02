-- P5.3.2: catalog columns and order idempotency fields.
-- Target: SQLite / Cloudflare D1, applied after 0001_initial_schema.sql.
--
-- Compatibility notes (validated against SQLite via node:sqlite):
--   * 0001 already defines products.active NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
--     products.price_cents, products.currency and products.updated_at; those columns
--     are preserved unchanged and are NOT re-added here.
--   * SQLite ALTER TABLE ADD COLUMN forbids UNIQUE/PRIMARY KEY constraints and
--     requires a non-NULL constant DEFAULT for NOT NULL columns. Uniqueness of
--     orders.idempotency_key is therefore enforced by CREATE UNIQUE INDEX below.
--   * CHECK constraints added by ADD COLUMN are evaluated against existing rows.
--     This migration assumes 0001 was applied to an EMPTY database (true for all
--     local and fresh environments; no remote D1 database exists yet). Applying it
--     to a populated 0001 database fails with "CHECK constraint failed".
--   * The empty-string defaults are intentionally invalid sentinels required by
--     SQLite's ADD COLUMN rule. Every INSERT must supply valid name, category,
--     idempotency_key and request_hash; otherwise the CHECK rejects the row.
--   * Existing primary keys, foreign keys, CHECKs and indexes from 0001 are untouched.

ALTER TABLE products ADD COLUMN name TEXT NOT NULL DEFAULT ''
    CHECK (length(trim(name)) BETWEEN 1 AND 120);
ALTER TABLE products ADD COLUMN category TEXT NOT NULL DEFAULT ''
    CHECK (length(trim(category)) BETWEEN 1 AND 40);
ALTER TABLE products ADD COLUMN image_path TEXT;
ALTER TABLE products ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0
    CHECK (sort_order >= 0);

ALTER TABLE orders ADD COLUMN idempotency_key TEXT NOT NULL DEFAULT ''
    CHECK (
        length(idempotency_key) = 36
        AND idempotency_key = lower(idempotency_key)
        AND substr(idempotency_key, 9, 1) = '-'
        AND substr(idempotency_key, 14, 1) = '-'
        AND substr(idempotency_key, 15, 1) = '4'
        AND substr(idempotency_key, 19, 1) = '-'
        AND substr(idempotency_key, 20, 1) IN ('8', '9', 'a', 'b')
        AND substr(idempotency_key, 24, 1) = '-'
        AND idempotency_key NOT GLOB '*[^0-9a-f-]*'
    );
ALTER TABLE orders ADD COLUMN request_hash TEXT NOT NULL DEFAULT ''
    CHECK (
        length(request_hash) = 64
        AND request_hash = lower(request_hash)
        AND request_hash NOT GLOB '*[^0-9a-f]*'
    );
ALTER TABLE orders ADD COLUMN expires_at TEXT;

CREATE UNIQUE INDEX idx_orders_idempotency_key ON orders(idempotency_key);
