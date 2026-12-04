import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import type { APIRequestContext } from '@playwright/test';
import * as dotenv from 'dotenv';

dotenv.config({ path: '.dev.vars' });

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
export const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || process.env.ADMIN_USER || 'admin')
  .replace(/^"|"$/g, '')
  .trim()
  .toLowerCase();
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').replace(/^"|"$/g, '').trim();

export interface StaffUserD1Row {
  username: string;
  role: string;
  token_version: number;
  inactive_purge_at: string | null;
  expires_at: string | null;
  is_protected: number;
}

function base64url(str: string): string {
  return Buffer.from(str)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export function generateToken(username: string, role: string, tokenVersion: number = 1): string {
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    sub: username,
    role,
    tokenVersion,
    exp: Math.floor(Date.now() / 1000) + 8 * 3600,
  };

  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(payload));
  const signatureInput = `${encodedHeader}.${encodedPayload}`;

  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(signatureInput)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${signatureInput}.${signature}`;
}

export function queryLocalD1<T = Record<string, unknown>>(sql: string): T[] {
  const wranglerBin = path.resolve(process.cwd(), 'node_modules/wrangler/bin/wrangler.js');
  const stdout = execFileSync(
    process.execPath,
    [wranglerBin, 'd1', 'execute', 'zetech-d1', '--local', '--json', '--command', sql],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  const jsonStart = stdout.indexOf('[');
  if (jsonStart === -1) return [];
  const parsed = JSON.parse(stdout.slice(jsonStart)) as Array<{ results?: T[] }>;
  return parsed[0]?.results ?? [];
}

export function getStaffUserFromD1(username: string): StaffUserD1Row | null {
  const safeUser = username.replace(/[^a-z0-9_-]/gi, '').toLowerCase();
  const rows = queryLocalD1<StaffUserD1Row>(
    `SELECT username, role, token_version, inactive_purge_at, expires_at, is_protected FROM staff_users WHERE username = '${safeUser}' LIMIT 1;`
  );
  return rows[0] ?? null;
}

export async function ensureAdminSeeded(request?: APIRequestContext): Promise<StaffUserD1Row | null> {
  const existing = getStaffUserFromD1(ADMIN_USERNAME);
  if (existing) return existing;

  if (request && ADMIN_PASSWORD) {
    await request.post('/api/auth/login', {
      data: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
    });
    return getStaffUserFromD1(ADMIN_USERNAME);
  }
  return null;
}

export async function getAdminToken(request?: APIRequestContext): Promise<string> {
  const adminRow = await ensureAdminSeeded(request);
  const role = adminRow?.role || 'owner';
  const tokenVersion = adminRow?.token_version ?? 1;
  return generateToken(ADMIN_USERNAME, role, tokenVersion);
}

export function getUserToken(username: string, fallbackRole: string = 'empleado'): string {
  const row = getStaffUserFromD1(username);
  const role = row?.role || fallbackRole;
  const tokenVersion = row?.token_version ?? 1;
  return generateToken(username, role, tokenVersion);
}

