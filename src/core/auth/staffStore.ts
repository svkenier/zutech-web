/**
 * Repositorio de personal y sesiones sobre Cloudflare D1 (`staff_users`).
 *
 * Reemplaza a Upstash Redis (`kv.ts`) preservando el mismo contrato de dominio:
 *   - Roles RBAC: owner > superadmin > encargado > empleado
 *   - TTL de 30 días por desconexión (`inactive_purge_at`) activado en logout y cancelado en login
 *   - Protección de cuentas inmunes (`owner`, `superadmin`, `isProtected`, `ADMIN_USER`)
 *   - Control de revocación global mediante `tokenVersion`
 */

import type { D1Database } from '@cloudflare/workers-types';
import type { KVUser, PublicUser, UserRole } from '../types/user.js';
import type { Env } from './auth.js';

export class ConfigurationError extends Error {
  constructor(public provider: 'GitHub' | 'Upstash' | 'D1', message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

export const TTL_30_DAYS = 30 * 24 * 60 * 60; // 2,592,000 segundos
export const TTL_6_MONTHS = 180 * 24 * 60 * 60; // 15,552,000 segundos

interface StaffUserRow {
  username: string;
  password_hash: string;
  role: UserRole;
  created_by: string;
  created_at: string;
  last_login: string | null;
  expires_at: string | null;
  inactive_purge_at: string | null;
  token_version: number;
  is_protected: number;
}

function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

function isRootAdmin(username: string, env: Env): boolean {
  const envUser = (env.ADMIN_USER ?? '').replace(/^"|"$/g, '').trim().toLowerCase();
  return Boolean(envUser && normalizeUsername(username) === envUser);
}

function isImmuneRow(row: Pick<StaffUserRow, 'username' | 'role' | 'is_protected'>, env: Env): boolean {
  return (
    Boolean(row.is_protected) ||
    row.role === 'owner' ||
    row.role === 'superadmin' ||
    isRootAdmin(row.username, env)
  );
}

function getDb(env: Env): D1Database {
  if (!env?.DB) {
    throw new ConfigurationError('D1', 'Binding DB de Cloudflare D1 no disponible en el entorno.');
  }
  return env.DB;
}

function mapRowToKVUser(row: StaffUserRow): KVUser {
  return {
    username: row.username,
    password_hash: row.password_hash,
    role: row.role,
    created_by: row.created_by,
    created_at: row.created_at,
    ...(row.last_login ? { last_login: row.last_login } : {}),
    ...(row.expires_at ? { expires_at: row.expires_at } : {}),
    tokenVersion: row.token_version ?? 1,
    isProtected: Boolean(row.is_protected),
  };
}

/**
 * Elimina de forma oportunista las cuentas no protegidas cuyo temporizador
 * de 30 días por desconexión (`inactive_purge_at`) haya vencido.
 */
export async function purgeExpiredStaffUsers(env: Env): Promise<number> {
  const db = getDb(env);
  const nowIso = new Date().toISOString();
  const res = await db
    .prepare(
      `DELETE FROM staff_users
       WHERE inactive_purge_at IS NOT NULL
         AND inactive_purge_at <= ?
         AND is_protected = 0
         AND role NOT IN ('owner', 'superadmin')`
    )
    .bind(nowIso)
    .run();
  return res.meta?.changes ?? 0;
}

export async function getUser(username: string, env: Env): Promise<KVUser | null> {
  const cleanUsername = normalizeUsername(username);
  if (!cleanUsername) return null;

  const db = getDb(env);
  const row = await db
    .prepare(`SELECT * FROM staff_users WHERE username = ? LIMIT 1`)
    .bind(cleanUsername)
    .first<StaffUserRow>();

  if (!row) return null;

  if (
    row.inactive_purge_at &&
    row.inactive_purge_at <= new Date().toISOString() &&
    !isImmuneRow(row, env)
  ) {
    await db.prepare(`DELETE FROM staff_users WHERE username = ?`).bind(cleanUsername).run();
    return null;
  }

  return mapRowToKVUser(row);
}

export async function setUser(user: KVUser, env: Env, ttl?: number): Promise<void> {
  const db = getDb(env);
  const cleanUsername = normalizeUsername(user.username);
  const inactivePurgeAt = ttl ? new Date(Date.now() + ttl * 1000).toISOString() : null;
  const createdAt = user.created_at || new Date().toISOString();
  const tokenVersion = user.tokenVersion ?? 1;
  const isProtected = user.isProtected ? 1 : 0;

  await db
    .prepare(
      `INSERT INTO staff_users (
         username, password_hash, role, created_by, created_at,
         last_login, expires_at, inactive_purge_at, token_version, is_protected
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(username) DO UPDATE SET
         password_hash     = excluded.password_hash,
         role              = excluded.role,
         created_by        = excluded.created_by,
         last_login        = excluded.last_login,
         expires_at        = excluded.expires_at,
         inactive_purge_at = excluded.inactive_purge_at,
         token_version     = excluded.token_version,
         is_protected      = excluded.is_protected`
    )
    .bind(
      cleanUsername,
      user.password_hash,
      user.role,
      user.created_by || 'system',
      createdAt,
      user.last_login ?? null,
      user.expires_at ?? null,
      inactivePurgeAt,
      tokenVersion,
      isProtected
    )
    .run();
}

export async function deleteUser(username: string, env: Env): Promise<void> {
  const cleanUsername = normalizeUsername(username);
  const user = await getUser(cleanUsername, env);
  if (user?.isProtected || user?.role === 'owner' || isRootAdmin(cleanUsername, env)) {
    throw new Error('Forbidden: Cannot delete a protected user or the root superadmin.');
  }

  const db = getDb(env);
  await db.prepare(`DELETE FROM staff_users WHERE username = ?`).bind(cleanUsername).run();
}

export async function updateUserPreservingTTL(
  username: string,
  updates: Partial<KVUser>,
  env: Env
): Promise<void> {
  const cleanUsername = normalizeUsername(username);
  const user = await getUser(cleanUsername, env);
  if (!user) return;

  if (
    (user.isProtected || user.role === 'owner' || isRootAdmin(cleanUsername, env)) &&
    updates.role &&
    updates.role !== 'owner' &&
    updates.role !== 'superadmin'
  ) {
    throw new Error('Forbidden: Cannot downgrade a protected user or the root superadmin.');
  }

  const setClauses: string[] = [];
  const values: unknown[] = [];

  if (updates.password_hash !== undefined) {
    setClauses.push('password_hash = ?');
    values.push(updates.password_hash);
  }
  if (updates.role !== undefined) {
    setClauses.push('role = ?');
    values.push(updates.role);
  }
  if (updates.last_login !== undefined) {
    setClauses.push('last_login = ?');
    values.push(updates.last_login);
  }
  if (updates.expires_at !== undefined) {
    setClauses.push('expires_at = ?');
    values.push(updates.expires_at);
  }
  if (updates.tokenVersion !== undefined) {
    setClauses.push('token_version = ?');
    values.push(updates.tokenVersion);
  }
  if (updates.isProtected !== undefined) {
    setClauses.push('is_protected = ?');
    values.push(updates.isProtected ? 1 : 0);
  }

  if (setClauses.length === 0) return;

  values.push(cleanUsername);
  const db = getDb(env);
  await db
    .prepare(`UPDATE staff_users SET ${setClauses.join(', ')} WHERE username = ?`)
    .bind(...values)
    .run();
}

export async function activateTTL(
  username: string,
  env: Env,
  durationSeconds: number = TTL_30_DAYS
): Promise<void> {
  const cleanUsername = normalizeUsername(username);
  const user = await getUser(cleanUsername, env);
  if (
    user?.isProtected ||
    user?.role === 'owner' ||
    user?.role === 'superadmin' ||
    isRootAdmin(cleanUsername, env)
  ) {
    return;
  }

  const purgeAt = new Date(Date.now() + durationSeconds * 1000).toISOString();
  const db = getDb(env);
  await db
    .prepare(`UPDATE staff_users SET inactive_purge_at = ? WHERE username = ?`)
    .bind(purgeAt, cleanUsername)
    .run();
}

export async function cancelTTL(username: string, env: Env): Promise<void> {
  const cleanUsername = normalizeUsername(username);
  const db = getDb(env);
  await db
    .prepare(`UPDATE staff_users SET inactive_purge_at = NULL WHERE username = ?`)
    .bind(cleanUsername)
    .run();
}

export async function userExists(username: string, env: Env): Promise<boolean> {
  const user = await getUser(username, env);
  return user !== null;
}

export async function listUsers(env: Env): Promise<PublicUser[]> {
  try {
    await purgeExpiredStaffUsers(env);
    const db = getDb(env);
    const { results } = await db
      .prepare(
        `SELECT username, role, created_by, created_at, last_login, expires_at, token_version, is_protected
         FROM staff_users
         ORDER BY username ASC`
      )
      .all<Omit<StaffUserRow, 'password_hash' | 'inactive_purge_at'>>();

    return (results ?? []).map((row) => ({
      username: row.username,
      role: row.role,
      created_by: row.created_by,
      created_at: row.created_at,
      ...(row.last_login ? { last_login: row.last_login } : {}),
      ...(row.expires_at ? { expires_at: row.expires_at } : {}),
      tokenVersion: row.token_version ?? 1,
      isProtected: Boolean(row.is_protected),
    }));
  } catch (err) {
    if (err instanceof ConfigurationError) throw err;
    console.error('[D1 Auth Error]:', err);
    throw new ConfigurationError(
      'D1',
      `Error consultando usuarios en D1: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export async function updateLastLogin(username: string, env: Env): Promise<void> {
  await updateUserPreservingTTL(username, { last_login: new Date().toISOString() }, env);
}

