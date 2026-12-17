#!/usr/bin/env node
/**
 * Prueba de concurrencia escalonada para reproducir "KnexTimeoutError: The pool is probably full".
 *
 * Uso:
 *   node Exploratory/knex-pool-probes/concurrency-probe.mjs [ruta/.env] [--base=https://host] [--waves=2,4,6,10] [--target=entities-list]
 *   (sin .env: variables DATASCEND_EMAIL / DATASCEND_PASSWORD / DATASCEND_BASE_URL del entorno)
 *   Ejemplo localhost: node Exploratory/knex-pool-probes/concurrency-probe.mjs .env --base=http://localhost:3000
 *
 * Flujo: línea base de salud → 1 login (token reutilizado: evita BUG-11) → por cada tanda N, N peticiones
 * en paralelo (Promise.all) → chequeo de salud. Se detiene en cuanto el chequeo falla, tarda > 3 s o
 * cualquier respuesta contiene "KnexTimeoutError". Nunca imprime credenciales ni tokens.
 *
 * Objetivos (--target):
 *   entities-list  GET /api/v1/entities/?version=active&limit=1&page=1
 *   login          POST /api/v1/users/login (cada petición hace su propio login)
 */
import fs from 'node:fs';

const args = process.argv.slice(2);
const opt = (k, d) => args.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const envFile = args.find((a) => !a.startsWith('--'));
const env = { ...process.env };
if (envFile) {
  for (const r of fs.readFileSync(envFile, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const l = r.trim(); if (!l || l.startsWith('#')) continue;
    const i = l.indexOf('='); if (i < 0) continue;
    const k = l.slice(0, i).trim(); if (process.env[k] === undefined) env[k] = l.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
  }
}
const BASE = opt('base', env.DATASCEND_BASE_URL || 'https://qaregression.datascend.net').replace(/\/$/, '');
const WAVES = opt('waves', '2,4,6,10').split(',').map(Number);
const TARGET = opt('target', 'entities-list');
const HEALTH_SLOW_MS = 3000;
const PAUSE_MS = 5000;

const T0 = Date.now();
const at = () => new Date().toISOString().slice(11, 23);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function req(method, path, { headers = {}, body, timeout = 10000 } = {}) {
  const t0 = performance.now();
  try {
    const res = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body, signal: AbortSignal.timeout(timeout) });
    const text = await res.text();
    return { status: res.status, ms: Math.round(performance.now() - t0), text };
  } catch (e) { return { status: 'ERROR', ms: Math.round(performance.now() - t0), text: `${e.name}: ${e.message}` }; }
}
const knex = (r) => /KnexTimeoutError|pool is probably full/i.test(r.text);
const snippet = (r) => { try { const j = JSON.parse(r.text); return j.type ? `${j.type}: ${j.message}` : j.message ?? r.text.slice(0, 160); } catch { return r.text.slice(0, 160); } };
const rows = [];
async function health(label) {
  const r = await req('GET', '/api/v1/environment-config/');
  const ok = r.status === 200 && r.ms <= HEALTH_SLOW_MS;
  rows.push({ at: at(), paso: label, n: 1, status: String(r.status), ms: `${r.ms}`, detalle: ok ? '' : snippet(r) });
  console.log(`[${at()}] ${label}: ${r.status} ${r.ms} ms${ok ? '' : ' · ' + snippet(r)}`);
  return ok && !knex(r);
}

console.log(`start ${new Date().toISOString()} base=${BASE} target=${TARGET} waves=${WAVES.join(',')}`);
if (!(await health('línea base'))) { console.log('ALTO: la línea base no está sana'); process.exit(2); }

const credentials = JSON.stringify({ email: env.DATASCEND_EMAIL, password: env.DATASCEND_PASSWORD });
let auth = {};
if (TARGET !== 'login') {
  const lg = await req('POST', '/api/v1/users/login', { body: credentials });
  let token; try { token = JSON.parse(lg.text).accessToken; } catch {}
  console.log(`[${at()}] login: ${lg.status} ${lg.ms} ms`);
  if (!token) { console.log('ALTO: sin token'); process.exit(2); }
  auth = { Authorization: `Bearer ${token}` };
  if (!(await health('post-login'))) { console.log('ALTO: pool degradado tras login'); process.exit(3); }
}
const targets = {
  'entities-list': () => req('GET', '/api/v1/entities/?version=active&limit=1&page=1', { headers: auth, timeout: 15000 }),
  login: () => req('POST', '/api/v1/users/login', { body: credentials, timeout: 15000 }),
};
const fire = targets[TARGET]; if (!fire) { console.log(`target desconocido: ${TARGET}`); process.exit(2); }

let reproduced = false;
for (const n of WAVES) {
  const t0 = performance.now();
  const res = await Promise.all(Array.from({ length: n }, () => fire()));
  const wall = Math.round(performance.now() - t0);
  const byStatus = {}; for (const r of res) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  const ms = res.map((r) => r.ms).sort((a, b) => a - b);
  const distinct = [...new Set(res.filter((r) => r.status !== 200 && r.status !== 201).map(snippet))];
  const collisions = res.filter((r) => /u_session_(at|rt)/.test(r.text)).length;
  if (collisions) distinct.unshift(`${collisions} colisión(es) de sesión BUG-11 (u_session_at/rt)`);
  const k = res.some(knex);
  rows.push({ at: at(), paso: `tanda ${TARGET}`, n, status: Object.entries(byStatus).map(([s, c]) => `${c}×${s}`).join(' '), ms: `min ${ms[0]} · máx ${ms.at(-1)} · total ${wall}`, detalle: distinct.join(' | ').slice(0, 300) });
  console.log(`[${at()}] tanda ${n}× ${TARGET}: ${JSON.stringify(byStatus)} · min ${ms[0]} ms · máx ${ms.at(-1)} ms · total ${wall} ms${distinct.length ? ' · ' + distinct.join(' | ') : ''}`);
  const h = await health(`salud tras tanda ${n}`);
  if (k || !h) { reproduced = true; console.log(`ALTO: ${k ? 'KnexTimeoutError en la tanda' : 'pool degradado'} con ${n} peticiones concurrentes`); break; }
  await sleep(PAUSE_MS);
}
// Siempre: chequeo a los 30 s del final para detectar degradación acumulativa; +60 s si se reprodujo.
await sleep(30000);
if (!(await health('final +30s'))) reproduced = true;
if (reproduced) { await sleep(30000); await health('final +60s'); }
console.log('\nRESUMEN');
console.table(rows);
console.log(`end ${new Date().toISOString()} · reproducido=${reproduced} · duración ${((Date.now() - T0) / 1000).toFixed(1)} s`);
process.exit(reproduced ? 1 : 0);
