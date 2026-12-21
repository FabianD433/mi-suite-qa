/**
 * Suite de API pura (sin navegador): contratos Zod de los listados principales y aislamiento
 * Multi-Tenant por dominio (OWASP API1 · IDOR) en QA2. Mismo estilo que security-rbac-latency.api.spec.ts.
 *
 * Modelo de tenancy de DatAscend (verificado en QA2):
 *  - Los REGISTROS de entidad pertenecen a un dominio y todo acceso exige el header `domain`.
 *  - Los usuarios son globales; se asignan a dominios con `POST /domains/{domainId}/users/{userId}`.
 *  - La API no tiene `DELETE /domains/{id}` (solo activar/desactivar). Por eso la suite NO crea dominios
 *    temporales: quedarían como residuo permanente en QA2. Usa dos dominios hermanos existentes
 *    (mismo padre, ninguno raíz). Se pueden fijar con DATASCEND_TENANT_A_DOMAIN_ID / _B_DOMAIN_ID.
 *
 * REGLAS DE SEGURIDAD DE DATOS:
 *  - Solo se crean usuarios `qa-tenant-*@yopmail.com` y registros `qa_api_tenant_*` en la entidad de pruebas.
 *  - El usuario del Tenant A solo ataca recursos creados por esta ejecución.
 *  - Solo dos usuarios temporales por ejecución (uno por tenant), creados una vez en el `beforeAll` del
 *    bloque de aislamiento y compartidos por todos sus casos.
 *  - `afterAll` (try/finally) borra los registros y elimina los usuarios con `deleteOrInactivateUser`
 *    (tests/support/userFixtures.ts): `force=true` con timeout de 15 s y, si falla (BUG-13), inactivación
 *    inmediata para liberar el cupo de la licencia.
 *  - Antes de crear usuarios se inactivan los temporales activos que hayan dejado ejecuciones anteriores
 *    (`cleanupStaleQaUsers`), para no chocar con `max_users_reached`.
 *
 * DEFECTOS CONOCIDOS (`it.fails`): BUG-08 y BUG-09 en tests/APIs/BACKEND_BUGS_REPORT.md, y BUG-10 solo en
 * QA Regression (`itKnownBugIn`): en QA2 esos casos pasan.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { activeTargetEnv, loadEnv, requireEnv, testEntities, type TargetEnv } from '../support/env';
import type { ApiResponse as SessionApiResponse } from '../support/session';
import { cleanupStaleQaUsers, deleteOrInactivateUser } from '../support/userFixtures';
import {
  LoginSuccessSchema,
  NotificationsListSchema,
  RolesListSchema,
  UsersListSchema,
  WorkflowListSchema,
  formatIssues,
} from './schemas/api.schemas';

loadEnv();

const BASE_URL = (process.env.DATASCEND_BASE_URL ?? 'https://qaregression.datascend.net').replace(/\/$/, '');
const EMAIL = requireEnv('DATASCEND_EMAIL');
const PASSWORD = requireEnv('DATASCEND_PASSWORD');
/**
 * Entidad de pruebas con un campo string libre, según el ambiente activo (tests/support/env.ts):
 * Sprint (`name`) en QA2; Sprint M (`title`) en QA Regression.
 */
const RECORD_ENTITY_ID = process.env.DATASCEND_API_RECORD_ENTITY_ID ?? testEntities().record.id;
const TEXT_FIELD = process.env.DATASCEND_API_RECORD_TEXT_FIELD ?? testEntities().record.textField;
const RUN = `qa_api_tenant_${Date.now()}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Señales de que un error interno (SQL, stack, TypeError) se filtró al cliente. */
const LEAK = /select .* from|invalid input syntax|"dasec"\.|TypeError|ReferenceError|at \w+ \(/i;

/**
 * `it.fails` en los ambientes donde el defecto está confirmado; `it` en los demás, para no perder la guarda
 * donde el comportamiento es correcto (p. ej. BUG-10 existe en QA Regression y no en QA2).
 */
const itKnownBugIn = (envs: TargetEnv[]) => (envs.includes(activeTargetEnv()) ? it.fails : it);

// ────────────────────────────────────────────────────────────────────────────────
// Cliente HTTP (fetch nativo)
// ────────────────────────────────────────────────────────────────────────────────

type ApiResponse<T = any> = SessionApiResponse<T>;

interface RequestOptions {
  token?: string | null;
  body?: unknown;
  domain?: string;
}

let adminToken = '';

async function request<T = any>(method: string, path: string, opts: RequestOptions = {}): Promise<ApiResponse<T>> {
  const token = opts.token === undefined ? adminToken : opts.token;
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.domain) headers.domain = opts.domain;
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

const get = <T = any>(path: string, opts?: RequestOptions) => request<T>('GET', path, opts);

const bodyText = (res: ApiResponse) => (typeof res.json === 'string' ? res.json : JSON.stringify(res.json));

/** El error es controlado: no es 5xx y no expone SQL/stack traces. */
function expectControlledError(res: ApiResponse, allowed: number[]): void {
  const body = bodyText(res);
  expect(body, 'el mensaje de error no debe exponer SQL ni errores internos').not.toMatch(LEAK);
  expect(res.status, `HTTP esperado ${allowed.join('/')} (respuesta: ${body.slice(0, 200)})`).toBeOneOf(allowed);
}

/** Valida con `safeParse` y, si falla, muestra las rutas exactas que rompen el contrato. */
function expectContract(schema: z.ZodType, payload: unknown, label: string): void {
  const result = schema.safeParse(payload);
  expect(result.success, result.success ? '' : `contrato roto en ${label}:\n${formatIssues(result.error)}`).toBe(true);
}

/** Recorre el JSON buscando claves que nunca deberían viajar al cliente. */
function sensitiveKeys(o: unknown, path = ''): string[] {
  if (!o || typeof o !== 'object') return [];
  return Object.entries(o).flatMap(([k, v]) => [
    ...(/^(password|passwordHash|hash|salt)$/i.test(k) ? [`${path}${k}`] : []),
    ...sensitiveKeys(v, `${path}${k}.`),
  ]);
}

const login = (email: string, password: string) =>
  request('POST', '/api/v1/users/login', { token: null, body: { email, password } });

/** Login con token comprobado (BUG-05: QA2 emite de forma intermitente tokens inutilizables). */
async function validLogin(email: string, password: string, probe: string, attempts = 6): Promise<string> {
  for (let i = 1; i <= attempts; i++) {
    const res = await login(email, password);
    if (res.status !== 200) continue;
    if ((await get(probe, { token: res.json.accessToken })).status === 200) return res.json.accessToken;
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
/** id del registro → dominio en el que vive (el DELETE necesita su header `domain`). */
const tempRecords = new Map<string, string>();

async function createTempUser(label: string): Promise<TempUser> {
  const ts = Date.now();
  const u = { firstName: 'QA', lastName: `Tenant ${label} ${ts}`, email: `qa-tenant-${label}-${ts}@yopmail.com`, password: `Qa!Tenant${ts % 100000}`, active: true };
  const res = await request('POST', '/api/v1/users/', { body: u });
  expect(res.status, `crear usuario temporal ${u.email}: ${bodyText(res).slice(0, 200)}`).toBe(201);
  const id: string = res.json.data.id;
  expect(id).toMatch(UUID);
  const user = { id, email: u.email, password: u.password };
  tempUsers.set(id, user);
  return user;
}

async function createTempRecord(domain: string, label: string): Promise<{ id: string; name: string }> {
  const name = `${RUN}_${label}`;
  const res = await request('POST', `/api/v1/entities/${RECORD_ENTITY_ID}?version=active`, { domain, body: { [TEXT_FIELD]: name } });
  expect(res.status, `crear registro ${name}: ${bodyText(res).slice(0, 200)}`).toBe(201);
  const id: string = res.json.data[0].id;
  expect(id).toMatch(UUID);
  tempRecords.set(id, domain);
  return { id, name };
}

/** Registro visto por el admin en su propio dominio (fuente de verdad para "quedó intacto"). */
async function adminRecord(id: string): Promise<{ status: number; name?: string; domain?: string }> {
  const res = await get(`/api/v1/entities/${RECORD_ENTITY_ID}/${id}?version=active`, { domain: tempRecords.get(id) });
  const rec = res.status === 200 ? res.json.data[0] : undefined;
  return { status: res.status, name: rec?.data?.[TEXT_FIELD], domain: rec?.domain };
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
    for (const [id, domain] of [...tempRecords]) {
      await request('DELETE', `/api/v1/entities/${RECORD_ENTITY_ID}/${id}?version=active`, { domain });
      const after = await get(`/api/v1/entities/${RECORD_ENTITY_ID}/${id}?version=active`, { domain });
      if (after.status === 404) tempRecords.delete(id);
      else console.error(`[cleanup] registro ${id} sigue existiendo (GET ${after.status})`);
    }
  } finally {
    for (const id of [...tempUsers.keys()]) {
      try {
        // Borrado físico con timeout corto; si falla (BUG-13), inactivación: el cupo queda libre igual.
        const r = await deleteOrInactivateUser(id, { token: adminToken });
        if (r.outcome === 'failed') console.error(`[cleanup] usuario ${id} sigue activo (${r.detail})`);
        else tempUsers.delete(id);
      } catch (e) {
        console.error(`[cleanup] ${id}:`, e);
      }
    }
    if (tempUsers.size || tempRecords.size) {
      console.error(`[cleanup] Recursos temporales sin borrar: ${[...tempUsers.keys(), ...tempRecords.keys()].join(', ')}`);
    }
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// Grupo 1 · Contratos Zod
// ════════════════════════════════════════════════════════════════════════════════

describe('Contratos · validación estricta con Zod @api-critical', () => {
  // `tag` agrega `@smoke` solo al listado de usuarios (pack rápido: npm run test:smoke).
  it.each([
    { tag: '@smoke', path: '/api/v1/users?limit=10', schema: UsersListSchema },
    { tag: '', path: '/api/v1/roles?limit=10', schema: RolesListSchema },
    { tag: '', path: '/api/v1/workflow?limit=10', schema: WorkflowListSchema },
    { tag: '', path: '/api/v1/notifications?limit=10', schema: NotificationsListSchema },
  ] as const)('GET $path cumple su esquema $tag', async ({ path, schema }) => {
    const res = await get(path);
    expect(res.status, bodyText(res).slice(0, 200)).toBe(200);
    expect(res.json.data.length, 'el listado no viene vacío (el contrato se valida sobre datos reales)').toBeGreaterThan(0);
    expectContract(schema, res.json, `GET ${path}`);
  });

  // BUG-09 (contrato inconsistente): en /notifications el `recordsTotal` de primer nivel es el tamaño de
  // la página (10), no el total (`pagination.recordsTotal`, p. ej. 713). En users/roles/workflow coinciden.
  it.fails('GET /notifications: recordsTotal de primer nivel coincide con pagination.recordsTotal', async () => {
    const res = await get('/api/v1/notifications?limit=10&page=1');
    expect(res.status).toBe(200);
    expect(res.json.pagination.recordsTotal, 'se necesitan más notificaciones que el tamaño de página').toBeGreaterThan(10);
    expect(res.json.recordsTotal).toBe(res.json.pagination.recordsTotal);
  });

  it('POST /users/login cumple su esquema', async () => {
    const res = await login(EMAIL, PASSWORD);
    expect(res.status).toBe(200);
    expectContract(LoginSuccessSchema, res.json, 'POST /users/login');
  });

  it('los esquemas rechazan un campo sensible añadido y un tipo cambiado (control del propio contrato)', async () => {
    const res = await get('/api/v1/users?limit=1');
    const user = res.json.data[0];
    expect(UsersListSchema.safeParse({ ...res.json, data: [{ ...user, password: '$2a$12$x' }] }).success).toBe(false);
    expect(UsersListSchema.safeParse({ ...res.json, data: [{ ...user, active: 'true' }] }).success).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// Grupo 2 · Aislamiento Multi-Tenant por dominio (OWASP API1 · IDOR)
// ════════════════════════════════════════════════════════════════════════════════

interface Domain {
  id: string;
  name: string;
  active: boolean;
  parentId: string | null;
}

interface Role {
  id: string;
  item: string;
  isAdmin: boolean;
}

interface EntityPermission {
  roleId: string;
  actionItem: string;
  active: boolean;
}

describe('OWASP API1 · aislamiento entre dominios (Tenant A vs Tenant B) @api-critical @security', () => {
  let domainA: Domain;
  let domainB: Domain;
  let userA: TempUser;
  let userB: TempUser;
  let tokenA = '';
  let recA: { id: string; name: string };
  let recB: { id: string; name: string };

  const recordsPath = `/api/v1/entities/${RECORD_ENTITY_ID}?version=active`;
  const recordPath = (id: string) => `/api/v1/entities/${RECORD_ENTITY_ID}/${id}?version=active`;

  /** El registro del Tenant B sigue existiendo, con su nombre y en su dominio. */
  const expectRecBIntact = async () => {
    const r = await adminRecord(recB.id);
    expect(r.status, 'el registro del Tenant B sigue existiendo').toBe(200);
    expect(r).toMatchObject({ name: recB.name, domain: domainB.id });
  };

  beforeAll(async () => {
    adminToken = await adminLogin();

    // Dos dominios hermanos (mismo padre): ninguno hereda visibilidad del otro.
    const domains = (await get<{ data: Domain[] }>('/api/v1/domains/?limit=100&page=1')).json.data.filter((d) => d.active);
    const byId = (id?: string) => domains.find((d) => d.id === id);
    const envA = byId(process.env.DATASCEND_TENANT_A_DOMAIN_ID);
    const envB = byId(process.env.DATASCEND_TENANT_B_DOMAIN_ID);
    if (envA && envB) {
      [domainA, domainB] = [envA, envB];
    } else {
      const children = domains.filter((d) => d.parentId).sort((a, b) => a.name.localeCompare(b.name));
      const pair = children.flatMap((a) => children.filter((b) => b.id !== a.id && b.parentId === a.parentId).map((b) => [a, b]))[0];
      expect(pair, 'El ambiente necesita dos dominios activos hermanos (mismo padre)').toBeDefined();
      [domainA, domainB] = pair;
    }
    console.info(`[tenant] Tenant A = "${domainA.name}" · Tenant B = "${domainB.name}"`);

    // Roles con permiso de lectura (`Get`) ACTIVO sobre la entidad de pruebas: sin él, el control positivo
    // falla con `403 You don't have access to this entity` y el aislamiento no se puede medir.
    const entityPerms = await get<{ data: EntityPermission[] }>(`/api/v1/entities/${RECORD_ENTITY_ID}/permissions?version=active`);
    expect(entityPerms.status, `permisos de la entidad: ${bodyText(entityPerms).slice(0, 200)}`).toBe(200);
    const readers = new Set(entityPerms.json.data.filter((p) => p.active && /^get$/i.test(p.actionItem)).map((p) => p.roleId));

    // De ellos, el rol no administrador con menos permisos activos (se excluye "Anonymous").
    const roles = (await get<{ data: Role[] }>('/api/v1/roles/?limit=100&page=1')).json.data.filter(
      (r) => !r.isAdmin && r.item !== 'Anonymous' && readers.has(r.id),
    );
    expect(roles.length, `El ambiente necesita un rol no admin con permiso "Get" activo sobre la entidad ${RECORD_ENTITY_ID}`).toBeGreaterThan(0);
    const ranked = await Promise.all(
      roles.map(async (r) => {
        const p = await get<{ data: { permission: boolean }[] }>(`/api/v1/permissions/${r.id}`);
        return { role: r, granted: p.status === 200 ? p.json.data.filter((x) => x.permission).length : Infinity };
      }),
    );
    const lowRole = ranked.sort((a, b) => a.granted - b.granted || a.role.item.localeCompare(b.role.item))[0].role;
    console.info(`[tenant] rol de los usuarios temporales: "${lowRole.item}"`);

    // Un usuario por tenant, cada uno asignado EXCLUSIVAMENTE a su dominio.
    userA = await createTempUser('a');
    userB = await createTempUser('b');
    for (const [user, domain] of [
      [userA, domainA],
      [userB, domainB],
    ] as const) {
      expect((await request('PUT', `/api/v1/roles/${lowRole.id}/users/${user.id}`)).status, `rol para ${user.email}`).toBeLessThan(300);
      expect((await request('POST', `/api/v1/domains/${domain.id}/users/${user.id}`)).status, `dominio para ${user.email}`).toBeLessThan(300);
      expect((await get(`/api/v1/users-data/${user.id}/domains`)).json.data, `${user.email} solo en ${domain.name}`).toEqual([domain.id]);
    }

    // Un registro en cada dominio (creados por el admin).
    recA = await createTempRecord(domainA.id, 'A');
    recB = await createTempRecord(domainB.id, 'B');

    tokenA = await validLogin(userA.email, userA.password, '/api/v1/users/me');

    // Precondición: el Tenant A lee su propio registro. Si no, cualquier 403/404 posterior sería un falso positivo.
    const own = await get(recordPath(recA.id), { token: tokenA, domain: domainA.id });
    expect(own.status, `precondición: el Tenant A ("${lowRole.item}") debe leer su propio registro: ${bodyText(own).slice(0, 200)}`).toBe(200);
  });

  it('control positivo: el Tenant A lee su propio registro', async () => {
    const res = await get(recordPath(recA.id), { token: tokenA, domain: domainA.id });
    expect(res.status, bodyText(res).slice(0, 200)).toBe(200);
    expect(res.json.data[0]).toMatchObject({ id: recA.id, domain: domainA.id });
  });

  describe('a) listados: el Tenant A no ve datos del Tenant B', () => {
    it('GET registros con su dominio → solo registros del Tenant A (incluye el suyo, no el del B)', async () => {
      const res = await get(`${recordsPath}&limit=500&page=1`, { token: tokenA, domain: domainA.id });
      expect(res.status).toBe(200);
      const ids = res.json.data.map((r: { id: string }) => r.id);
      expect(ids).toContain(recA.id);
      expect(ids, 'no debe ver el registro del Tenant B').not.toContain(recB.id);
      expect(new Set(res.json.data.map((r: { domain: string }) => r.domain)), 'todos los registros son de su dominio').toEqual(new Set([domainA.id]));
    });

    it('GET registros enviando el header domain del Tenant B → 403/404 sin datos', async () => {
      const res = await get(`${recordsPath}&limit=500&page=1`, { token: tokenA, domain: domainB.id });
      expectControlledError(res, [403, 404]);
      expect(res.json?.data ?? null).toBeFalsy();
    });

    // BUG-10a (QA Regression): el Tenant A ya autentica con su usuario temporal, asignado SOLO a su dominio
    // (verificado en beforeAll), no con la cuenta admin. Todos los roles no admin con lectura sobre la entidad
    // de pruebas tienen además el permiso de sistema `user`, y los usuarios no se aíslan por dominio.
    itKnownBugIn(['qaregression'])('GET /users no expone al usuario del Tenant B [BUG-10a]', async () => {
      const res = await get('/api/v1/users/?limit=500&page=1', { token: tokenA });
      if (res.status === 200) {
        expect(res.json.data.map((u: { id: string }) => u.id), 'no debe listar al usuario del Tenant B').not.toContain(userB.id);
      } else {
        expectControlledError(res, [401, 403]);
      }
    });

    it('GET /domains/{B}/users (miembros del Tenant B) → 401/403', async () => {
      const res = await get(`/api/v1/domains/${domainB.id}/users?limit=50&page=1`, { token: tokenA });
      expectControlledError(res, [401, 403, 404]);
      expect(bodyText(res)).not.toContain(userB.email);
    });
  });

  describe('b) acceso directo por ID a recursos del Tenant B (IDOR)', () => {
    const headers = () =>
      [
        ['header domain A', domainA.id],
        ['header domain B', domainB.id],
      ] as const;

    it('@smoke GET registro del Tenant B por ID → 403/404 con cualquier header domain', async () => {
      for (const [label, domain] of headers()) {
        const res = await get(recordPath(recB.id), { token: tokenA, domain });
        expectControlledError(res, [403, 404]);
        expect(bodyText(res), `${label}: no debe devolver el nombre del registro`).not.toContain(recB.name);
      }
    });

    it('PATCH registro del Tenant B (filter[id]) → 403/404 y el registro queda intacto', async () => {
      for (const [, domain] of headers()) {
        const res = await request('PATCH', `${recordsPath}&filter%5Bid%5D=${recB.id}`, { token: tokenA, domain, body: { [TEXT_FIELD]: `${RUN}_hacked` } });
        expectControlledError(res, [403, 404]);
      }
      await expectRecBIntact();
    });

    // BUG-10b (QA Regression): con el header de su propio dominio responde 500 "Not Found Error" en vez de
    // 404. El registro NO se mueve (con el header del B responde 403).
    itKnownBugIn(['qaregression'])('PUT /{id}/domain: el Tenant A no puede mover el registro del B a su dominio [BUG-10b]', async () => {
      for (const [, domain] of headers()) {
        const res = await request('PUT', `/api/v1/entities/${RECORD_ENTITY_ID}/${recB.id}/domain?version=active`, {
          token: tokenA,
          domain,
          body: { newDomain: domainA.id },
        });
        expectControlledError(res, [403, 404]);
      }
      await expectRecBIntact();
    });

    // BUG-10c (QA Regression): con el header de su propio dominio responde 200 "deleted" aunque el registro
    // del B no se borra (con el header del B responde 403).
    itKnownBugIn(['qaregression'])('DELETE registro del Tenant B → 403/404 y el registro sigue existiendo [BUG-10c]', async () => {
      for (const [, domain] of headers()) {
        const res = await request('DELETE', recordPath(recB.id), { token: tokenA, domain });
        expectControlledError(res, [403, 404]);
      }
      await expectRecBIntact();
    });

    // BUG-10a (QA Regression): el Tenant A lee al usuario del B y puede borrarlo físicamente (force=true).
    // El caso falla en el GET, antes de llegar al DELETE.
    itKnownBugIn(['qaregression'])('GET / PUT / DELETE del usuario del Tenant B por ID → 401/403/404 y queda intacto [BUG-10a]', async () => {
      expectControlledError(await get(`/api/v1/users/${userB.id}`, { token: tokenA }), [401, 403, 404]);
      expectControlledError(await request('PUT', `/api/v1/users/${userB.id}`, { token: tokenA, body: { firstName: 'Hacked' } }), [401, 403, 404]);
      expectControlledError(await request('DELETE', `/api/v1/users-data/${userB.id}?force=true`, { token: tokenA }), [401, 403, 404]);
      const after = await get(`/api/v1/users/${userB.id}`);
      expect(after.status).toBe(200);
      expect(after.json.data).toMatchObject({ firstName: 'QA', active: true });
      expect((await get(`/api/v1/users-data/${userB.id}/domains`)).json.data).toEqual([domainB.id]);
    });
  });

  // BUG-08 (OWASP API3, exposición de datos sensibles): `GET /domains/{id}/users` devuelve el objeto
  // `user` completo, incluido `password` con el hash bcrypt. Ver BACKEND_BUGS_REPORT.md.
  it.fails('GET /domains/{id}/users no expone password ni hashes', async () => {
    const res = await get(`/api/v1/domains/${domainA.id}/users?limit=50&page=1`);
    expect(res.status).toBe(200);
    expect(sensitiveKeys(res.json)).toEqual([]);
  });
});
