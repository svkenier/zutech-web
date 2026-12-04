/**
 * Limitador de tasa sobre Cloudflare D1 (`rate_limits`).
 *
 * Preserva las cuotas, cabeceras y política Fail-Open (`SEC-07`) de `rate-limit.ts`.
 */

import type { Env } from './auth.js';

export interface D1RateLimiter {
  env: Env;
  prefix: 'public' | 'orders' | 'auth';
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
}

export function getPublicRateLimit(env: Env): D1RateLimiter {
  return {
    env,
    prefix: 'public',
    limit: 10,
    windowMs: 10_000,
  };
}

export function getOrderRateLimit(env: Env): D1RateLimiter {
  return {
    env,
    prefix: 'orders',
    limit: 3,
    windowMs: 60_000,
  };
}

export function getAuthRateLimit(env: Env): D1RateLimiter {
  return {
    env,
    prefix: 'auth',
    limit: 5,
    windowMs: 60_000,
  };
}

/**
 * Evalúa y actualiza de forma atómica el contador de tasa por IP/ruta en D1.
 *
 * POLÍTICA ARQUITECTÓNICA DE SEGURIDAD (SEC-07):
 * - Fail-Open por disponibilidad operativa: ante cualquier fallo de D1,
 *   concede la petición y delega la contención estricta a Cloudflare WAF.
 */
export async function checkD1RateLimit(
  limiter: D1RateLimiter,
  ip: string = '127.0.0.1'
): Promise<RateLimitResult> {
  const now = Date.now();
  const nextReset = now + limiter.windowMs;
  const bucketKey = `${limiter.prefix}:${ip}`;

  try {
    if (!limiter.env?.DB) {
      throw new Error('Binding DB no disponible');
    }

    const row = await limiter.env.DB
      .prepare(
        `INSERT INTO rate_limits (bucket_key, hits, reset_at)
         VALUES (?, 1, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET
           hits = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.hits + 1 END,
           reset_at = CASE WHEN rate_limits.reset_at <= ? THEN excluded.reset_at ELSE rate_limits.reset_at END
         RETURNING hits, reset_at`
      )
      .bind(bucketKey, nextReset, now, now)
      .first<{ hits: number; reset_at: number }>();

    // Limpieza probabilística (~5% de peticiones) de ventanas ya vencidas
    if (Math.random() < 0.05) {
      await limiter.env.DB
        .prepare(`DELETE FROM rate_limits WHERE reset_at <= ?`)
        .bind(now)
        .run()
        .catch(() => {});
    }

    const hits = Number(row?.hits ?? 1);
    const reset = Number(row?.reset_at ?? nextReset);
    const success = hits <= limiter.limit;
    const remaining = Math.max(0, limiter.limit - hits);

    return {
      success,
      limit: limiter.limit,
      remaining,
      reset,
    };
  } catch (err) {
    console.error('[RateLimit Fallback Active]: Fallo en D1 RateLimit. Concediendo acceso por política de disponibilidad.', {
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      success: true,
      limit: limiter.limit,
      remaining: limiter.limit,
      reset: nextReset,
    };
  }
}

