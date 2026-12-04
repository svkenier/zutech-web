import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 1. Cargar variables manual para evitar dependencias extra si no existen
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const devVarsPath = path.join(rootDir, '.dev.vars');

if (fs.existsSync(devVarsPath)) {
  const content = fs.readFileSync(devVarsPath, 'utf-8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#')) {
      const match = trimmed.match(/^([^=]+)=(.*)$/);
      if (match) {
        let key = match[1].trim();
        let value = match[2].trim();
        if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
        else if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
        process.env[key] = value;
      }
    }
  }
}

const reqVars = ['ADMIN_USER', 'ADMIN_PASSWORD', 'JWT_SECRET'];

const missing = reqVars.filter(v => !process.env[v]);
if (missing.length > 0) {
  console.log(`[Seed]: Faltan variables requeridas (${missing.join(', ')}). Verifica .dev.vars o Cloudflare Pages Env.`);
  process.exit(0);
}

async function run() {
  console.log('[Seed]: Variables de autenticación verificadas (ADMIN_USER, ADMIN_PASSWORD, JWT_SECRET).');
  console.log('[Seed]: El sembrado automático de la cuenta owner en Cloudflare D1 (staff_users) lo ejecuta ensureSeeder al primer POST /api/auth/login.');
}

run();
