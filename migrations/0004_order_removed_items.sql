-- migrations/0004_order_removed_items.sql — Historial de ítems retirados (no facturados) en ediciones de pedidos.

ALTER TABLE orders ADD COLUMN removed_items_json TEXT;

