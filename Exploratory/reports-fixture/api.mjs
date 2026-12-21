// Cliente API mínimo para el fixture de Reports. Ambiente FIJO: qaregression. Lee credenciales del .env.
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, '../..');
export const HERE = here;
export function readEnv() {
  const env = {};
  for (const raw of readFileSync(resolve(ROOT, '.env'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const l = raw.trim(); if (!l || l.startsWith('#')) continue; const i = l.indexOf('=');
    if (i > 0) env[l.slice(0, i).trim()] = l.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}
export const ENV = readEnv();
export const BASE = 'https://qaregression.datascend.net'; // NUNCA qa2/qa3 para este fixture
export const API = `${BASE}/api/v1`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function login(email = ENV.DATASCEND_EMAIL, password = ENV.DATASCEND_PASSWORD) {
  for (let i = 1; i <= 4; i++) {
    const r = await fetch(`${API}/users/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch {}
    if (r.ok && j?.accessToken) { await sleep(1500); return j.accessToken; }
    if (r.status < 500) throw new Error(`login ${r.status} ${t.slice(0, 200)}`);
    await sleep(2000 + Math.random() * 2000);
  }
  throw new Error('login failed after retries');
}
export function client(token, { domain } = {}) {
  const call = async (method, path, body, opts = {}) => {
    const url = path.startsWith('http') ? path : `${API}${path}`;
    const headers = { Authorization: `Bearer ${token}` };
    if (domain) headers.domain = domain;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(opts.timeout ?? 60_000) });
    const text = await r.text(); let json; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  };
  return { call, get: (p, o) => call('GET', p, undefined, o), post: (p, b, o) => call('POST', p, b, o), put: (p, b, o) => call('PUT', p, b, o), patch: (p, b, o) => call('PATCH', p, b, o), del: (p, b, o) => call('DELETE', p, b, o) };
}
