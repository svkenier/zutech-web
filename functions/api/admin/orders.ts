import { z } from 'zod';
import { getAuthPayload } from '../../../src/core/auth/auth.js';
import type { Env } from '../../../src/core/auth/auth.js';
import { round2 } from '../../../src/core/utils/math.js';
import { ROLE_HIERARCHY, type UserRole } from '../../../src/core/types/user.js';

const PAYMENT_METHODS = ['pago_movil', 'zelle', 'efectivo', 'transferencia', 'binance'] as const;
type PaymentMethod = typeof PAYMENT_METHODS[number];

const EditOrderItemSchema = z.object({
  id: z.string().trim().min(1, 'ID de producto requerido'),
  quantity: z.coerce.number().int('La cantidad debe ser un entero').min(1, 'Cantidad mínima es 1').max(999),
  title: z.string().optional(),
  price: z.coerce.number().nonnegative().optional(),
});

const EditOrderPayloadSchema = z.object({
  items: z.array(EditOrderItemSchema).min(1, 'El pedido debe contener al menos un producto').max(50),
  out_of_stock_ids: z.array(z.string().trim().min(1)).max(50).optional(),
  edit_reason: z.string().trim().max(300).nullable().optional(),
  totalUSD: z.number().nonnegative().optional(),
});

interface DbOrderRow {
  id: string;
  customer_name: string;
  customer_phone: string;
  delivery_type: string;
  total: number;
  status: string;
  payment_method: string | null;
  closure_id: string | null;
  revision?: number;
  updated_by?: string | null;
  edit_reason?: string | null;
  removed_items_json?: string | null;
  created_at: string;
  updated_at: string;
}

interface DbOrderItemRow {
  order_id: string;
  id: string;
  title: string;
  price: number;
  quantity: number;
}

function parseRemovedItems(raw?: string | null): Array<Omit<DbOrderItemRow, 'order_id'>> {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is { id: string; title: string; price: number; quantity: number } =>
          Boolean(
            item &&
            typeof item.id === 'string' &&
            typeof item.title === 'string' &&
            typeof item.price === 'number' &&
            Number.isFinite(item.price) &&
            typeof item.quantity === 'number' &&
            item.quantity > 0
          )
      )
      .map((item) => ({
        id: item.id,
        title: item.title,
        price: round2(item.price),
        quantity: Math.floor(item.quantity),
      }));
  } catch {
    return [];
  }
}

function formatHydratedOrder(row: DbOrderRow, items: Array<Omit<DbOrderItemRow, 'order_id'>>) {
  return {
    id: row.id,
    client: { name: row.customer_name, phone: row.customer_phone },
    delivery: { method: row.delivery_type },
    delivery_type: row.delivery_type,
    items,
    removed_items: parseRemovedItems(row.removed_items_json),
    totalUSD: row.total,
    payment_method: row.payment_method ?? null,
    closure_id: row.closure_id ?? null,
    status: row.status,
    revision: row.revision ?? 1,
    updated_by: row.updated_by ?? null,
    edit_reason: row.edit_reason ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function fetchHydratedOrder(db: D1Database, orderId: string) {
  const row = await db
    .prepare(
      `SELECT id, customer_name, customer_phone, delivery_type, total, status, payment_method, closure_id,
              revision, updated_by, edit_reason, removed_items_json, created_at, updated_at
       FROM orders
       WHERE id = ?
       LIMIT 1`
    )
    .bind(orderId)
    .first<DbOrderRow>();

  if (!row) return null;

  const { results: itemsRows } = await db
    .prepare(
      `SELECT product_id AS id, product_title AS title, unit_price AS price, quantity
       FROM order_items
       WHERE order_id = ?
       ORDER BY id ASC`
    )
    .bind(orderId)
    .all<Omit<DbOrderItemRow, 'order_id'>>();

  return formatHydratedOrder(row, itemsRows ?? []);
}

function isValidPaymentMethod(v: unknown): v is PaymentMethod {
  return PAYMENT_METHODS.includes(v as PaymentMethod);
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;

  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });

  const auth = await getAuthPayload(request, env);
  if (!auth) {
    return new Response(JSON.stringify({ error: 'No autorizado' }), {
      status: 401, headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    if (request.method === 'GET') {
      const { results: ordersRows } = await env.DB.prepare(`
        SELECT id, customer_name, customer_phone, delivery_type, total, status, payment_method, closure_id,
               revision, updated_by, edit_reason, removed_items_json, created_at, updated_at
        FROM orders 
        WHERE closure_id IS NULL 
        ORDER BY created_at DESC
      `).all<DbOrderRow>();

      const { results: itemsRows } = await env.DB.prepare(`
        SELECT oi.order_id, oi.product_id AS id, oi.product_title AS title, oi.unit_price AS price, oi.quantity
        FROM order_items oi
        JOIN orders o ON oi.order_id = o.id
        WHERE o.closure_id IS NULL
        ORDER BY oi.id ASC
      `).all<DbOrderItemRow>();

      const itemsByOrder = new Map<string, Array<Omit<DbOrderItemRow, 'order_id'>>>();
      for (const item of itemsRows) {
        if (!itemsByOrder.has(item.order_id)) itemsByOrder.set(item.order_id, []);
        itemsByOrder.get(item.order_id)!.push({
          id: item.id,
          title: item.title,
          price: item.price,
          quantity: item.quantity,
        });
      }

      const records = ordersRows.map((row) =>
        formatHydratedOrder(row, itemsByOrder.get(row.id) || [])
      );

      return new Response(
        JSON.stringify({ records }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (request.method === 'PUT' || request.method === 'DELETE') {
      if (ROLE_HIERARCHY[auth.role as UserRole] < ROLE_HIERARCHY['encargado']) {
        return new Response(JSON.stringify({ error: 'Prohibido: Rol insuficiente para gestionar órdenes' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    if (request.method === 'PUT') {
      const body = await request.json() as Record<string, unknown>;
      const now = new Date().toISOString();

      const url = new URL(request.url);
      const urlSegment = url.pathname.split('/').pop();
      const orderId = (body.id as string) || (urlSegment !== 'orders' ? urlSegment : null);

      if (!orderId) {
        return new Response(JSON.stringify({ error: 'ID de orden requerido' }), { status: 400 });
      }

      const action = body.action as string;

      if (action === 'aprobar') {
        if (!isValidPaymentMethod(body.payment_method)) {
          return new Response(
            JSON.stringify({ error: `payment_method inválido. Valores aceptados: ${PAYMENT_METHODS.join(', ')}` }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          );
        }

        const existingOrder = await env.DB
          .prepare(`SELECT status, delivery_type FROM orders WHERE id = ?`)
          .bind(orderId)
          .first<{ status: string; delivery_type: string }>();

        if (!existingOrder || existingOrder.status !== 'pending') {
          return new Response(
            JSON.stringify({ error: 'La orden no existe o ya estaba aprobada' }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (existingOrder.delivery_type === 'delivery' && body.payment_method === 'efectivo') {
          return new Response(
            JSON.stringify({ error: 'El pago en efectivo solo está disponible para retiro en tienda (Pick up)' }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          );
        }

        const result = await env.DB.prepare(`
          UPDATE orders
          SET status = 'approved', payment_method = ?, updated_at = ?
          WHERE id = ? AND status = 'pending'
        `).bind(body.payment_method, now, orderId).run();
        
        if (result.meta.changes === 0) {
          return new Response(JSON.stringify({ error: 'La orden no existe o ya estaba aprobada' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
        }

        return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      if (action === 'revertir') {
        const existing = await env.DB.prepare(`SELECT closure_id FROM orders WHERE id = ?`).bind(orderId).first() as { closure_id: string | null } | null;
        if (!existing) {
          return new Response(JSON.stringify({ error: 'Orden no encontrada' }), { status: 404 });
        }
        if (existing.closure_id) {
          return new Response(
            JSON.stringify({ error: 'No se puede revertir una orden que ya forma parte de un cierre de caja.' }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          );
        }
        await env.DB.prepare(`
          UPDATE orders SET status = 'pending', updated_at = ?
          WHERE id = ? AND closure_id IS NULL
        `).bind(now, orderId).run();
        return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      if (action === 'descartar') {
        const result = await env.DB.prepare(`
          DELETE FROM orders WHERE id = ? AND status = 'pending' AND closure_id IS NULL
        `).bind(orderId).run();
        
        if (result.meta.changes === 0) {
          return new Response(JSON.stringify({ error: 'No se pudo descartar (orden no existe, no es pendiente o ya está en un cierre)' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      if (action === 'edit') {
        const rawUpdates = (body.updates && typeof body.updates === 'object' ? body.updates : {}) as Record<string, unknown>;
        const parsed = EditOrderPayloadSchema.safeParse({
          ...rawUpdates,
          out_of_stock_ids: rawUpdates.out_of_stock_ids ?? body.out_of_stock_ids,
          edit_reason: rawUpdates.edit_reason ?? body.edit_reason,
        });

        if (!parsed.success) {
          return new Response(
            JSON.stringify({ error: 'Datos inválidos para editar pedido', details: parsed.error.issues }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          );
        }

        const existing = await env.DB
          .prepare(`SELECT id, status, closure_id, revision, removed_items_json FROM orders WHERE id = ?`)
          .bind(orderId)
          .first<{
            id: string;
            status: string;
            closure_id: string | null;
            revision: number;
            removed_items_json: string | null;
          }>();

        if (!existing) {
          return new Response(JSON.stringify({ error: 'Orden no encontrada' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          });
        }

        if (existing.status !== 'pending' || existing.closure_id !== null) {
          return new Response(JSON.stringify({ error: 'Solo se pueden editar órdenes pendientes sin cierre' }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          });
        }

        // Fusionar líneas duplicadas por product_id
        const mergedQuantities = new Map<string, number>();
        for (const item of parsed.data.items) {
          mergedQuantities.set(item.id, (mergedQuantities.get(item.id) ?? 0) + item.quantity);
        }

        const outOfStockIds = Array.from(new Set(parsed.data.out_of_stock_ids ?? []));
        for (const oosId of outOfStockIds) {
          if (mergedQuantities.has(oosId)) {
            return new Response(
              JSON.stringify({ error: `No puedes mantener en el pedido un producto marcado como agotado (ID: ${oosId}).` }),
              { status: 400, headers: { 'Content-Type': 'application/json' } },
            );
          }
        }

        const uniqueProductIds = Array.from(mergedQuantities.keys());
        const placeholders = uniqueProductIds.map(() => '?').join(', ');

        const { results: productRows } = await env.DB
          .prepare(`SELECT id, title, price, in_stock, is_active FROM products WHERE id IN (${placeholders})`)
          .bind(...uniqueProductIds)
          .all<{ id: string; title: string; price: number; in_stock: number; is_active: number }>();

        const dbProducts = new Map(productRows.map((p) => [p.id, p]));

        const { results: currentOrderItems } = await env.DB
          .prepare(`SELECT product_id, product_title, quantity, unit_price FROM order_items WHERE order_id = ?`)
          .bind(orderId)
          .all<{ product_id: string; product_title: string; quantity: number; unit_price: number }>();
        const existingProductSet = new Set(currentOrderItems.map((row) => row.product_id));

        // Conservar en removed_items_json los ítems retirados previamente (que sigan fuera) + los retirados ahora
        const nextRemovedMap = new Map<string, Omit<DbOrderItemRow, 'order_id'>>();
        for (const prevRemoved of parseRemovedItems(existing.removed_items_json)) {
          if (!mergedQuantities.has(prevRemoved.id)) {
            nextRemovedMap.set(prevRemoved.id, prevRemoved);
          }
        }
        for (const prevActive of currentOrderItems) {
          if (!mergedQuantities.has(prevActive.product_id)) {
            nextRemovedMap.set(prevActive.product_id, {
              id: prevActive.product_id,
              title: prevActive.product_title,
              price: round2(prevActive.unit_price),
              quantity: prevActive.quantity,
            });
          }
        }
        const nextRemovedItems = Array.from(nextRemovedMap.values());
        const nextRemovedJson = nextRemovedItems.length > 0 ? JSON.stringify(nextRemovedItems) : null;

        let newTotal = 0;
        const insertLinesStmts: D1PreparedStatement[] = [];

        for (const [productId, qty] of mergedQuantities.entries()) {
          const dbProd = dbProducts.get(productId);
          if (!dbProd) {
            return new Response(
              JSON.stringify({ error: `Producto no encontrado en el catálogo (ID: ${productId})` }),
              { status: 400, headers: { 'Content-Type': 'application/json' } },
            );
          }

          const wasInOrder = existingProductSet.has(productId);
          if (!wasInOrder && (dbProd.is_active !== 1 || dbProd.in_stock !== 1)) {
            return new Response(
              JSON.stringify({ error: `El producto "${dbProd.title}" está agotado o archivado y no puede agregarse al pedido.` }),
              { status: 400, headers: { 'Content-Type': 'application/json' } },
            );
          }

          const officialPrice = round2(dbProd.price);
          newTotal = round2(newTotal + round2(qty * officialPrice));

          insertLinesStmts.push(
            env.DB
              .prepare(
                `INSERT INTO order_items (order_id, product_id, product_title, quantity, unit_price)
                 VALUES (?, ?, ?, ?, ?)`
              )
              .bind(orderId, productId, dbProd.title, qty, officialPrice)
          );
        }

        const deleteLinesStmt = env.DB.prepare(`DELETE FROM order_items WHERE order_id = ?`).bind(orderId);
        const editReason = parsed.data.edit_reason ? parsed.data.edit_reason.trim() : null;

        const updateOrderStmt = env.DB
          .prepare(
            `UPDATE orders
             SET total = ?, updated_at = ?, updated_by = ?, edit_reason = ?, removed_items_json = ?, revision = revision + 1
             WHERE id = ? AND status = 'pending' AND closure_id IS NULL`
          )
          .bind(newTotal, now, auth.sub, editReason, nextRemovedJson, orderId);

        const batchStmts: D1PreparedStatement[] = [deleteLinesStmt, ...insertLinesStmts, updateOrderStmt];

        if (outOfStockIds.length > 0) {
          const oosPlaceholders = outOfStockIds.map(() => '?').join(', ');
          batchStmts.push(
            env.DB
              .prepare(`UPDATE products SET in_stock = 0, updated_at = ? WHERE id IN (${oosPlaceholders})`)
              .bind(now, ...outOfStockIds)
          );
        }

        await env.DB.batch(batchStmts);

        const updatedOrder = await fetchHydratedOrder(env.DB, orderId);
        if (!updatedOrder || updatedOrder.revision === existing.revision) {
          return new Response(
            JSON.stringify({ error: 'No se pudo completar la edición por conflicto de estado del pedido.' }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          );
        }

        return new Response(JSON.stringify({ success: true, order: updatedOrder }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ error: `Acción desconocida: ${action}` }), { status: 400 });
    }

    if (request.method === 'DELETE') {
      const url = new URL(request.url);
      const orderId = url.pathname.split('/').pop();
      if (!orderId || orderId === 'orders') {
        return new Response(JSON.stringify({ error: 'ID requerido' }), { status: 400 });
      }
      await env.DB.prepare(`DELETE FROM orders WHERE id = ? AND closure_id IS NULL`).bind(orderId).run();
      return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    return new Response(JSON.stringify({ error: 'Método no soportado' }), { status: 405 });

  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[admin/orders] Error:', msg);
    return new Response(
      JSON.stringify({ error: 'Error interno del servidor' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    );
  }
};
