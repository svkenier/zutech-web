import { getAuthPayload } from '../../../../src/core/auth/auth.js';
import type { Env } from '../../../../src/core/auth/auth.js';
import { putFile, deleteFile, extractPathFromCdnUrl } from '../../../../src/core/storage/r2.js';
import { ROLE_HIERARCHY, type UserRole } from '../../../../src/core/types/user.js';
import { round2 } from '../../../../src/core/utils/math.js';

const ALLOWED_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png']);
const MAX_BASE64_LEN = 10 * 1024 * 1024; // ~7MB decodificados

function normalizeSkuSegment(str: string): string {
  return (str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .trim();
}

async function generateShortHash(text: string): Promise<string> {
  const msgUint8 = new TextEncoder().encode(text);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgUint8);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('').substring(0, 6).toUpperCase();
}

async function generateUniqueSku(
  db: D1Database,
  category: string,
  brand: string,
  title: string,
  explicitSku?: string
): Promise<string> {
  const trimmedExplicit = explicitSku?.trim();
  if (trimmedExplicit) return trimmedExplicit;

  const catPrefix = (normalizeSkuSegment(category).substring(0, 3) || 'GEN').toUpperCase();
  const brandPrefix = (normalizeSkuSegment(brand).substring(0, 3) || 'GEN').toUpperCase();
  const titleHash = await generateShortHash(title.toLowerCase().trim());
  const baseSku = `${catPrefix}-${brandPrefix}-${titleHash}`;

  const existing = await db.prepare(`SELECT id FROM products WHERE sku = ?`).bind(baseSku).first();
  if (!existing) return baseSku;

  const suffix = crypto.randomUUID().substring(0, 4).toUpperCase();
  return `${baseSku}-${suffix}`;
}

async function uploadProductImageToR2(
  env: Env,
  r2Path: string,
  rawInput: ArrayBuffer | string
): Promise<{ ok: true; path: string } | { ok: false; status: number; error: string }> {
  let fileContent: ArrayBuffer | string = rawInput;
  if (typeof fileContent === 'string' && fileContent.length > MAX_BASE64_LEN) {
    return { ok: false, status: 413, error: 'La imagen excede el límite permitido' };
  }

  let mimeType = 'image/webp';
  if (typeof fileContent === 'string') {
    let base64Data = fileContent;
    if (fileContent.startsWith('data:')) {
      const parts = fileContent.split(',');
      const mimeMatch = parts[0].match(/:(.*?);/);
      if (mimeMatch && ALLOWED_MIMES.has(mimeMatch[1])) {
        mimeType = mimeMatch[1];
      }
      base64Data = parts[1] || '';
    }
    const bstr = atob(base64Data);
    const u8arr = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) {
      u8arr[i] = bstr.charCodeAt(i);
    }
    fileContent = u8arr.buffer;
  }

  const uploaded = await putFile(env, r2Path, fileContent, mimeType);
  if (!uploaded) {
    return { ok: false, status: 502, error: 'Error al subir la imagen a R2: el bucket rechazó la escritura' };
  }
  return { ok: true, path: r2Path };
}

function serializeSpecs(rawSpecs: unknown): string {
  if (typeof rawSpecs === 'string') return rawSpecs;
  if (rawSpecs && typeof rawSpecs === 'object') return JSON.stringify(rawSpecs);
  return '';
}

export const onRequestOptions: PagesFunction<Env> = async () => {
  return new Response(null, { status: 204 });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const auth = await getAuthPayload(request, env);
  if (!auth) {
    return new Response(JSON.stringify({ error: 'No autorizado' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  }

  try {
    const body = await request.json() as any;
    const now = new Date().toISOString();
    const id = `prod-${Date.now()}`;
    
    let finalImageUrl = body.main_image || '';

    if (body.main_image_base64) {
      const uniqueSuffix = Math.random().toString(36).substring(7);
      const r2Path = `products/${id}-${uniqueSuffix}.webp`;
      try {
        const uploadRes = await uploadProductImageToR2(env, r2Path, body.main_image_base64);
        if (!uploadRes.ok) {
          return new Response(JSON.stringify({ error: uploadRes.error }), {
            status: uploadRes.status,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        finalImageUrl = uploadRes.path;
      } catch (err: any) {
        console.error('[Admin Products POST] R2 Upload Error:', err);
        return new Response(JSON.stringify({ error: `Error al subir la imagen a R2: ${err.message}` }), { status: 502, headers: { 'Content-Type': 'application/json' } });
      }
    }

    let brandId: string | null = null;
    const brandName = typeof body.attributes?.brand === 'string' ? body.attributes.brand.trim() : '';
    if (brandName) {
      await env.DB.prepare(`INSERT OR IGNORE INTO brands (id, name) VALUES (?, ?)`).bind(crypto.randomUUID(), brandName).run();
      const bRow = await env.DB.prepare(`SELECT id FROM brands WHERE name = ?`).bind(brandName).first() as {id:string} | null;
      if (bRow) brandId = bRow.id;
    }

    const sku = await generateUniqueSku(
      env.DB,
      body.attributes?.category || '',
      brandName,
      body.title || '',
      body.sku || body.attributes?.sku
    );
    const safePrice = round2(Math.max(0, Number(body.attributes?.price) || 0));

    await env.DB.prepare(`
      INSERT INTO products (id, sku, title, brand_id, category, price, in_stock, featured, image_url, specs, description, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      sku,
      body.title,
      brandId,
      body.attributes?.category || '',
      safePrice,
      body.attributes?.in_stock ? 1 : 0,
      body.attributes?.featured ? 1 : 0,
      finalImageUrl,
      serializeSpecs(body.attributes?.specs),
      body.description || '',
      now,
      now
    ).run();

    return new Response(JSON.stringify({ success: true, id, sku }), { status: 201, headers: { 'Content-Type': 'application/json' } });
  } catch (e: any) {
    console.error('Error in Admin Products POST:', e);
    return new Response(JSON.stringify({ error: 'Error interno del servidor' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
};

export const onRequestPut: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const auth = await getAuthPayload(request, env);
  if (!auth) {
    return new Response(JSON.stringify({ error: 'No autorizado' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  }

  try {
    const idParam = context.params.id;
    let prodId: string | undefined = Array.isArray(idParam) ? idParam[0] : (idParam as string | undefined);
    
    if (!prodId) {
      const url = new URL(request.url);
      prodId = url.searchParams.get('id') || url.pathname.split('/').pop() || undefined;
      if (prodId === 'products') prodId = undefined;
    }
    
    if (!prodId) return new Response(JSON.stringify({ error: 'ID requerido' }), { status: 400, headers: { 'Content-Type': 'application/json' } });

    const body = await request.json() as any;
    
    // 1. Obtener imagen actual para recolección de basura si se sube una nueva
    let existingImageUrl: string | null = null;
    if (body.main_image_base64) {
      const product = (await env.DB.prepare(`SELECT image_url FROM products WHERE id = ?`).bind(prodId).first()) as { image_url: string } | null;
      existingImageUrl = product?.image_url || null;
    }

    const updates: string[] = [];
    const values: any[] = [];
    
    let finalImageUrl = body.main_image;

    if (body.main_image_base64) {
      const uniqueSuffix = Math.random().toString(36).substring(7);
      const r2Path = `products/${prodId}-${Date.now()}-${uniqueSuffix}.webp`;
      try {
        const uploadRes = await uploadProductImageToR2(env, r2Path, body.main_image_base64);
        if (!uploadRes.ok) {
          return new Response(JSON.stringify({ error: uploadRes.error }), {
            status: uploadRes.status,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        finalImageUrl = uploadRes.path;

        // 2. Eliminar la imagen antigua de R2
        if (existingImageUrl && existingImageUrl !== finalImageUrl) {
          const oldPath = extractPathFromCdnUrl(existingImageUrl);
          if (oldPath && (oldPath.startsWith(`products/${prodId}-`) || oldPath.startsWith(`products/${prodId}.`))) {
            await deleteFile(env, oldPath);
          }
        }
      } catch (err: any) {
        console.error('[Admin Products PUT] R2 Upload Error:', err);
        return new Response(JSON.stringify({ error: `Error al subir la imagen a R2: ${err.message}` }), { status: 502, headers: { 'Content-Type': 'application/json' } });
      }
    }

    if (body.title !== undefined) { updates.push("title = ?"); values.push(body.title); }
    if (body.sku !== undefined || body.attributes?.sku !== undefined) {
      const nextSku = String(body.sku ?? body.attributes?.sku ?? '').trim() || null;
      updates.push("sku = ?");
      values.push(nextSku);
    }
    if (body.attributes?.brand !== undefined) { 
      let brandId: string | null = null;
      if (body.attributes.brand) {
        const bName = body.attributes.brand.trim();
        await env.DB.prepare(`INSERT OR IGNORE INTO brands (id, name) VALUES (?, ?)`).bind(crypto.randomUUID(), bName).run();
        const bRow = await env.DB.prepare(`SELECT id FROM brands WHERE name = ?`).bind(bName).first() as {id:string} | null;
        if (bRow) brandId = bRow.id;
      }
      updates.push("brand_id = ?"); 
      values.push(brandId); 
    }
    if (body.attributes?.category !== undefined) { updates.push("category = ?"); values.push(body.attributes.category); }
    if (body.attributes?.price !== undefined) { updates.push("price = ?"); values.push(round2(Math.max(0, Number(body.attributes.price) || 0))); }
    if (body.attributes?.in_stock !== undefined) { updates.push("in_stock = ?"); values.push(body.attributes.in_stock ? 1 : 0); }
    if (body.attributes?.featured !== undefined) { updates.push("featured = ?"); values.push(body.attributes.featured ? 1 : 0); }
    if (finalImageUrl !== undefined) { updates.push("image_url = ?"); values.push(finalImageUrl); }
    if (body.attributes?.specs !== undefined) { updates.push("specs = ?"); values.push(serializeSpecs(body.attributes.specs)); }
    if (body.description !== undefined) { updates.push("description = ?"); values.push(body.description); }

    if (updates.length > 0) {
      updates.push("updated_at = ?");
      values.push(new Date().toISOString());
      values.push(prodId);

      await env.DB.prepare(`UPDATE products SET ${updates.join(', ')} WHERE id = ?`).bind(...values).run();
    }

    return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (e: any) {
    console.error('Error in Admin Products PUT:', e);
    return new Response(JSON.stringify({ error: 'Error interno del servidor' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const auth = await getAuthPayload(request, env);
  if (!auth) {
    return new Response(JSON.stringify({ error: 'No autorizado' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  }

  if (ROLE_HIERARCHY[auth.role as UserRole] < ROLE_HIERARCHY['encargado']) {
    return new Response(JSON.stringify({ error: 'Prohibido: Rol insuficiente para eliminar productos' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const idParam = context.params.id;
    let prodId: string | undefined = Array.isArray(idParam) ? idParam[0] : (idParam as string | undefined);
    
    if (!prodId) {
      const url = new URL(request.url);
      prodId = url.searchParams.get('id') || url.pathname.split('/').pop() || undefined;
      if (prodId === 'products') prodId = undefined;
    }
    
    if (!prodId) return new Response(JSON.stringify({ error: 'ID requerido' }), { status: 400, headers: { 'Content-Type': 'application/json' } });

    const count = await env.DB.prepare(`SELECT COUNT(*) as c FROM order_items WHERE product_id = ?`).bind(prodId).first() as {c: number};
    if (count.c > 0) {
      await env.DB.prepare(`UPDATE products SET is_active = 0, in_stock = 0 WHERE id = ?`).bind(prodId).run();
      return new Response(JSON.stringify({ success: true, archived: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // 1. Guardar la URL de la imagen
    const product = (await env.DB.prepare(`SELECT image_url FROM products WHERE id = ?`).bind(prodId).first()) as { image_url: string } | null;

    // 2. Borrar en la base de datos (seguro porque no tiene ventas)
    await env.DB.prepare(`DELETE FROM products WHERE id = ?`).bind(prodId).run();

    // 3. Recolección de basura en R2
    if (product && product.image_url) {
      const path = extractPathFromCdnUrl(product.image_url);
      if (path && (path.startsWith(`products/${prodId}-`) || path.startsWith(`products/${prodId}.`))) {
        await deleteFile(env, path);
      }
    }

    return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (e: any) {
    console.error('Error in Admin Products DELETE:', e);
    return new Response(JSON.stringify({ error: 'Error interno del servidor' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
};
