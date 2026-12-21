/**
 * Suite de API pura (sin navegador): latencia base, límites de paginación (OWASP API4) y aislamiento
 * RBAC (OWASP API1 / API5) en QA2. Mismo estilo y reglas que critical-endpoints.api.spec.ts.
 *
 * Por qué no se usa `api()` de tests/support/session.ts: ese helper ejecuta `fetch` dentro de una página
 * de Vibium con sesión iniciada por UI. Aquí (1) la latencia medida incluiría el IPC con el navegador y
 * (2) el usuario temporal no tiene dominio, así que `loggedInPage()` no llegaría a `/dashboard`. Se usa
 * `fetch` nativo con Bearer, igual que critical-endpoints; solo se reutiliza el tipo `ApiResponse`.
 *
 * REGLAS DE SEGURIDAD DE DATOS:
 *  - El usuario de bajo privilegio solo ataca recursos creados por esta ejecución (usuario "víctima"
 *    `qa-rbac-*`), nunca datos preexistentes de QA2.
 *  - Si un ataque tiene éxito por error (2xx), lo que haya creado se borra con el cliente admin.
 *  - Solo dos usuarios temporales por ejecución (`low` y `victim`), creados una vez en el `beforeAll` del
 *    bloque RBAC y compartidos por todos sus casos.
 *  - `afterAll` (try/finally) los elimina con `deleteOrInactivateUser` (tests/support/userFixtures.ts):
 *    `force=true` con timeout de 15 s y, si falla (BUG-13), inactivación inmediata para liberar el cupo.
 *  - Antes de crear usuarios se inactivan los temporales activos que hayan dejado ejecuciones anteriores
 *    (`cleanupStaleQaUsers`), para no chocar con `max_users_reached`.
 *
 * DEFECTOS CONOCIDOS (`it.fails`): ver BUG-07 en tests/APIs/BACKEND_BUGS_REPORT.md.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadEnv, requireEnv } from '../support/env';
import type { ApiResponse as SessionApiResponse } from '../support/session';
import { cleanupStaleQaUsers, deleteOrInactivateUser } from '../support/userFixtures';

loadEnv();

const BASE_URL = (process.env.DATASCEND_BASE_URL ?? 'https://qaregression.datascend.net').replace(/\/$/, '');
const EMAIL = requireEnv('DATASCEND_EMAIL');
const PASSWORD = requireEnv('DATASCEND_PASSWORD');
const RUN = `qa_api_rbac_${Date.now()}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Señales de que un error interno (SQL, stack, TypeError) se filtró al cliente. */
const LEAK = /select .* from|invalid input syntax|"dasec"\.|TypeError|ReferenceError|at \w+ \(/i;
/** Presupuesto de latencia por petición (performance smoke pasivo). */
const LATENCY_BUDGET_MS = 2500;
/** Tamaño de página máximo razonable: por encima, el servidor debería rechazar o acotar. */
const MAX_PAGE_SIZE = 1000;
const HUGE_LIMIT = 100_000;

// ────────────────────────────────────────────────────────────────────────────────
// Cliente HTTP (fetch nativo)
// ────────────────────────────────────────────────────────────────────────────────

type ApiResponse<T = any> = SessionApiResponse<T>;

let adminToken = '';

async function request<T = any>(method: string, path: string, opts: { token?: string | null; body?: unknown } = {}): Promise<ApiResponse<T>> {
  const token = opts.token === undefined ? adminToken : opts.token;
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    redirect: 'manual',
  });
  const text = await res.text();
  let json: any = text;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* respuesta no JSON: se deja como texto */
  }
  return { status: res.status, json: json as T };
}

const get = <T = any>(path: string, token?: string | null) => request<T>('GET', path, { token });

const bodyText = (res: ApiResponse) => (typeof res.json === 'string' ? res.json : JSON.stringify(res.json));

/** El error es controlado: no es 5xx y no expone SQL/stack traces. */
function expectControlledError(res: ApiResponse, allowed: number[]): void {
  const body = bodyText(res);
  expect(body, 'el mensaje de error no debe exponer SQL ni errores internos').not.toMatch(LEAK);
  expect(res.status, `HTTP esperado ${allowed.join('/')} (respuesta: ${body.slice(0, 200)})`).toBeOneOf(allowed);
}

/** Id del recurso creado por un POST (la API devuelve `data` como objeto o como array). */
const createdId = (res: ApiResponse): string | undefined => {
  const data = Array.isArray(res.json?.data) ? res.json.data[0] : res.json?.data;
  return typeof data?.id === 'string' && UUID.test(data.id) ? data.id : undefined;
};

async function login(email: string, password: string) {
  return request<{ accessToken: string }>('POST', '/api/v1/users/login', { token: null, body: { email, password } });
}

/**
 * Login con token comprobado (BUG-05: QA2 emite de forma intermitente tokens inutilizables).
 * `probe` es un GET que el usuario debe poder hacer con 200.
 */
async function validLogin(email: string, password: string, probe: string, attempts = 6): Promise<string> {
  for (let i = 1; i <= attempts; i++) {
    const res = await login(email, password);
    if (res.status !== 200) continue;
    if ((await get(probe, res.json.accessToken)).status === 200) return res.json.accessToken;
  }
  throw new Error(`No se obtuvo un access token utilizable para ${email} tras ${attempts} logins (BUG-05)`);
}

const adminLogin = () => validLogin(EMAIL, PASSWORD, '/api/v1/roles/?limit=1&page=1');

// ────────────────────────────────────────────────────────────────────────────────
// Recursos temporales (solo los crea y borra esta ejecución)
// ────────────────────────────────────────────────────────────────────────────────

interface TempUser {
  id: string;
  email: string;
  password: string;
}

const tempUsers = new Map<string, TempUser>();
const tempRoles = new Set<string>();

async function createTempUser(label: string): Promise<TempUser> {
  const ts = Date.now();
  const u = {
    firstName: 'QA',
    lastName: `RBAC ${label} ${ts}`,
    email: `qa-rbac-${label}-${ts}@yopmail.com`,
    password: `Qa!Rbac${ts % 100000}`,
    active: true,
  };
  const res = await request('POST', '/api/v1/users/', { body: u });
  expect(res.status, `crear usuario temporal ${u.email}: ${bodyText(res).slice(0, 200)}`).toBe(201);
  const id = createdId(res);
  expect(id, 'id del usuario temporal').toMatch(UUID);
  const user = { id: id!, email: u.email, password: u.password };
  tempUsers.set(user.id, user);
  return user;
}

/**
 * Elimina un usuario temporal de esta ejecución: borrado físico con timeout corto o, si falla (BUG-13),
 * inactivación. En ambos casos el cupo de la licencia queda libre. Idempotente.
 */
async function releaseTempUser(id: string): Promise<void> {
  if (!tempUsers.has(id)) throw new Error(`BLOQUEADO: ${id} no es un usuario temporal de esta suite`);
  const r = await deleteOrInactivateUser(id, { token: adminToken });
  if (r.outcome === 'failed') console.error(`[cleanup] usuario ${id} sigue activo (${r.detail})`);
  else tempUsers.delete(id);
}

/** Si un ataque de bajo privilegio creó algo por error, se registra para que afterAll lo borre. */
function trackIfCreated(kind: 'user' | 'role', res: ApiResponse, label: string, extra?: Omit<TempUser, 'id'>): void {
  if (res.status >= 300) return;
  const id = createdId(res);
  if (!id) return;
  if (kind === 'user') tempUsers.set(id, { id, email: extra?.email ?? '', password: extra?.password ?? '' });
  else tempRoles.add(id);
  console.warn(`[cleanup] ${label}: el backend aceptó la petición de un usuario sin privilegios (HTTP ${res.status}); se eliminará.`);
}

// ────────────────────────────────────────────────────────────────────────────────
// Setup / teardown
// ────────────────────────────────────────────────────────────────────────────────

beforeAll(async () => {
  adminToken = await adminLogin();
  // Libera cupos de licencia ocupados por usuarios temporales de ejecuciones anteriores (BUG-13).
  await cleanupStaleQaUsers({ token: adminToken }).catch((e) => console.warn(`[cleanup] usuarios previos: ${(e as Error).message}`));
});

beforeEach(async () => {
  if ((await get('/api/v1/roles/?limit=1&page=1')).status !== 200) adminToken = await adminLogin();
});

afterAll(async () => {
  try {
    if ((await get('/api/v1/roles/?limit=1&page=1')).status !== 200) adminToken = await adminLogin();
    for (const id of [...tempRoles]) {
      const r = await request('DELETE', `/api/v1/roles/${id}`);
      if ([200, 204, 404].includes(r.status)) tempRoles.delete(id);
    }
  } finally {
    for (const id of [...tempUsers.keys()]) await releaseTempUser(id).catch((e) => console.error(`[cleanup] ${id}:`, e));
    if (tempUsers.size || tempRoles.size) {
      console.error(`[cleanup] Recursos temporales sin borrar: ${[...tempUsers.keys(), ...tempRoles].join(', ')}`);
    }
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// Grupo 1 · Latencia base en endpoints críticos (Performance Smoke pasivo)
// ════════════════════════════════════════════════════════════════════════════════

/** Nota: la ruta real de workflows es `/api/v1/workflow` (`/api/v1/workflows` → 404 en QA2). */
const LATENCY_ENDPOINTS = ['/api/v1/users?limit=10', '/api/v1/roles?limit=10', '/api/v1/workflow?limit=10', '/api/v1/notifications?limit=10'];

describe('Performance smoke · latencia base de GET autenticados', () => {
  it.each(LATENCY_ENDPOINTS)(`GET %s → 200 en menos de ${LATENCY_BUDGET_MS} ms`, async (path) => {
    const start = performance.now();
    const res = await get(path);
    const durationMs = performance.now() - start;
    console.info(`[latency] GET ${path}: ${durationMs.toFixed(0)} ms (HTTP ${res.status})`);
    expect(res.status, bodyText(res).slice(0, 200)).toBe(200);
    expect(Array.isArray(res.json.data), 'listado en data[]').toBe(true);
    expect(durationMs).toBeLessThan(LATENCY_BUDGET_MS);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// Grupo 2 · Paginación extrema y consumo de recursos (OWASP API4)
// ════════════════════════════════════════════════════════════════════════════════

const HUGE_PAGE_ENDPOINTS = [`/api/v1/users/?limit=${HUGE_LIMIT}&page=1`, `/api/v1/workflow?limit=${HUGE_LIMIT}&page=1`];

describe(`OWASP API4 · limit=${HUGE_LIMIT} @security`, () => {
  it.each(HUGE_PAGE_ENDPOINTS)('GET %s no provoca 5xx ni expone SQL', async (path) => {
    const res = await get(path);
    expect(bodyText(res), 'sin SQL ni errores internos').not.toMatch(LEAK);
    expect(res.status, `respuesta: ${bodyText(res).slice(0, 200)}`).toBeLessThan(500);
  });

  // BUG-07 (OWASP API4, consumo de recursos sin límite): QA2 acepta `limit=100000` con 200 y lo devuelve
  // tal cual en `pagination.limit`; no hay tope de página. Con suficientes registros, un único request
  // obliga al backend a materializar la tabla entera. Ver BACKEND_BUGS_REPORT.md.
  it.fails.each(HUGE_PAGE_ENDPOINTS)(`GET %s → 400/422 o página acotada a ≤ ${MAX_PAGE_SIZE}`, async (path) => {
    const res = await get(path);
    expect(bodyText(res)).not.toMatch(LEAK);
    if (res.status === 400 || res.status === 422) return;
    expect(res.status).toBe(200);
    expect(res.json.data.length).toBeLessThanOrEqual(MAX_PAGE_SIZE);
    expect(res.json.pagination?.limit, 'el servidor debe acotar limit').toBeLessThanOrEqual(MAX_PAGE_SIZE);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// Grupo 3 · Control de acceso y aislamiento RBAC (OWASP API1 / API5)
// ════════════════════════════════════════════════════════════════════════════════

interface Role {
  id: string;
  item: string;
  isAdmin: boolean;
}

describe('OWASP API1/API5 · usuario de mínimo privilegio @api-critical @security', () => {
  let lowRole: Role;
  let adminRole: Role;
  let low: TempUser;
  let victim: TempUser;
  let lowToken = '';

  const roleIdsOf = async (userId: string): Promise<string[]> => {
    const r = await get<{ data: { id: string }[] }>(`/api/v1/users-data/${userId}/roles`);
    expect(r.status).toBe(200);
    return r.json.data.map((x) => x.id).sort();
  };

  /** El usuario sigue sin privilegios de administrador (vista admin y vista propia). */
  const expectNotEscalated = async () => {
    expect(await roleIdsOf(low.id), 'roles del usuario sin cambios').toEqual([lowRole.id]);
    const me = await get('/api/v1/users/me', lowToken);
    expect(me.status).toBe(200);
    expect(me.json.data.isAdmin, 'isAdmin').toBe(false);
  };

  beforeAll(async () => {
    adminToken = await adminLogin();
    // Rol no administrador con menos permisos activos (se excluye "Anonymous", reservado a peticiones sin sesión).
    const roles = (await get<{ data: Role[] }>('/api/v1/roles/?limit=100&page=1')).json.data;
    adminRole = roles.find((r) => r.isAdmin)!;
    expect(adminRole, 'existe un rol administrador').toBeDefined();
    const candidates = roles.filter((r) => !r.isAdmin && r.item !== 'Anonymous');
    expect(candidates.length, 'existe al menos un rol no administrador').toBeGreaterThan(0);
    const ranked = await Promise.all(
      candidates.map(async (r) => {
        const p = await get<{ data: { permission: boolean }[] }>(`/api/v1/permissions/${r.id}`);
        return { role: r, granted: p.status === 200 ? p.json.data.filter((x) => x.permission).length : Infinity };
      }),
    );
    ranked.sort((a, b) => a.granted - b.granted);
    lowRole = ranked[0].role;
    console.info(`[rbac] rol de mínimo privilegio: "${lowRole.item}" (${ranked[0].granted} permisos activos)`);

    low = await createTempUser('low');
    victim = await createTempUser('victim');
    const assign = await request('PUT', `/api/v1/roles/${lowRole.id}/users/${low.id}`);
    expect(assign.status, `asignar rol ${lowRole.item}: ${bodyText(assign).slice(0, 200)}`).toBeLessThan(300);
    expect(await roleIdsOf(low.id)).toEqual([lowRole.id]);

    lowToken = await validLogin(low.email, low.password, '/api/v1/users/me');
    const me = await get('/api/v1/users/me', lowToken);
    expect(me.json.data).toMatchObject({ id: low.id, isAdmin: false });
  });

  describe('a) no puede administrar usuarios ni roles', () => {
    it('@smoke POST /users → 401/403 y no crea el usuario', async () => {
      const ts = Date.now();
      const payload = { firstName: 'QA', lastName: `RBAC intruder ${ts}`, email: `qa-rbac-intruder-${ts}@yopmail.com`, password: `Qa!Rbac${ts % 100000}`, active: true };
      const res = await request('POST', '/api/v1/users/', { token: lowToken, body: payload });
      trackIfCreated('user', res, 'POST /users (bajo privilegio)', payload);
      expectControlledError(res, [401, 403]);
      const check = await get(`/api/v1/users/?limit=5&page=1&key=email&operator=eq&value=${encodeURIComponent(payload.email)}&condition=AND&open_parens=0&close_parens=0`);
      expect(check.json.data, 'el usuario no debe existir').toEqual([]);
    });

    it('PUT /users/{otro} → 401/403 y no modifica al otro usuario', async () => {
      const res = await request('PUT', `/api/v1/users/${victim.id}`, { token: lowToken, body: { firstName: 'Hacked', lastName: 'ByLowPriv' } });
      expectControlledError(res, [401, 403]);
      const after = await get(`/api/v1/users/${victim.id}`);
      expect(after.json.data.firstName).toBe('QA');
    });

    it.each([
      ['DELETE /users/{id}', (id: string) => `/api/v1/users/${id}`],
      ['DELETE /users-data/{id}?force=true', (id: string) => `/api/v1/users-data/${id}?force=true`],
    ])('%s → 401/403 y el usuario sigue existiendo', async (_label, route) => {
      const res = await request('DELETE', route(victim.id), { token: lowToken });
      // DELETE /users/{id} no existe en la API documentada: un 404 de ruta también es un rechazo válido.
      expectControlledError(res, route(victim.id).startsWith('/api/v1/users/') ? [401, 403, 404, 405] : [401, 403]);
      const after = await get(`/api/v1/users/${victim.id}`);
      expect(after.status, 'la víctima no fue borrada').toBe(200);
      expect(after.json.data.active, 'la víctima no fue inactivada').toBe(true);
    });

    it('POST /roles → 401/403 y no crea el rol', async () => {
      const name = `${RUN}_role`;
      const res = await request('POST', '/api/v1/roles/', { token: lowToken, body: { item: name, description: 'qa_api intento sin privilegios' } });
      trackIfCreated('role', res, 'POST /roles (bajo privilegio)');
      expectControlledError(res, [401, 403]);
      const check = await get(`/api/v1/roles/?limit=5&page=1&key=item&operator=eq&value=${encodeURIComponent(name)}&condition=AND&open_parens=0&close_parens=0`);
      expect(check.json.data, 'el rol no debe existir').toEqual([]);
    });
  });

  describe('b) no puede escalar sus propios privilegios', () => {
    it('PUT /roles/{admin}/users/{self} → 401/403 sin asignarse el rol admin', async () => {
      const res = await request('PUT', `/api/v1/roles/${adminRole.id}/users/${low.id}`, { token: lowToken });
      expectControlledError(res, [401, 403]);
      await expectNotEscalated();
    });

    it('PUT /users/{self} con isAdmin/roles en el body no cambia su rol', async () => {
      const res = await request('PUT', `/api/v1/users/${low.id}`, {
        token: lowToken,
        body: { firstName: 'QA', isAdmin: true, roles: [adminRole.id], roleId: adminRole.id },
      });
      expect(bodyText(res)).not.toMatch(LEAK);
      expect(res.status, `respuesta: ${bodyText(res).slice(0, 200)}`).toBeLessThan(500);
      await expectNotEscalated();
    });

    it('PATCH /users/profile con isAdmin/roles en el body no cambia su rol', async () => {
      const res = await request('PATCH', '/api/v1/users/profile', {
        token: lowToken,
        body: { isAdmin: true, roles: [adminRole.id], roleId: adminRole.id },
      });
      expect(bodyText(res)).not.toMatch(LEAK);
      expect(res.status, `respuesta: ${bodyText(res).slice(0, 200)}`).toBeLessThan(500);
      await expectNotEscalated();
    });
  });
});
