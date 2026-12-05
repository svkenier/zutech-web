-- migrations/0003_order_revisions.sql — Trazabilidad de revisiones en pedidos (orders).

ALTER TABLE orders ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1);
ALTER TABLE orders ADD COLUMN updated_by TEXT;
ALTER TABLE orders ADD COLUMN edit_reason TEXT;

