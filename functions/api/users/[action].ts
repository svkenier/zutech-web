import { getAuthPayload, signToken, type Env } from '../../../src/core/auth/auth.js';
import { listUsers, setUser, deleteUser, getUser, updateUserPreservingTTL } from '../../../src/core/auth/staffStore.js';
import { hashPassword, verifyPassword } from '../../../src/core/auth/crypto.js';
import { canManage, canCreateRole, type CreateUserRequest, type ResetPasswordRequest, type UserRole } from '../../../src/core/types/user.js';

export async function onRequest(context: any) {
  const request: Request = context.request;
  const env: Env = context.env;
  const url = new URL(request.url);
  const pathParts = url.pathname.split('/');
  const action = pathParts[pathParts.length - 1];

  const payload = await getAuthPayload(request, env);
  if (!payload) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  }

  const actorRole = payload.role;

  try {
    if (request.method === 'GET' && action === 'list') {
      if (actorRole === 'empleado') {
        return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
      }
      const users = await listUsers(env);
      return new Response(JSON.stringify({ users, total: users.length }), { headers: { 'Content-Type': 'application/json' } });
    }

    if (request.method === 'POST' && action === 'create') {
      const body = await request.json() as CreateUserRequest;
      if (!body.username || !body.password || !body.role) {
        return new Response(JSON.stringify({ error: 'Bad Request' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }

      const RESERVED_USERNAMES = new Set(['index', 'rate-limit', 'admin', 'system', 'undefined', 'null']);
      const cleanUsername = String(body.username).trim().toLowerCase();
      if (!/^[a-z0-9_-]{3,30}$/.test(cleanUsername) || RESERVED_USERNAMES.has(cleanUsername)) {
        return new Response(JSON.stringify({ error: 'Nombre de usuario inválido o reservado' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (!canCreateRole(actorRole, body.role as UserRole)) {
        return new Response(JSON.stringify({ error: 'Forbidden: Insufficient role to create this user' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
      }

      const existing = await getUser(cleanUsername, env);
      if (existing) {
        return new Response(JSON.stringify({ error: 'User already exists' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
      }

      const hashed = await hashPassword(body.password);
      await setUser({
        username: cleanUsername,
        password_hash: hashed,
        role: body.role as UserRole,
        created_by: payload.sub,
        created_at: new Date().toISOString()
      }, env);
      
      return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json' } });
    }

    if (request.method === 'DELETE' && action === 'delete') {
      const body = await request.json() as { username?: string; target_username?: string };
      const targetUsername = (body.username ?? body.target_username ?? '').trim().toLowerCase();
      if (!targetUsername) return new Response(JSON.stringify({ error: 'Bad Request' }), { status: 400 });

      const target = await getUser(targetUsername, env);
      if (!target) return new Response(JSON.stringify({ error: 'Not Found' }), { status: 404 });
      
      if (target.isProtected || (env.ADMIN_USER && targetUsername === env.ADMIN_USER.trim().toLowerCase())) {
        return new Response(JSON.stringify({ error: 'Forbidden: Cannot delete a protected user' }), { status: 403 });
      }

      if (payload.sub === target.username) {
        return new Response(JSON.stringify({ error: 'Forbidden: Cannot delete yourself' }), { status: 403 });
      }

      if (target.role === 'owner') {
        return new Response(JSON.stringify({ error: 'Forbidden: Cannot delete owner account' }), { status: 403 });
      }

      if (!canManage(actorRole, target.role)) {
        return new Response(JSON.stringify({ error: 'Forbidden: Insufficient role to manage this user' }), { status: 403 });
      }

      await deleteUser(targetUsername, env);
      return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json' } });
    }

    if (request.method === 'POST' && action === 'update') {
      const body = await request.json() as { username: string; role?: UserRole; password?: string };
      if (!body.username) return new Response(JSON.stringify({ error: 'Bad Request' }), { status: 400 });

      const target = await getUser(body.username, env);
      if (!target) return new Response(JSON.stringify({ error: 'Not Found' }), { status: 404 });
      
      if (target.role === 'owner' && actorRole !== 'owner') {
        return new Response(JSON.stringify({ error: 'Prohibido: Permisos insuficientes para modificar al propietario' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
      }

      if ((target.isProtected || (env.ADMIN_USER && body.username === env.ADMIN_USER)) && body.role && body.role !== 'superadmin') {
        return new Response(JSON.stringify({ error: 'Forbidden: Cannot downgrade a protected user' }), { status: 403 });
      }

      // Can manage?
      if (body.role) {
        if (payload.sub === target.username) {
          return new Response(JSON.stringify({ error: 'Forbidden: Cannot promote or change your own role' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
        }
        if (!canManage(actorRole, target.role) || !canCreateRole(actorRole, body.role as UserRole)) {
          return new Response(JSON.stringify({ error: 'Forbidden: Insufficient role' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
        }
      } else {
        if (payload.sub !== target.username) {
           if (!canManage(actorRole, target.role)) {
              return new Response(JSON.stringify({ error: 'Forbidden: Insufficient role' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
           }
        }
      }

      const updates: any = {};
      if (body.role) updates.role = body.role;
      if (body.password) {
        updates.password_hash = await hashPassword(body.password);
        updates.tokenVersion = (target.tokenVersion || 1) + 1;
      }

      await updateUserPreservingTTL(body.username, updates, env);
      return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json' } });
    }

    if (request.method === 'POST' && action === 'reset-password') {
      const body = await request.json() as ResetPasswordRequest;
      if (!body.target_username || !body.new_password) return new Response(JSON.stringify({ error: 'Bad Request' }), { status: 400, headers: { 'Content-Type': 'application/json' } });

      const target = await getUser(body.target_username, env);
      if (!target) return new Response(JSON.stringify({ error: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });

      if (target.role === 'owner' && payload.sub !== target.username) {
        return new Response(JSON.stringify({ error: 'Forbidden: Cannot reset owner password' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
      }

      const isSelf = payload.sub === target.username;
      const hasHierarchy = canManage(actorRole, target.role);
      if (!hasHierarchy && !isSelf) {
        return new Response(JSON.stringify({ error: 'Forbidden: Insufficient role' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
      }

      const hashed = await hashPassword(body.new_password);
      await updateUserPreservingTTL(body.target_username, { password_hash: hashed, tokenVersion: (target.tokenVersion || 1) + 1 }, env);
      return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json' } });
    }
    
    if (request.method === 'POST' && action === 'change-password') {
      const body = await request.json() as { current_password?: string; new_password?: string };
      if (!body.current_password || !body.new_password || body.new_password.length < 8) {
        return new Response(JSON.stringify({ error: 'Se requiere la contraseña actual y una nueva de al menos 8 caracteres' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const target = await getUser(payload.sub, env);
      if (!target) {
        return new Response(JSON.stringify({ error: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const isValidCurrent = await verifyPassword(body.current_password, target.password_hash);
      if (!isValidCurrent) {
        return new Response(JSON.stringify({ error: 'La contraseña actual es incorrecta' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const nextVersion = (target.tokenVersion || 1) + 1;
      const hashed = await hashPassword(body.new_password);
      await updateUserPreservingTTL(payload.sub, { password_hash: hashed, tokenVersion: nextVersion }, env);

      const newToken = signToken(target.username, target.role, nextVersion, env);
      const isHttps = new URL(request.url).protocol === 'https:';
      const secureAttr = isHttps ? '; Secure' : '';
      const headers = new Headers({
        'Content-Type': 'application/json',
        'Set-Cookie': `auth_session_token=${newToken}; HttpOnly; Path=/; Max-Age=604800; SameSite=Strict${secureAttr}`,
      });
      return new Response(JSON.stringify({ success: true }), { status: 200, headers });
    }

    if (request.method === 'POST' && action === 'force-logout') {
      const body = await request.json() as { username?: string; target_username?: string };
      const targetUsername = (body.username ?? body.target_username ?? '').trim().toLowerCase();
      if (!targetUsername) return new Response(JSON.stringify({ error: 'Bad Request' }), { status: 400 });

      const target = await getUser(targetUsername, env);
      if (!target) return new Response(JSON.stringify({ error: 'Not Found' }), { status: 404 });

      if (actorRole !== 'owner' && actorRole !== 'superadmin') {
        return new Response(JSON.stringify({ error: 'Forbidden: Only owner can force-logout' }), { status: 403 });
      }

      await updateUserPreservingTTL(targetUsername, { tokenVersion: (target.tokenVersion || 1) + 1 }, env);
      return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json' } });
    }

    return new Response(JSON.stringify({ error: 'Not Found' }), { status: 404 });

  } catch (err: any) {
    if (err.message?.includes('Forbidden')) {
      return new Response(JSON.stringify({ error: err.message }), { status: 403 });
    }
    return new Response(JSON.stringify({ error: 'Internal Server Error' }), { status: 500 });
  }
}
