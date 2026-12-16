/**
 * Limpieza de usuarios temporales de la suite, tolerante a BUG-13 (tests/APIs/BACKEND_BUGS_REPORT.md).
 *
 * En QA Regression, `DELETE /api/v1/users-data/{id}?force=true` puede quedarse colgado y terminar en 524 de
 * Cloudflare (~125 s) sin borrar al usuario. Cada usuario temporal que queda activo ocupa un cupo de la
 * licencia del tenant, y al llegar al tope las altas fallan con `status_messages.max_users_reached` (403).
 * La inactivación segura (`?force=false`, la opción "Safe Inactivation" de la UI) responde en < 1 s y libera
 * el cupo, así que se usa como red de seguridad.
 *
 * Funciones:
 *  - `deleteOrInactivateUser(id)`: borrado físico con timeout corto y, si falla, inactivación inmediata.
 *  - `cleanupStaleQaUsers()`: inactiva usuarios temporales ACTIVOS que dejaron ejecuciones anteriores.
 *
 * REGLAS DE SEGURIDAD DE DATOS:
 *  - Solo se toca un usuario si su email (leído del servidor, no el que diga el llamador) empieza por uno
 *    de `QA_USER_PREFIXES`. Nunca la cuenta de QA (`DATASCEND_EMAIL`) ni los usuarios `qaa*` de Tucker.
 *  - `cleanupStaleQaUsers` solo inactiva (nunca borra) y, por defecto, solo usuarios con más de
 *    `QA_STALE_USER_MIN_AGE_MIN` minutos (30), para no romper una ejecución que esté corriendo en paralelo.
 *  - Usa `fetch` nativo con el Bearer del admin: sirve igual a las suites de API y a las E2E (que pueden
 *    leer el token de `localStorage` de una página con sesión).
 */
import { loadEnv } from './env';

loadEnv();

const BASE_URL = (process.env.DATASCEND_BASE_URL ?? 'https://qaregression.datascend.net').replace(/\/$/, '');

/** Prefijos de email de los usuarios temporales que crea la suite. */
export const QA_USER_PREFIXES = ['qa-users-', 'qa-tenant-', 'qa-rbac-', 'qa_e2e_', 'qa_api_'] as const;

/** Usuarios de automatización de Tucker (repo automation-datascend): nunca se tocan. */
const PROTECTED_EMAIL = /^qaa/i;

/** Timeout del intento de borrado físico: muy por debajo de los ~125 s del 524 de Cloudflare (BUG-13). */
export const HARD_DELETE_TIMEOUT_MS = 15_000;
/** La inactivación responde en ~0.2 s; el margen solo cubre picos de latencia. */
const INACTIVATE_TIMEOUT_MS = 30_000;
const READ_TIMEOUT_MS = 30_000;

export type UserCleanupOutcome =
  /** `force=true` respondió 2xx y `GET /users/{id}` devuelve 404. */
  | 'deleted'
  /** El borrado físico falló o excedió el timeout; el usuario quedó `active=false`. */
  | 'inactivated'
  /** Ya no existía (404) antes de empezar. */
  | 'already-gone'
  /** Ya estaba inactivo: no se reintenta `force=true` (solo apilaría peticiones colgadas, BUG-13). */
  | 'already-inactive'
  /** No se pudo borrar ni inactivar. */
  | 'failed';

export interface UserCleanupResult {
  id: string;
  email?: string;
  outcome: UserCleanupOutcome;
  /** Resumen legible de las respuestas (sin tokens ni datos de sesión). */
  detail: string;
}

interface HttpResult {
  /** Código HTTP, o `timeout` / `network` si no hubo respuesta. */
  status: number | 'timeout' | 'network';
  json: any;
  ms: number;
}

interface ApiUserLite {
  id: string;
  email: string;
  active: boolean;
  createdAt?: string;
}

async function call(method: string, path: string, token: string, timeoutMs: number): Promise<HttpResult> {
  const start = Date.now();
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json, ms: Date.now() - start };
  } catch (e) {
    const name = (e as Error).name;
    return { status: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', json: null, ms: Date.now() - start };
  }
}

const ok = (r: HttpResult) => typeof r.status === 'number' && r.status >= 200 && r.status < 300;
const describeHttp = (r: HttpResult) => `${r.status} en ${(r.ms / 1000).toFixed(1)} s`;

/** `GET /users/{id}` devuelve `data` como objeto o como array de un elemento. */
async function readUser(id: string, token: string): Promise<{ http: HttpResult; user?: ApiUserLite }> {
  const http = await call('GET', `/api/v1/users/${encodeURIComponent(id)}`, token, READ_TIMEOUT_MS);
  const data = Array.isArray(http.json?.data) ? http.json.data[0] : http.json?.data;
  return { http, user: http.status === 200 && data?.id ? (data as ApiUserLite) : undefined };
}

/** El email pertenece a un usuario temporal de la suite (y no a la cuenta de QA ni a Tucker). */
export function isQaTempEmail(email: string | undefined, prefixes: readonly string[] = QA_USER_PREFIXES): boolean {
  const e = (email ?? '').trim().toLowerCase();
  if (!e || PROTECTED_EMAIL.test(e)) return false;
  const qaAccount = process.env.DATASCEND_EMAIL?.trim().toLowerCase();
  if (qaAccount && e === qaAccount) return false;
  return prefixes.some((p) => e.startsWith(p.toLowerCase()));
}

/** Momento de creación: el timestamp de 13 dígitos que la suite pone en el email o, si no, `createdAt`. */
function createdAtMs(user: ApiUserLite): number | undefined {
  const ts = user.email.split('@')[0].match(/(?:^|[-_])(\d{13})(?=$|[-_])/)?.[1];
  if (ts) return Number(ts);
  const created = user.createdAt ? Date.parse(user.createdAt) : NaN;
  return Number.isNaN(created) ? undefined : created;
}

/**
 * Borra un usuario temporal. Primero intenta `DELETE /users-data/{id}?force=true` con un timeout de
 * `hardTimeoutMs` (15 s); si responde con error o no responde a tiempo, lanza enseguida
 * `DELETE /users-data/{id}?force=false` para liberar el cupo de la licencia sin esperar el 524 (BUG-13).
 *
 * Si el usuario ya está inactivo no se reintenta el borrado físico: el cupo ya está libre y cada intento
 * colgado deja una petición más ocupando el backend (ver BUG-13).
 *
 * Lanza un error si el email del usuario no es de un usuario temporal de la suite.
 */
export async function deleteOrInactivateUser(
  id: string,
  opts: { token: string; hardTimeoutMs?: number; prefixes?: readonly string[] },
): Promise<UserCleanupResult> {
  const { token, hardTimeoutMs = HARD_DELETE_TIMEOUT_MS, prefixes = QA_USER_PREFIXES } = opts;
  const before = await readUser(id, token);
  if (before.http.status === 404) return { id, outcome: 'already-gone', detail: 'GET 404' };
  if (!before.user) return { id, outcome: 'failed', detail: `GET ${describeHttp(before.http)}` };
  const { email } = before.user;
  if (!isQaTempEmail(email, prefixes)) {
    throw new Error(`BLOQUEADO: ${id} (${email}) no es un usuario temporal de la suite; no se borra ni se inactiva`);
  }
  if (before.user.active === false) return { id, email, outcome: 'already-inactive', detail: 'ya estaba active=false' };

  const hard = await call('DELETE', `/api/v1/users-data/${encodeURIComponent(id)}?force=true`, token, hardTimeoutMs);
  if (ok(hard)) {
    const after = await readUser(id, token);
    if (after.http.status === 404) return { id, email, outcome: 'deleted', detail: `force=true ${describeHttp(hard)} · GET 404` };
  }

  const soft = await call('DELETE', `/api/v1/users-data/${encodeURIComponent(id)}?force=false`, token, INACTIVATE_TIMEOUT_MS);
  const after = await readUser(id, token);
  const detail = `force=true ${describeHttp(hard)} · force=false ${describeHttp(soft)} · GET ${after.http.status}`;
  if (after.http.status === 404) return { id, email, outcome: 'deleted', detail };
  if (after.user?.active === false) {
    console.warn(`[userFixtures] ${email}: borrado físico fallido (BUG-13); usuario inactivado (${detail})`);
    return { id, email, outcome: 'inactivated', detail };
  }
  console.error(`[userFixtures] ${email}: no se pudo borrar ni inactivar (${detail})`);
  return { id, email, outcome: 'failed', detail };
}

/** Usuarios activos (todas las páginas). `GET /users/` sin filtro ya devuelve solo activos; se explicita. */
async function listActiveUsers(token: string): Promise<ApiUserLite[]> {
  const out: ApiUserLite[] = [];
  const limit = 100;
  for (let page = 1; ; page++) {
    const r = await call(
      'GET',
      `/api/v1/users/?page=${page}&limit=${limit}&key=active&operator=eq&value=true&condition=AND&open_parens=0&close_parens=0`,
      token,
      READ_TIMEOUT_MS,
    );
    if (r.status !== 200 || !Array.isArray(r.json?.data)) throw new Error(`GET /users (activos, página ${page}) → ${r.status}`);
    out.push(...(r.json.data as ApiUserLite[]));
    const total = Number(r.json.pagination?.recordsTotal ?? out.length);
    if (r.json.data.length < limit || out.length >= total) return out;
  }
}

const DEFAULT_MIN_AGE_MS = Number(process.env.QA_STALE_USER_MIN_AGE_MIN ?? 30) * 60_000;

/**
 * Inactiva (`DELETE /users-data/{id}?force=false`) los usuarios temporales ACTIVOS que quedaron de
 * ejecuciones anteriores, para que la suite no choque con `max_users_reached`. No borra físicamente.
 *
 * @param prefixes     prefijos a limpiar (por defecto, todos los de la suite).
 * @param olderThanMs  antigüedad mínima (por defecto `QA_STALE_USER_MIN_AGE_MIN`, 30 min). Con 0 se
 *                     inactivan también los recién creados; si la antigüedad no se puede saber, se omite
 *                     el usuario salvo con 0.
 */
export async function cleanupStaleQaUsers(
  opts: { token: string; prefixes?: readonly string[]; olderThanMs?: number },
): Promise<UserCleanupResult[]> {
  const { token, prefixes = QA_USER_PREFIXES, olderThanMs = DEFAULT_MIN_AGE_MS } = opts;
  const now = Date.now();
  const stale = (await listActiveUsers(token)).filter((u) => {
    if (u.active === false || !isQaTempEmail(u.email, prefixes)) return false;
    if (olderThanMs <= 0) return true;
    const created = createdAtMs(u);
    return created !== undefined && now - created >= olderThanMs;
  });

  const results: UserCleanupResult[] = [];
  for (const u of stale) {
    // Se relee el usuario: la lista puede estar desactualizada y la guarda de email debe usar el dato actual.
    const current = await readUser(u.id, token);
    if (!current.user || !isQaTempEmail(current.user.email, prefixes) || current.user.active === false) continue;
    const soft = await call('DELETE', `/api/v1/users-data/${encodeURIComponent(u.id)}?force=false`, token, INACTIVATE_TIMEOUT_MS);
    const after = await readUser(u.id, token);
    const detail = `force=false ${describeHttp(soft)} · GET ${after.http.status}`;
    const outcome: UserCleanupOutcome =
      after.http.status === 404 ? 'already-gone' : after.user?.active === false ? 'inactivated' : 'failed';
    results.push({ id: u.id, email: u.email, outcome, detail });
  }
  if (results.length) {
    console.warn(`[userFixtures] usuarios temporales activos de ejecuciones anteriores:\n${results.map((r) => `  ${r.email} → ${r.outcome} (${r.detail})`).join('\n')}`);
  }
  return results;
}
