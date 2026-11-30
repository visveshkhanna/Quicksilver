-- The sample shop: customers, products, orders and their lines, with
-- foreign keys, a view and indexes, generated the same way every time.
PRAGMA foreign_keys = ON;

CREATE TABLE customers (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    email       TEXT NOT NULL UNIQUE,
    country     TEXT NOT NULL,
    signed_up   TEXT NOT NULL,
    vip         INTEGER NOT NULL DEFAULT 0 CHECK (vip IN (0, 1))
);

CREATE TABLE products (
    id          INTEGER PRIMARY KEY,
    sku         TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    category    TEXT NOT NULL,
    price       NUMERIC NOT NULL CHECK (price > 0),
    in_stock    INTEGER NOT NULL
);

CREATE TABLE orders (
    id          INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES customers (id),
    placed_at   TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'shipped', 'delivered', 'refunded')),
    note        TEXT
);

CREATE TABLE order_items (
    order_id    INTEGER NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    product_id  INTEGER NOT NULL REFERENCES products (id),
    quantity    INTEGER NOT NULL CHECK (quantity > 0),
    unit_price  NUMERIC NOT NULL,
    PRIMARY KEY (order_id, product_id)
);

CREATE INDEX orders_customer_id_idx ON orders (customer_id);
CREATE INDEX orders_placed_at_idx ON orders (placed_at);
CREATE INDEX order_items_product_id_idx ON order_items (product_id);

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600)
INSERT INTO customers (id, name, email, country, signed_up, vip)
SELECT
    i,
    (SELECT value FROM json_each('["Ada","Grace","Alan","Edsger","Barbara","Donald","Margaret","Linus","Ken","Radia","Leslie","Frances","Niklaus","Hedy","Tim","Annie","John","Katherine","Dennis","Sophie"]') WHERE key = (((i) * 7 + 3) * 2654435761 % 1000003) % 20)
        || ' ' ||
    (SELECT value FROM json_each('["Lovelace","Hopper","Turing","Dijkstra","Liskov","Knuth","Hamilton","Torvalds","Thompson","Perlman","Lamport","Allen","Wirth","Lamarr","Berners-Lee","Easley","Backus","Johnson","Ritchie","Wilson","Kay","Cerf","Wing","Goldberg","Floyd","Hoare","Iverson","Codd","Stonebraker","Gray"]') WHERE key = (((i) * 13 + 5) * 2654435761 % 1000003) % 30),
    'customer' || i || '@example.com',
    (SELECT value FROM json_each('["India","United States","Germany","United Kingdom","Japan","Brazil","Canada","France","Australia","Netherlands"]') WHERE key = (((i) * 17 + 11) * 2654435761 % 1000003) % 10),
    date('2023-01-01', '+' || ((((i) * 19 + 2) * 2654435761 % 1000003) % 1000) || ' days'),
    CASE WHEN (((i) * 23 + 9) * 2654435761 % 1000003) % 12 = 0 THEN 1 ELSE 0 END
FROM n;

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60)
INSERT INTO products (id, sku, name, category, price, in_stock)
SELECT
    i,
    printf('QS-%04d', i * 13),
    (SELECT value FROM json_each('["Mechanical keyboard","Wireless mouse","USB-C hub","4K monitor","Laptop stand","Noise-cancelling headphones","Webcam","Desk lamp","Standing desk","Ergonomic chair","Monitor arm","Cable kit"]') WHERE key = i % 12)
        || ' ' || (SELECT value FROM json_each('["Mini","Pro","Max","Air","Lite"]') WHERE key = (i / 12) % 5),
    (SELECT value FROM json_each('["Peripherals","Peripherals","Accessories","Displays","Accessories","Audio","Video","Lighting","Furniture","Furniture","Accessories","Accessories"]') WHERE key = i % 12),
    round(9.99 + ((i * 47) % 400) + ((i % 4) * 0.25), 2),
    (i * 29) % 140
FROM n;

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000)
INSERT INTO orders (id, customer_id, placed_at, status, note)
SELECT
    i,
    1 + (((i) * 29 + 4) * 2654435761 % 1000003) % 600,
    datetime('2024-01-01', '+' || ((((i) * 31 + 6) * 2654435761 % 1000003) % 700) || ' days', '+' || ((((i) * 37 + 8) * 2654435761 % 1000003) % 86400) || ' seconds'),
    (SELECT value FROM json_each('["delivered","delivered","delivered","shipped","paid","pending","refunded"]') WHERE key = (((i) * 41 + 1) * 2654435761 % 1000003) % 7),
    CASE WHEN i % 23 = 0 THEN 'Gift wrap, please' WHEN i % 41 = 0 THEN 'Leave at the door' END
FROM n;

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000),
     k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 3)
INSERT INTO order_items (order_id, product_id, quantity, unit_price)
SELECT n.i, p.id, 1 + (((n.i * 4 + k.j) * 43 + 7) * 2654435761 % 1000003) % 4, p.price
FROM n
JOIN k ON k.j < 1 + (((n.i) * 47 + 3) * 2654435761 % 1000003) % 4
JOIN products p ON p.id = 1 + ((((n.i) * 53 + 1) * 2654435761 % 1000003) + k.j * 17) % 60;

CREATE VIEW customer_revenue AS
SELECT c.id, c.name, c.country, count(DISTINCT o.id) AS orders,
       round(sum(oi.quantity * oi.unit_price), 2) AS revenue
FROM customers c
JOIN orders o ON o.customer_id = c.id AND o.status <> 'refunded'
JOIN order_items oi ON oi.order_id = o.id
GROUP BY c.id, c.name, c.country;
