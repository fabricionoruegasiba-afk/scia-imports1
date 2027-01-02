CREATE TABLE products (
    product_id TEXT PRIMARY KEY NOT NULL
        CHECK (
            length(product_id) = 36
            AND product_id = lower(product_id)
            AND substr(product_id, 9, 1) = '-'
            AND substr(product_id, 14, 1) = '-'
            AND substr(product_id, 15, 1) = '4'
            AND substr(product_id, 19, 1) = '-'
            AND substr(product_id, 20, 1) IN ('8', '9', 'a', 'b')
            AND substr(product_id, 24, 1) = '-'
            AND product_id NOT GLOB '*[^0-9a-f-]*'
        ),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
    currency TEXT NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
    updated_at TEXT NOT NULL
);

CREATE TABLE orders (
    order_id TEXT PRIMARY KEY NOT NULL
        CHECK (
            length(order_id) = 36
            AND order_id = lower(order_id)
            AND substr(order_id, 9, 1) = '-'
            AND substr(order_id, 14, 1) = '-'
            AND substr(order_id, 15, 1) = '4'
            AND substr(order_id, 19, 1) = '-'
            AND substr(order_id, 20, 1) IN ('8', '9', 'a', 'b')
            AND substr(order_id, 24, 1) = '-'
            AND order_id NOT GLOB '*[^0-9a-f-]*'
        ),
    status TEXT NOT NULL CHECK (
        status IN ('created', 'pending_payment', 'approved', 'rejected', 'cancelled', 'expired', 'refunded')
    ),
    currency TEXT NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
    subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
    total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE order_items (
    order_item_id TEXT PRIMARY KEY NOT NULL
        CHECK (
            length(order_item_id) = 36
            AND order_item_id = lower(order_item_id)
            AND substr(order_item_id, 9, 1) = '-'
            AND substr(order_item_id, 14, 1) = '-'
            AND substr(order_item_id, 15, 1) = '4'
            AND substr(order_item_id, 19, 1) = '-'
            AND substr(order_item_id, 20, 1) IN ('8', '9', 'a', 'b')
            AND substr(order_item_id, 24, 1) = '-'
            AND order_item_id NOT GLOB '*[^0-9a-f-]*'
        ),
    order_id TEXT NOT NULL REFERENCES orders(order_id) ON DELETE RESTRICT,
    product_id TEXT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
    product_name_snapshot TEXT NOT NULL CHECK (length(trim(product_name_snapshot)) > 0),
    unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
    subtotal_cents INTEGER NOT NULL CHECK (
        subtotal_cents >= 0 AND subtotal_cents = unit_price_cents * quantity
    ),
    UNIQUE (order_id, product_id)
);

CREATE INDEX idx_products_active ON products(active);
CREATE INDEX idx_orders_status_created ON orders(status, created_at);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_order_items_product ON order_items(product_id);
