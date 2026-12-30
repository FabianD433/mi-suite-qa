/**
 * Integridad de datos y permisos por API (Fase 10, bloques P0 y P2): regresiones de BUG-15 y BUG-16, y los casos
 * TR1002, TR1005, TR1026, TR1355 y TR1401 del Test Run "Regression Test - DatAscend V 1.6.0".
 * TR1182, TR1348 y TR1518 (workflows) están en tests/workflows/workflows-extended.spec.ts.
 *
 * Dos bloques (solo contra qaregression, único ambiente verificado):
 *  - `@api-critical` (cada push): TR1005, TR1401 y TR1002/TR1026. No cambia el esquema: usa registros temporales de
 *    `testEntities().record` dentro del dominio reservado `DOMAIN_NAME`.
 *  - `@studio-schema` (nightly, con `DATASCEND_ALLOW_SCHEMA_CHANGES=true`): TR1355, BUG-15 y BUG-16. Crea y borra dos
 *    entidades. BUG-16 y TR1355 también las necesitan: sobre una entidad real, el primero desactivaría el permiso a todos
 *    los roles y el segundo abriría su lectura al rol Anonymous.
 *
 * SEGURIDAD DE DATOS:
 *  - Registros `qa_api_<ts>_*`, entidades `qa_api_ent_<ts>_*`, roles `qa_api_role_<ts>_*` y un usuario `qa_api_<ts>_*`;
 *    todo se borra y se verifica. Una entidad solo se borra si su `objectName` cumple TEMP_ENTITY.
 *  - Los dominios no se pueden borrar: se reutiliza siempre el mismo (`DOMAIN_NAME`), activo solo durante la corrida.
 *  - TR1355 toca el rol base Anonymous: solo le da Get sobre la entidad temporal y el dominio reservado. Se restaura en
 *    `finally` y `afterAll` compara sus permisos y dominios con los del inicio.
 *  - BUG-15 daña a la entidad víctima. Si se borra enseguida, el backend todavía usa su definición en caché y no queda
 *    nada; si la caché ya se refrescó, la tabla y el objeto de permisos quedan huérfanos y `purge` los recupera.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeTargetEnv, loadEnv, requireEnv, testEntities } from '../support/env';
import { loginWithRetry } from '../support/session';
import { cleanupStaleQaUsers, deleteOrInactivateUser } from '../support/userFixtures';

loadEnv();

const API = `${(process.env.DATASCEND_BASE_URL ?? 'https://qaregression.datascend.net').replace(/\/$/, '')}/api/v1`;
const ACTIVE = 'version=active';
const ALLOW_SCHEMA_CHANGES = process.env.DATASCEND_ALLOW_SCHEMA_CHANGES === 'true';
const RECORD_PREFIX = 'qa_api_';
const stamp = Date.now();
const ENTITY_PREFIX = 'qa_api_ent_';
const TEMP_ENTITY = /^qa_api_ent_(\d{13})_[a-z]+$/;
const ROLE_PREFIX = 'qa_api_role_';
const TEMP_ROLE = /^qa_api_role_(\d{13})_[a-z]+$/;
const DOMAIN_NAME = 'qa_api_domain_integrity';
const UNKNOWN_ID = '00000000-0000-4000-8000-00000000dead';
/** Los restos de otra ejecución solo se borran pasado este tiempo, para no romper una que esté en curso. */
const STALE_MS = 60 * 60_000;
/** BUG-12: el alta de una entidad puede tardar ~125 s. */
const CREATE_TIMEOUT = 180_000;

interface Res<T = any> {
  status: number;
  json: T;
  text: string;
}
interface Entity {
  id: string;
  objectName: string;
}
interface Permission {
  objectItem: string;
  actionItem: string;
  active: boolean;
  allowed: boolean;
}
interface Revision {
  action: string;
  previousPayload: Record<string, unknown> | null;
  changePayload: Record<string, unknown> | null;
}

let token = '';
let domainId = '';

async function call<T = any>(method: string, path: string, body?: unknown, opts: { domain?: string; anonymous?: boolean } = {}): Promise<Res<T>> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(opts.anonymous ? {} : { Authorization: `Bearer ${token}` }),
      ...(opts.domain ? { domain: opts.domain } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(CREATE_TIMEOUT),
  }).catch((e: Error) => {
    throw new Error(`${method} ${path}: ${e.message}`, { cause: e });
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* body no JSON */
  }
  return { status: res.status, json, text };
}

/** Resultado de un borrado en una línea; no lanza, para seguir con el resto de la limpieza. */
const outcome = (request: Promise<Res>): Promise<string> =>
  request.then(
    (r) => `${r.status} ${r.json?.message ?? r.text.slice(0, 80)}`,
    (e: Error) => e.message,
  );

const first = (r: Res) => [r.json?.data].flat()[0];

async function ok<T = any>(what: string, request: Promise<Res<T>>): Promise<Res<T>> {
  const r = await request;
  expect(r.status, `${what}: ${r.text.slice(0, 300)}`).toBeLessThan(300);
  return r;
}

// ── Entidades temporales ────────────────────────────────────────────────────────

const listEntities = async (): Promise<Entity[]> => (await ok('listar entidades', call('GET', `/entities/?${ACTIVE}`))).json.data;
const permissionObjects = async (): Promise<{ id: string; item: string }[]> => (await ok('listar objetos', call('GET', '/roles/objects'))).json.data;

async function createEntity(name: string): Promise<Entity> {
  expect(name, 'nombre de entidad temporal').toMatch(TEMP_ENTITY);
  const field = (n: string, label: string, type: string, editable: boolean) => ({ name: n, label, type, required: true, indexable: true, editable, comments: '', len: 0, size: 0 });
  const r = await call('POST', `/entities/?${ACTIVE}`, {
    object_name: name,
    object_label: name,
    listAs: ['title'],
    fields: [field('id', 'id', 'integer', false), field('title', 'Title', 'string', true)],
  });
  const entity = (await listEntities()).find((e) => e.objectName === name);
  expect(entity, `crear ${name}: ${r.status} ${r.text.slice(0, 200)}`).toBeDefined();
  return entity!;
}

const deleteEntities = (ids: string[]) => call('DELETE', `/entities/?${ACTIVE}&entities=${ids.join(',')}`);

/**
 * Borra las entidades temporales cuyo nombre cumpla `mine`, con sus registros, y recupera los objetos huérfanos que deja
 * BUG-15 (recrear la entidad con el mismo nombre y borrarla elimina la tabla y el objeto). Devuelve lo que no
 * pudo borrar, con el id y la respuesta del DELETE.
 */
async function purge(mine: (name: string) => boolean): Promise<string[]> {
  const temp = (name: string) => TEMP_ENTITY.test(name) && mine(name);
  const left = async () => (await listEntities()).filter((e) => temp(e.objectName));
  const orphans = async () => {
    const alive = new Set((await left()).map((e) => e.objectName));
    return (await permissionObjects()).map((o) => o.item).filter((item) => temp(item) && !alive.has(item));
  };
  // Agrupadas por nombre: si la víctima de BUG-15 ya tomó el de la otra entidad, comparten tabla y solo se pueden borrar
  // juntas (responde 500, pero las borra). Por separado, la segunda queda sin tabla y la API ya no la puede borrar.
  const entities = await left();
  const attempts = new Map<string, string>();
  for (const name of new Set(entities.map((e) => e.objectName))) {
    const group = entities.filter((e) => e.objectName === name);
    const [{ id }] = group;
    const list = await call('GET', `/entities/${id}?${ACTIVE}&limit=100&page=1`, undefined, { domain: domainId });
    for (const r of list.json?.data ?? []) await call('DELETE', `/entities/${id}/${r.id}?${ACTIVE}`, undefined, { domain: domainId });
    attempts.set(name, await outcome(deleteEntities(group.map((e) => e.id))));
  }
  for (const name of await orphans()) attempts.set(name, await outcome(createEntity(name).then((e) => deleteEntities([e.id]))));
  const why = (name: string) => `DELETE → ${attempts.get(name) ?? 'sin intentar'}`;
  return [
    ...(await left()).map((e) => `entidad ${e.objectName} (${e.id}; ${why(e.objectName)})`),
    ...(await orphans()).map((o) => `objeto de permisos ${o} (${why(o)})`),
  ];
}

// ── Roles y permisos ────────────────────────────────────────────────────────────

/** Roles por borrar: id → nombre. */
const roles = new Map<string, string>();

async function createRole(label: string): Promise<string> {
  const item = `${ROLE_PREFIX}${stamp}_${label}`;
  const r = await ok('crear rol', call('POST', '/roles/', { item, description: 'Temporal de la suite QA', dashboardCustomQuery: '' }));
  roles.set(first(r).id, item);
  return first(r).id;
}

const permissionsOf = async (roleId: string): Promise<Permission[]> => (await ok('permisos del rol', call('GET', `/permissions/all/${roleId}`))).json.data;
const roleDomains = async (roleId: string): Promise<string[]> => ((await ok('dominios del rol', call('GET', `/roles/${roleId}/domains/`))).json.data ?? []).map((d: { id: string }) => d.id);

/** Permiso Get de un rol sobre la entidad temporal, como lo guarda `POST /data-studio/{roleId}/permission`. */
class GetPermission {
  private constructor(
    private readonly entity: Entity,
    private readonly actionId: string,
    private readonly objectId: string,
  ) {}

  static async of(entity: Entity): Promise<GetPermission> {
    const action = (await ok('acciones', call('GET', '/roles/actions'))).json.data.find((a: { item: string }) => a.item === 'Get');
    const object = (await permissionObjects()).find((o) => o.item === entity.objectName);
    expect([action?.id, object?.id], 'acción Get y objeto de la entidad temporal').toEqual([expect.any(String), expect.any(String)]);
    return new GetPermission(entity, action.id, object!.id);
  }

  set = (roleId: string, active: boolean, allowed: boolean) =>
    call('POST', `/data-studio/${roleId}/permission`, { permissions: [{ actionId: this.actionId, objectId: this.objectId, active, allowed }] });

  /** `active/allowed`, o `ninguno`. */
  async read(roleId: string): Promise<string> {
    const p = (await permissionsOf(roleId)).find((x) => x.objectItem === this.entity.objectName && x.actionItem === 'Get');
    return p ? `${p.active}/${p.allowed}` : 'ninguno';
  }
}

// ── Registros (siempre en el dominio reservado) ─────────────────────────────────

const inDomain = (method: string, path: string, body?: unknown, anonymous = false) => call(method, `/entities/${path}`, body, { domain: domainId, anonymous });
const createRecord = (entityId: string, data: Record<string, unknown>, anonymous = false) => inDomain('POST', `${entityId}?${ACTIVE}`, data, anonymous);
const readRecord = (entityId: string, id: string, anonymous = false) => inDomain('GET', `${entityId}/${id}?${ACTIVE}`, undefined, anonymous);
const listRecords = (entityId: string) => inDomain('GET', `${entityId}?${ACTIVE}&limit=50&page=1`);
const deleteRecord = (entityId: string, id: string) => inDomain('DELETE', `${entityId}/${id}?${ACTIVE}`);

const revisionsOf = async (recordId: string): Promise<Revision[]> =>
  (await ok('revisiones', call('GET', `/revisions?limit=50&page=1&recordIds=${recordId}`))).json.data.filter((r: { recordId: string }) => r.recordId === recordId);

const setDomainActive = (active: boolean) => ok(`dominio active=${active}`, call('PUT', `/domains/${domainId}/activation`, { active }));

// ════════════════════════════════════════════════════════════════════════════════

describe.skipIf(activeTargetEnv() !== 'qaregression')('Integridad de datos y permisos', () => {
  let userId = '';
  const errors: string[] = [];
  const attempt = async (what: string, fn: () => Promise<unknown>) => fn().catch((e: Error) => errors.push(`${what}: ${e.message.replace(/\s+/g, ' ')}`));
  /** En una sola línea: el reporter de CI solo conserva la primera del mensaje. */
  const failIfDirty = () => {
    if (errors.length) throw new Error(`Limpieza incompleta: ${errors.splice(0).join(' · ')}`);
  };
  const dropRoles = async () => {
    for (const [id, item] of roles) {
      await attempt(`rol ${item} (${id})`, async () => {
        const deleted = await outcome(call('DELETE', `/roles/${id}`));
        const { status } = await call('GET', `/roles/${id}`);
        if (status !== 404) throw new Error(`sigue existiendo (GET ${status}; DELETE → ${deleted})`);
        roles.delete(id);
      });
    }
  };
  const stale = (name: string, pattern: RegExp) => stamp - Number(name.match(pattern)?.[1] ?? Infinity) > STALE_MS;

  beforeAll(async () => {
    token = await loginWithRetry(requireEnv('DATASCEND_EMAIL'), requireEnv('DATASCEND_PASSWORD'));

    const byName = `key=name&operator=eq&value=${DOMAIN_NAME}&condition=AND&open_parens=0&close_parens=0`;
    const inactive = 'key=active&operator=eq&value=false&condition=AND&open_parens=0&close_parens=0';
    for (const query of [byName, `${byName}&${inactive}`]) {
      domainId ||= (await ok('buscar dominio', call('GET', `/domains?page=1&limit=10&${query}`))).json.data.find((d: { name: string }) => d.name === DOMAIN_NAME)?.id ?? '';
    }
    if (!domainId) {
      const body = { domain: { name: DOMAIN_NAME, description: 'Dominio fijo de tests/APIs/data-integrity.api.spec.ts (no usar)' } };
      domainId = first(await ok('crear dominio', call('POST', '/domains/', body))).id;
    }
    await setDomainActive(true);

    // Restos de ejecuciones interrumpidas.
    const allRoles = (await ok('listar roles', call('GET', '/roles/?limit=500&page=1'))).json.data as { id: string; item: string }[];
    for (const r of allRoles) if (stale(r.item, TEMP_ROLE)) await call('DELETE', `/roles/${r.id}`);
    await cleanupStaleQaUsers({ token });
  }, 120_000);

  afterAll(async () => {
    if (!token) return;
    if (userId) {
      await attempt(`usuario ${userId}`, async () => {
        const r = await deleteOrInactivateUser(userId, { token });
        if (r.outcome === 'failed') throw new Error(`ni borrado ni inactivado (${r.detail})`);
      });
    }
    await dropRoles();
    await attempt(`dominio ${DOMAIN_NAME}`, async () => {
      if (domainId) await setDomainActive(false);
    });
    failIfDirty();
  }, 120_000);

  describe('Sin cambios de esquema @api-critical', () => {
    const ENTITY = testEntities().record;
    const recordData = (title: string) => ({ [ENTITY.textField]: title, [ENTITY.statusField]: 'Backlog' });
    const addRecord = async (title: string): Promise<string> => first(await ok('crear registro', createRecord(ENTITY.id, recordData(title)))).id;
    /** Borra los registros de la suite en el dominio reservado y devuelve los que queden en él. */
    const purgeRecords = async (): Promise<string[]> => {
      const list = async (): Promise<{ id: string; data: Record<string, unknown> }[]> => (await ok('listar registros', listRecords(ENTITY.id))).json.data;
      for (const r of await list()) if (String(r.data[ENTITY.textField]).startsWith(RECORD_PREFIX)) await deleteRecord(ENTITY.id, r.id);
      return (await list()).map((r) => r.id);
    };

    beforeAll(async () => {
      expect(await purgeRecords(), 'el dominio reservado empieza vacío').toEqual([]);
    });

    afterAll(async () => {
      if (!domainId) return;
      await attempt('registros', async () => {
        await setDomainActive(true);
        const left = await purgeRecords();
        if (left.length) throw new Error(`quedan en ${DOMAIN_NAME}: ${left.join(', ')}`);
      });
      failIfDirty();
    });

    it('TR1401 – crear, editar y borrar un registro genera sus revisiones "create", "update" y "delete"', async () => {
      const title = `qa_api_${stamp}_rev`;
      const id = await addRecord(title);
      await ok('editar', inDomain('PATCH', `${ENTITY.id}?${ACTIVE}&filter%5Bid%5D=${id}`, { [ENTITY.textField]: `${title}_edit` }));
      await ok('borrar', deleteRecord(ENTITY.id, id));

      const revisions = await revisionsOf(id);
      expect(revisions.map((r) => r.action).sort()).toEqual(['create', 'delete', 'update']);
      const update = revisions.find((r) => r.action === 'update')!;
      expect(JSON.stringify(update.changePayload), 'valor nuevo').toContain(`${title}_edit`);
      expect(JSON.stringify(update.previousPayload), 'valor anterior').toContain(title);
    });

    it('TR1002 / TR1026 – un dominio inactivo no muestra sus registros ni admite altas; al reactivarlo vuelven', async () => {
      const id = await addRecord(`qa_api_${stamp}_dom`);
      const list = () => listRecords(ENTITY.id);
      const ids = (r: Res) => r.json.data.map((x: { id: string }) => x.id);
      expect(ids(await ok('listar', list())), 'control: dominio activo').toEqual([id]);

      await setDomainActive(false);
      try {
        const create = await createRecord(ENTITY.id, recordData(`qa_api_${stamp}_blocked`));
        for (const [what, r] of [['listar', await list()], ['leer', await readRecord(ENTITY.id, id)], ['crear', create]] as const) {
          expect([r.status, r.json?.message], what).toEqual([403, 'Domain is inactive']);
          expect(r.text, `${what}: sin datos`).not.toContain(id);
        }
      } finally {
        await setDomainActive(true);
      }
      expect(ids(await ok('listar', list())), 'vuelve el registro y no se creó otro').toEqual([id]);
      await ok('borrar', deleteRecord(ENTITY.id, id));
    });

    it('TR1005 – no se puede borrar un rol con usuarios; al quitarlos, sí', async () => {
      const roleId = await createRole('assigned');
      const user = await ok('crear usuario', call('POST', '/users/', { firstName: 'QA', lastName: 'TR1005', email: `qa_api_${stamp}_tr1005@yopmail.com`, password: `Qa!${stamp % 100000}xZ`, active: true }));
      userId = first(user).id;
      await ok('asignar', call('PUT', `/roles/${roleId}/users/${userId}`, {}));

      const blocked = await call('DELETE', `/roles/${roleId}`);
      expect([blocked.status, blocked.json?.message]).toEqual([403, 'Cannot delete a role with user assigned.']);
      expect((await call('GET', `/roles/${roleId}`)).status, 'el rol sigue').toBe(200);
      const assigned = await ok('roles del usuario', call('GET', `/users-data/${userId}/roles`));
      expect(assigned.json.data.map((r: { id: string }) => r.id), 'la asignación sigue').toEqual([roleId]);

      await ok('desasignar', call('DELETE', `/roles/${roleId}/users/${userId}`));
      await ok('borrar rol', call('DELETE', `/roles/${roleId}`));
      expect((await call('GET', `/roles/${roleId}`)).status).toBe(404);
      roles.delete(roleId);
    });
  });

  describe.skipIf(!ALLOW_SCHEMA_CHANGES)('Con entidades temporales @studio-schema', () => {
    /** Entidad temporal de todos los casos; en BUG-15 es la de la URL, que no sufre daño. */
    let entity: Entity;
    let getPermission: GetPermission;
    let anonymousId = '';
    let anonymousBefore: { permissions: string[]; domains: string[] };

    const anonymousState = async () => ({
      permissions: (await permissionsOf(anonymousId))
        .filter((p) => !p.objectItem.startsWith(ENTITY_PREFIX))
        .map((p) => `${p.objectItem}|${p.actionItem}|${p.active}|${p.allowed}`)
        .sort(),
      domains: (await roleDomains(anonymousId)).filter((id) => id !== domainId).sort(),
    });

    beforeAll(async () => {
      const allRoles = (await ok('listar roles', call('GET', '/roles/?limit=500&page=1'))).json.data as { id: string; isAnonymous: boolean | null }[];
      anonymousId = allRoles.find((r) => r.isAnonymous)?.id ?? '';
      expect(anonymousId, 'rol Anonymous').not.toBe('');
      // Restos de ejecuciones interrumpidas.
      if ((await roleDomains(anonymousId)).includes(domainId)) await ok('quitar dominio a Anonymous', call('DELETE', `/roles/${anonymousId}/domains/${domainId}`));
      expect(await purge((name) => stale(name, TEMP_ENTITY)), 'restos de otra ejecución').toEqual([]);

      anonymousBefore = await anonymousState();
      entity = await createEntity(`${ENTITY_PREFIX}${stamp}_main`);
      getPermission = await GetPermission.of(entity);
    }, 400_000);

    afterAll(async () => {
      await dropRoles();
      await attempt('entidades', async () => {
        const left = await purge((name) => name.startsWith(`${ENTITY_PREFIX}${stamp}_`));
        if (left.length) throw new Error(`sin borrar: ${left.join(', ')}`);
      });
      if (anonymousBefore) {
        await attempt('Anonymous', async () => {
          if ((await roleDomains(anonymousId)).includes(domainId)) await ok('quitar dominio', call('DELETE', `/roles/${anonymousId}/domains/${domainId}`));
          expect(await anonymousState()).toEqual(anonymousBefore);
          expect((await permissionsOf(anonymousId)).filter((p) => p.objectItem.startsWith(`${ENTITY_PREFIX}${stamp}_`))).toEqual([]);
        });
      }
      failIfDirty();
    }, 400_000);

    it('TR1355 – sin sesión solo se lee la entidad mientras el rol Anonymous tiene Get, y nunca se puede crear', async () => {
      const id = first(await ok('crear registro', createRecord(entity.id, { title: `qa_api_${stamp}_anon` }))).id;
      try {
        // Además del permiso, el rol necesita el dominio asignado.
        await ok('dominio a Anonymous', call('PUT', `/roles/${anonymousId}/domains/${domainId}`, {}));
        expect((await readRecord(entity.id, id, true)).status, 'sin permiso').toBe(403);

        await ok('dar Get', getPermission.set(anonymousId, true, true));
        const read = await readRecord(entity.id, id, true);
        expect(read.status, read.text.slice(0, 200)).toBe(200);
        expect(first(read)).toMatchObject({ id, data: { title: `qa_api_${stamp}_anon` } });
        expect((await createRecord(entity.id, { title: `qa_api_${stamp}_x` }, true)).status, 'crear').toBe(403);
      } finally {
        // Se intentan las dos restauraciones aunque una falle; `afterAll` comprueba el estado final.
        const restored = await Promise.allSettled([getPermission.set(anonymousId, true, false), call('DELETE', `/roles/${anonymousId}/domains/${domainId}`)]);
        expect(restored.map((r) => (r.status === 'fulfilled' ? r.value.status : r.reason)), 'restaurar Anonymous').toEqual([200, 200]);
      }
      expect((await readRecord(entity.id, id, true)).status, 'tras restaurar').toBe(403);
      expect(await anonymousState()).toEqual(anonymousBefore);
    });

    /**
     * BUG-16 (tests/APIs/BACKEND_BUGS_REPORT.md; 2026-12-29): `active` se guarda en una fila que comparten todos los roles.
     * Enviar `active: false` para el rol A desactiva el permiso también en B, y con un rol inexistente responde 500 pero lo
     * guarda igual. Las peticiones se hacen en `beforeAll` para que un fallo de preparación no cuente como "expected fail".
     * Al corregirse, los `it.fails` fallarán: cambiarlos por `it`.
     */
    describe('BUG-16 · "active: false" en un rol', () => {
      interface State {
        a: string;
        b: string;
      }
      const seen = {} as Record<'before' | 'afterRoleA' | 'afterUnknownRole' | 'restored', State>;
      const status = {} as Record<'roleA' | 'unknownRole', number>;

      beforeAll(async () => {
        const [a, b] = [await createRole('a'), await createRole('b')];
        const read = async (): Promise<State> => ({ a: await getPermission.read(a), b: await getPermission.read(b) });
        const restore = async () => {
          for (const id of [a, b]) await ok('restaurar active:true', getPermission.set(id, true, true));
        };
        await restore();
        seen.before = await read();
        try {
          status.roleA = (await getPermission.set(a, false, true)).status;
          seen.afterRoleA = await read();
          await restore();
          status.unknownRole = (await getPermission.set(UNKNOWN_ID, false, true)).status;
          seen.afterUnknownRole = await read();
        } finally {
          await restore();
          seen.restored = await read();
        }
      });

      it('control: A y B empiezan con Get, el cambio llega al rol A y todo queda restaurado con active: true', () => {
        const granted = { a: 'true/true', b: 'true/true' };
        expect(seen.before).toEqual(granted);
        expect([status.roleA, seen.afterRoleA.a]).toEqual([200, 'false/true']);
        expect(seen.restored).toEqual(granted);
      });

      it.fails('BUG-16a – desactivar el permiso en el rol A no lo cambia en el rol B', () => {
        expect(seen.afterRoleA.b).toBe('true/true');
      });

      it.fails('BUG-16b – con un rol inexistente no se guarda nada (hoy: 500 y el permiso queda desactivado en A y B)', () => {
        expect(seen.afterUnknownRole).toEqual({ a: 'true/true', b: 'true/true' });
      });
    });

    /**
     * BUG-15 (tests/APIs/BACKEND_BUGS_REPORT.md; 2026-12-29): `PUT /entities/{id}` acepta otro id en `properties.id` y
     * sobrescribe esa entidad con la definición de la entidad de la URL. El listado sigue mostrando la definición anterior
     * hasta que se refresca la caché, así que el daño se comprueba en `/revisions`. La víctima es una entidad temporal vacía
     * y se borra en el mismo `beforeAll`. Al corregirse, los `it.fails` fallarán: cambiarlos por `it`.
     */
    describe('BUG-15 · PUT /entities/{id} con el id de otra entidad en `properties.id`', () => {
      let status = 0;
      let victim: Entity;
      let victimCreated: Revision[] = [];
      let victimUpdates: Revision[] = [];
      let sourceUpdates: Revision[] = [];

      beforeAll(async () => {
        const updates = async (id: string) => (await revisionsOf(id)).filter((r) => r.action === 'update' && r.changePayload?.objectName !== undefined);
        victim = await createEntity(`${ENTITY_PREFIX}${stamp}_victim`);
        try {
          victimCreated = (await revisionsOf(victim.id)).filter((r) => r.action === 'create');
          status = (await call('PUT', `/entities/${entity.id}?${ACTIVE}`, { properties: { id: victim.id, objectLabel: `${victim.objectName}_x` } })).status;
          [victimUpdates, sourceUpdates] = [await updates(victim.id), await updates(entity.id)];
        } finally {
          // Sin esperar: ver SEGURIDAD DE DATOS. Si queda algo, `purge` lo recupera en el `afterAll`.
          await deleteEntities([victim.id]);
        }
      }, 400_000);

      it('control: /revisions registra el alta de la víctima y la entidad de la URL no cambia de nombre', () => {
        expect(victimCreated.map((r) => r.changePayload?.objectName)).toEqual([victim.objectName]);
        expect(sourceUpdates.map((r) => r.changePayload?.objectName).filter((name) => name !== entity.objectName)).toEqual([]);
      });

      it.fails('BUG-15a – responde 400 porque los ids no coinciden (hoy: 200)', () => {
        expect(status).toBe(400);
      });

      it.fails('BUG-15b – /revisions no muestra ningún cambio en la víctima (hoy: toma el objectName de la otra entidad)', () => {
        expect(victimUpdates.map((r) => [r.previousPayload?.objectName, r.changePayload?.objectName])).toEqual([]);
      });
    });
  });
});
