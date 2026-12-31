/**
 * DatAscend (QA Regression) – Workflows por API (Fases 11A y 11B): nodos, disparadores, permisos y borrado de entidades.
 *
 * Casos del Test Run "Regression Test - DatAscend V 1.6.0":
 *  - 11A: TR1274, TR1277, TR1281, TR1282, TR1302, TR1304, TR1347, TR1372 y TR1373.
 *  - 11B: TR1374, TR1460, TR1467, TR1485, TR1486, TR1515, TR1516, TR1517 y TR1542.
 *  - Brechas de prioridad alta del Gap Analysis: TR1290.
 * Solo nightly: no llevan `@core` ni `@api-critical`. TR1274, TR1281, TR1282 y TR1542 crean entidades temporales y llevan
 * `@studio-schema` (necesitan `DATASCEND_ALLOW_SCHEMA_CHANGES=true`). El ciclo de vida, "Run As User" y Role Manager con ids
 * inexistentes están en tests/workflows/workflows-extended.spec.ts.
 *
 * Los casos manuales son de UI. Aquí se comprueba lo que hay detrás: la respuesta, `GET /workflow/history/{executionId}` y
 * los registros. No se cubre lo que solo hace el navegador:
 *  - TR1302: el desplegable de zonas horarias (UTC primero) y el `startDate` que arma el editor. Aquí se envía ese payload.
 *  - TR1304: el mensaje en línea y que el editor no envíe la petición. Aquí se comprueba que el backend también la rechaza.
 *  - TR1485: el buscador del selector. Aquí se comprueba el catálogo que lo llena.
 *  - TR1542: que el formulario aplique las acciones (rellenar, bloquear, ocultar, impedir el guardado). Aquí se comprueban las
 *    acciones que devuelve `POST /workflow/field-change`, la petición del formulario. Esas ejecuciones no dejan historial.
 *  - TR1290: el panel de Test (rondas, buscador, foco del nodo, ramas resaltadas, Data Inspector). Aquí se comprueba
 *    `POST /workflow/test`, la petición de "Run": el registro de ejecución y que no deje cambios ni historial.
 *
 * SEGURIDAD DE DATOS: los workflows se disparan por un webhook propio (solo rol Administrator), por una hora única o por
 * cambios en un registro o usuario temporal, filtrados por su título o email exacto. Role Manager solo toca roles y usuarios
 * temporales. Todo se llama `qa_e2e_wfn_<ts>_*` y se borra al terminar.
 *
 * Comportamiento verificado (2026-12-30):
 *  - El webhook espera a que termine el workflow y responde `data: { <workflowId>: [<salida del End Node>] }`.
 *  - La respuesta y el historial muestran en camelCase los nombres con guion bajo (`mi_campo` → `miCampo`). Al guardar se usa el
 *    nombre real. TR1274 usa nombres de una palabra.
 *  - `RecordRetrieved` sobre User se dispara al leer `/entities/{User}/{id}`, no `/users/{id}`.
 *  - Una entidad con registros no se puede borrar (400) aunque ningún workflow la use: TR1281 y TR1282 la dejan vacía.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, credentials } from '../support/datascend';
import { activeTargetEnv, testEntities } from '../support/env';
import { loginWithRetry } from '../support/session';
import { cleanupStaleQaUsers, deleteOrInactivateUser } from '../support/userFixtures';

const ALLOW_SCHEMA_CHANGES = process.env.DATASCEND_ALLOW_SCHEMA_CHANGES === 'true';
const { record: SPRINT } = testEntities();
const PREFIX = 'qa_e2e_wfn_';
const stamp = Date.now();
const RUN = `${PREFIX}${stamp}`;
/** Lo de otra ejecución solo se borra pasado este tiempo, para no romper una que esté en curso. */
const STALE_MS = 60 * 60_000;
const mine = (name: unknown): boolean => {
  const ts = Number(String(name).match(new RegExp(`^${PREFIX}(\\d{13})_`))?.[1] ?? NaN);
  return ts === stamp || Date.now() - ts > STALE_MS;
};
const ACTIVE = 'version=active';

type Data = Record<string, unknown>;
interface Res<T = any> {
  status: number;
  json: T;
  text: string;
}
interface WorkflowNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: Data;
}
interface Named {
  id: string;
  name: string;
}
interface NodeLog {
  nodeId: string;
  nodeType: string;
  inputs?: Data;
  outputs?: Data;
  error?: string;
}
/** Detalle de `GET /workflow/history/{id}`. */
interface Execution {
  id: string;
  status: string;
  startTime: string;
  triggerSource: string;
  triggerData: { data: { record: { data: unknown } } };
  executionLog: NodeLog[];
  output: unknown[];
  triggeredBy: { id: string } | null;
  executedAs: { id: string } | null;
}

let token = '';
let domain = '';
let adminId = '';
let adminRole = '';
const temp = { records: [] as { entity: string; id: string }[], users: [] as { id: string; email: string }[] };

// ── API ─────────────────────────────────────────────────────────────────────────

async function call<T = any>(method: string, path: string, body?: unknown, as = token): Promise<Res<T>> {
  const res = await fetch(`${BASE_URL}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${as}`, 'Content-Type': 'application/json', ...(domain ? { domain } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(240_000), // BUG-12: el alta de una entidad puede tardar ~125 s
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

async function ok<T = any>(what: string, request: Promise<Res<T>>): Promise<T> {
  const r = await request;
  expect(r.status, `${what}: ${r.text.slice(0, 300)}`).toBeLessThan(300);
  return r.json;
}
const first = (json: any) => [json.data].flat()[0];

interface Rule {
  id: string;
  condition: { field: string; operator: string; value: string | number; inputType: 'value' | 'input' };
  connector: 'AND' | 'OR';
  open_parens: number;
  close_parens: number;
}
const rule = (connector: 'AND' | 'OR', field: string, operator: string, value: string | number, inputType: 'value' | 'input' = 'value', group: '' | '(' | ')' = ''): Rule => ({
  id: randomUUID(),
  condition: { field, operator, value, inputType },
  connector,
  open_parens: group === '(' ? 1 : 0,
  close_parens: group === ')' ? 1 : 0,
});

/** Registros que devuelve el filtro de la tabla de la entidad. */
async function tableRows(entity: string, rules: Rule[]): Promise<{ id: string; data: Data }[]> {
  const query = rules.map(({ condition: c, connector, open_parens, close_parens }) => `key=${c.field}&operator=${c.operator}&value=${encodeURIComponent(c.value)}&condition=${connector}&open_parens=${open_parens}&close_parens=${close_parens}`).join('&');
  return (await ok('filtrar la tabla', call('GET', `/entities/${entity}?${ACTIVE}&limit=100&page=1&${query}`))).data;
}

async function addRecord(entity: string, data: Data, as?: string): Promise<string> {
  const { id } = first(await ok(`alta en ${entity}`, call('POST', `/entities/${entity}?${ACTIVE}`, data, as)));
  temp.records.push({ entity, id });
  return id;
}
const readRecord = async (entity: string, id: string, query = ''): Promise<Data> => first(await ok(`leer ${id}`, call('GET', `/entities/${entity}/${id}?${ACTIVE}${query}`))).data;

// ── Workflows ───────────────────────────────────────────────────────────────────

const node = (id: string, type: string, data: Data = {}): WorkflowNode => ({ id, type, data, position: { x: Number(id) * 250, y: 0 } });
/** Aristas `[origen.puerto, destino.puerto]`; el puerto puede llevar puntos. */
const edges = (...list: [from: string, to: string][]) =>
  list.map(([from, to]) => {
    const [source, target] = [from.split('.'), to.split('.')];
    return { id: randomUUID(), source: source[0], sourceHandle: source.slice(1).join('.'), target: target[0], targetHandle: target.slice(1).join('.') };
  });
/** Definición de un nodo en el catálogo que usa el editor. */
async function nodeSchema(type: string): Promise<Record<string, Data>> {
  const nodes = [(await ok('catálogo de nodos', call('GET', '/workflow/nodes'))).data].flat(3) as { type: string; fields: { properties: Record<string, Data> } }[];
  const found = nodes.find((n) => n.type === type);
  expect(found, `nodo ${type} en el catálogo`).toBeDefined();
  return found!.fields.properties;
}
const constant = (id: string, type: string, value: unknown) => node(id, 'ConstantValue', { type, value });
const extract = (id: string, field: string, type = 'string', extra: Data = {}) => node(id, 'ExtractProperty', { field, defaultValueType: type, ...extra });
const webhook = (name: string) => node('1', 'WebHook', { method: 'POST', webhook: name, roles: [adminRole] });
const END = node('9', 'EndNode');
/** Disparador limitado al registro cuyo `field` es exactamente `value`. */
const onRecord = (type: string, entity: string, field: string, value: string) => node('1', type, { entity, hook: 'after', filter: [rule('AND', field, 'eq', value)] });
const onCreated = (entity: string, title: string) => onRecord('RecordCreated', entity, 'title', title);

function definition(name: string, nodes: WorkflowNode[], links: ReturnType<typeof edges>, active = true) {
  const now = new Date().toISOString();
  return { name, description: 'Temporal de la suite QA', type: 'Basic', nodes, edges: links, active, createdAt: now, updatedAt: now };
}
type Definition = ReturnType<typeof definition>;

const create = async (body: Definition, as?: string) => (await ok(`crear ${body.name}`, call('POST', '/workflow', body, as))).data as Definition & { id: string; runAsUser: string | null };
const update = (id: string, body: Definition) => call('PUT', `/workflow/${id}`, { ...body, id });

const named = async (prefix: string): Promise<Named[]> => {
  const r = await ok('listar workflows', call('GET', `/workflow?limit=100&page=1&key=name&operator=lk&value=${prefix}&condition=AND&open_parens=0&close_parens=0`));
  return (r.data as Named[]).filter((w) => w.name.startsWith(prefix));
};

const execution = async (id: string): Promise<Execution> => (await ok('detalle de la ejecución', call('GET', `/workflow/history/${id}`))).data;

/** Espera a que el workflow tenga `count` ejecuciones terminadas y devuelve el detalle de la última. */
async function lastExecution(workflowId: string, count: number, timeout = 15_000): Promise<Execution> {
  for (const end = Date.now() + timeout; ; ) {
    const runs: Execution[] = (await ok('historial', call('GET', `/workflow/${workflowId}/history?limit=20&page=1`))).data;
    if (runs.length === count && runs.every((r) => /SUCCESS|FAILED/.test(r.status))) return execution(runs.sort((a, b) => b.startTime.localeCompare(a.startTime))[0].id);
    if (Date.now() > end) throw new Error(`Se esperaban ${count} ejecuciones terminadas y hay: ${JSON.stringify(runs.map((r) => r.status))}`);
    await new Promise((r) => setTimeout(r, 400));
  }
}

/** Veces que se ha llamado con éxito al webhook de cada workflow. */
const fired = new Map<string, number>();
/** Llama al webhook y devuelve la salida del End Node y el historial de esa ejecución. */
async function fire(slug: string, body: Data): Promise<{ output: any; run: Execution }> {
  const { data } = await ok(`webhook ${slug}`, call<{ data: Record<string, unknown[]> }>('POST', `/workflow/webhook/${slug}`, body));
  const [[workflowId, [output]]] = Object.entries(data);
  fired.set(workflowId, (fired.get(workflowId) ?? 0) + 1);
  const run = await lastExecution(workflowId, fired.get(workflowId)!);
  expect(run, 'historial de la ejecución').toMatchObject({ status: 'SUCCESS', triggerSource: 'WebHook', output: [output] });
  expect(run.triggerData.data.record.data, 'es la ejecución de esta llamada').toEqual(body);
  expect(run.executionLog.filter((n) => n.error), 'ningún nodo con error').toEqual([]);
  return { output, run };
}
const logOf = (run: Execution, type: string) => run.executionLog.filter((n) => n.nodeType === type);

// ── Datos temporales ────────────────────────────────────────────────────────────

const listEntities = async (): Promise<{ id: string; objectName: string }[]> => (await ok('listar entidades', call('GET', `/entities/?${ACTIVE}`))).data;

async function createEntity(key: string, extra: Record<string, string> = {}): Promise<string> {
  const name = `${RUN}_${key}`;
  const field = (n: string, label: string, type: string, required: boolean, editable = true) => ({ name: n, label, type, required, indexable: required, editable, comments: '', len: 0, size: 0 });
  const r = await call('POST', `/entities/?${ACTIVE}`, {
    object_name: name,
    object_label: name,
    listAs: ['title'],
    fields: [field('id', 'id', 'integer', true, false), field('title', 'Title', 'string', true), ...Object.entries(extra).map(([n, type]) => field(n, n, type, false))],
  });
  const id = (await listEntities()).find((e) => e.objectName === name)?.id ?? '';
  expect(id, `crear ${name}: ${r.status} ${r.text.slice(0, 200)}`).not.toBe('');
  return id;
}

/** Relación de `from` (campo `name`) hacia `to`. */
const addRelation = (from: string, to: string, type: 'many-to-one' | 'many-to-many', name: string, foreignName: string) => {
  const lKey = type === 'many-to-one' ? `${name}_id` : 'id';
  const join = type === 'many-to-many' ? { joinEntity: `${RUN}_join`, joinLKey: 'id', joinRKey: 'id' } : {};
  const data = { relationName: `${from}.${lKey}_${to}.id`, relationshipType: type, label: name, lEntity: from, lKey, localName: name, rEntity: to, rKey: 'id', foreignName, foreignLabel: foreignName, ...join };
  return ok(`crear la relación ${name}`, call('PUT', `/entities/${from}?${ACTIVE}`, { relationships: [{ operation: 'add', data }] }));
};

const createRole = async (label: string): Promise<string> =>
  first(await ok('crear rol', call('POST', '/roles/', { item: `${RUN}_role_${label}`, description: 'Temporal de la suite QA', dashboardCustomQuery: '' }))).id;

async function createUser(label: string): Promise<{ id: string; email: string; password: string }> {
  const [email, password] = [`${RUN}_${label}@yopmail.com`, `Qa!${randomUUID().slice(0, 8)}A9`];
  const { id } = first(await ok('crear usuario', call('POST', '/users/', { firstName: 'QA', lastName: `Workflows ${label}`, email, password, active: true })));
  temp.users.push({ id, email });
  await ok('asignar dominio', call('POST', `/domains/${domain}/users/${id}`, {}));
  return { id, email, password };
}

/** Usuario temporal con un rol que solo tiene los permisos indicados (`{ objeto: acciones }`). */
async function createLimitedUser(grants: Record<string, string[]>, label = 'limited'): Promise<{ id: string; roleId: string; token: string }> {
  const roleId = await createRole(label);
  const idsOf = async (path: string) => new Map(((await ok(path, call('GET', path))).data as { id: string; item: string }[]).map((x) => [x.item, x.id]));
  const [actions, objects] = [await idsOf('/roles/actions'), await idsOf('/roles/objects')];
  const permissions = Object.entries(grants).flatMap(([object, names]) => names.map((a) => ({ actionId: actions.get(a), objectId: objects.get(object), active: true, allowed: true })));
  expect(permissions.every((p) => p.actionId && p.objectId), 'acciones y objetos de los permisos').toBe(true);
  await ok('permisos del rol', call('POST', `/data-studio/${roleId}/permission`, { permissions }));

  const { id, email, password } = await createUser(label);
  await ok('asignar rol', call('PUT', `/roles/${roleId}/users/${id}`, {}));
  return { id, roleId, token: await loginWithRetry(email, password) };
}

/**
 * Borra todo lo temporal, propio o abandonado. Un borrado fallido se imprime en una línea (nombre, id y respuesta) y no detiene
 * el resto; al final falla con la lista de lo que haya quedado.
 */
async function cleanup(): Promise<void> {
  const left: string[] = [];
  const oneLine = (s: string) => s.replace(/\s+/g, ' ').slice(0, 300);
  const failed = (what: string, detail: string) => {
    console.warn(`[workflows.api] No se pudo borrar ${what}: ${oneLine(detail)}`);
    left.push(what);
  };
  const step = (what: string, fn: () => Promise<void>) => fn().catch((e: Error) => failed(what, e.message));
  /** Borra y comprueba con `gone` que ya no exista. */
  const remove = (what: string, path: string, gone?: () => Promise<boolean>) =>
    step(what, async () => {
      const r = await call('DELETE', path);
      if (r.status >= 300 && r.status !== 404) failed(what, `${r.status} ${r.text}`);
      else if (gone && !(await gone())) failed(what, `DELETE → ${r.status}, pero sigue existiendo. ${r.text}`);
    });
  const is404 = (path: string) => async () => (await call('GET', path)).status === 404;

  // Primero los workflows: así no reaccionan a los borrados ni bloquean el de su entidad (TR1281).
  await step('workflows', async () => {
    for (const w of (await named(PREFIX)).filter((x) => mine(x.name))) await remove(`workflow ${w.name} (${w.id})`, `/workflow/${w.id}`);
    for (const w of (await named(PREFIX)).filter((x) => mine(x.name) && !left.some((l) => l.includes(x.id)))) failed(`workflow ${w.name} (${w.id})`, 'sigue en el listado');
  });
  await step('registros', async () => {
    const stale = (await tableRows(SPRINT.id, [rule('AND', SPRINT.textField, 'lk', PREFIX)])).filter((r) => mine(r.data[SPRINT.textField]));
    const all = new Map([...temp.records, ...stale.map((r) => ({ entity: SPRINT.id, id: r.id }))].map((r) => [r.id, r]));
    for (const { entity, id } of all.values()) await remove(`registro ${id} de ${entity}`, `/entities/${entity}/${id}?${ACTIVE}`, is404(`/entities/${entity}/${id}?${ACTIVE}`));
    temp.records.length = 0;
  });
  await step('entidades', async () => {
    // Las que tienen relaciones guardan claves hacia otras: `child` va antes que `parent`.
    for (const e of (await listEntities()).filter((x) => mine(x.objectName)).sort((x, y) => x.objectName.localeCompare(y.objectName)))
      await remove(`entidad ${e.objectName} (${e.id})`, `/entities/?${ACTIVE}&entities=${e.id}`, is404(`/entities/${e.id}/fields?${ACTIVE}`));
    const objects: { id: string; item: string }[] = (await ok('objetos de permisos', call('GET', '/roles/objects'))).data;
    for (const o of objects.filter((x) => mine(x.item))) failed(`objeto de permisos ${o.item} (${o.id})`, 'huérfano tras borrar la entidad');
  });
  for (const u of temp.users.splice(0)) {
    await step(`usuario ${u.email} (${u.id})`, async () => {
      const r = await deleteOrInactivateUser(u.id, { token });
      if (r.outcome === 'failed') failed(`usuario ${u.email} (${u.id})`, r.detail);
    });
  }
  await step('roles', async () => {
    const roles: { id: string; item: string }[] = (await ok('listar roles', call('GET', '/roles/?limit=500&page=1'))).data;
    for (const r of roles.filter((x) => mine(x.item))) await remove(`rol ${r.item} (${r.id})`, `/roles/${r.id}`, is404(`/roles/${r.id}`));
  });
  if (left.length) throw new Error(`Limpieza incompleta: ${left.join(' · ')}`);
}

// ────────────────────────────────────────────────────────────────────────────────

describe.skipIf(activeTargetEnv() !== 'qaregression')('Workflows por API', () => {
  beforeAll(async () => {
    const { email, password } = credentials();
    token = await loginWithRetry(email, password);
    const me = (await ok('perfil', call('GET', '/users/me'))).data;
    adminId = me.id;
    domain = me.domains.find((d: Named & { active?: boolean }) => d.active !== false && !d.name.startsWith('qa_'))?.id ?? '';
    const roles: { id: string; item: string }[] = (await ok('roles', call('GET', '/roles/?limit=500&page=1'))).data;
    adminRole = roles.find((r) => r.item === 'Administrator')?.id ?? '';
    expect([adminId, domain, adminRole].every(Boolean), 'usuario, dominio y rol Administrator').toBe(true);
    await cleanup(); // restos de ejecuciones interrumpidas
    await cleanupStaleQaUsers({ token });
  }, 300_000);

  afterAll(async () => {
    if (token) await cleanup();
  }, 300_000);

  // ── Modo de prueba ─────────────────────────────────────────────────────────────

  describe('TR1290 – ejecución de prueba (Test)', () => {
    /** Ejecuciones reales del webhook que recibe la llamada de "Web Request", antes y después de la prueba. */
    let calls: { control: number; after: number } | undefined;
    /** Recibe la notificación y es el único que puede llamar al webhook propio. */
    let user: Awaited<ReturnType<typeof createLimitedUser>>;

    beforeAll(async () => {
      user = await createLimitedUser({ notification: ['Get Own'] }, 'receiver');
    }, 60_000);

    // Sin esperar a `cleanup`: la licencia del ambiente limita los usuarios y los casos siguientes crean los suyos.
    afterAll(async () => {
      if (!user) return;
      const r = await deleteOrInactivateUser(user.id, { token });
      expect(r.outcome, `usuario ${user.id}: ${r.detail}`).not.toBe('failed');
      temp.users = temp.users.filter((u) => u.id !== user.id);
    }, 60_000);

    const testRun = async (nodes: WorkflowNode[], links: ReturnType<typeof edges>, data: Data): Promise<Execution> =>
      (await ok('ejecutar en modo de prueba', call('POST', '/workflow/test', { workflow: { type: 'Basic', nodes, edges: links }, triggerData: { nodeId: '1', ...data } }))).data;
    const latestRuns = async (): Promise<string[]> => (await ok('historial', call('GET', '/workflow/history?limit=50&page=1'))).data.map((r: Execution) => r.id);

    it('TR1290 – simula editar, crear, borrar y notificar sin guardar nada ni dejar historial; el mismo workflow activo sí lo hace', async () => {
      const slug = `${RUN}_test`;
      const [updated, deleted, created] = [`${slug}_upd`, `${slug}_del`, `${slug}_new`];
      const updateId = await addRecord(SPRINT.id, { [SPRINT.textField]: updated, [SPRINT.statusField]: 'Backlog' });
      const deleteId = await addRecord(SPRINT.id, { [SPRINT.textField]: deleted, [SPRINT.statusField]: 'Backlog' });

      const nodes = [
        webhook(slug),
        constant('2', 'string', updateId), constant('3', 'string', 'Done'), node('4', 'ValueToObject', { field: SPRINT.statusField }), node('5', 'UpdateRecord', { entity: SPRINT.id }),
        constant('6', 'object', JSON.stringify({ [SPRINT.textField]: created, [SPRINT.statusField]: 'Backlog' })), constant('7', 'string', domain), node('8', 'CreateRecord', { entity: SPRINT.id }),
        constant('10', 'string', deleteId), node('11', 'DeleteRecord', { entity: SPRINT.id }),
        constant('12', 'string', user.id), constant('13', 'string', slug), node('14', 'SendNotification'),
        END,
      ];
      const links = edges(
        ['2.value', '5.recordId'], ['3.value', '4.value'], ['4.record', '5.record'],
        ['6.value', '8.record'], ['7.value', '8.domain'],
        ['10.value', '11.recordId'],
        ['12.value', '14.userId'], ['13.value', '14.body'],
        ['1.data', '9.end'],
      );
      /** Lo que habría cambiado una ejecución real. */
      const state = async () => {
        const rows = await tableRows(SPRINT.id, [rule('AND', SPRINT.textField, 'lk', slug)]);
        for (const r of rows) if (!temp.records.some((t) => t.id === r.id)) temp.records.push({ entity: SPRINT.id, id: r.id });
        const notifications: Data[] = (await ok('notificaciones', call('GET', '/notifications?limit=50&page=1', undefined, user.token))).data;
        return {
          records: rows.map((r) => `${r.data[SPRINT.textField]}: ${r.data[SPRINT.statusField]}`).sort(),
          notifications: notifications.filter((n) => n.body === slug).length,
        };
      };
      const untouched = { records: [`${deleted}: Backlog`, `${updated}: Backlog`], notifications: 0 };
      expect(await state(), 'estado inicial').toEqual(untouched);

      const before = await latestRuns();
      const run = await testRun(nodes, links, { marca: slug });
      expect(run).toMatchObject({ status: 'SUCCESS', output: [{ marca: slug }] });
      expect(run.executionLog.filter((n) => n.error), 'ningún nodo con error').toEqual([]);
      for (const type of ['UpdateRecord', 'CreateRecord', 'DeleteRecord', 'SendNotification']) expect(logOf(run, type), `${type} se ejecuta una vez`).toHaveLength(1);
      expect(logOf(run, 'UpdateRecord')[0].outputs, 'devuelve el resultado simulado').toMatchObject({ record: { id: updateId, [SPRINT.statusField]: 'Done' } });
      await new Promise((r) => setTimeout(r, 3_000)); // margen para una escritura tardía
      expect(await state(), 'la prueba no persiste nada').toEqual(untouched);
      // Otros workflows del ambiente pueden ejecutarse entretanto: se mira que ninguna ejecución nueva sea la de prueba.
      for (const id of (await latestRuns()).filter((x) => !before.includes(x))) expect(JSON.stringify((await execution(id)).triggerData), 'la prueba no queda en el historial').not.toContain(slug);
      expect(await named(slug), 'ni se guarda el workflow').toEqual([]);

      // Control: la misma definición, guardada y activa, sí aplica todos los cambios.
      await create(definition(slug, nodes, links));
      await fire(slug, { marca: slug });
      expect(await state(), 'ejecución real').toEqual({ records: [`${created}: Backlog`, `${updated}: Done`], notifications: 1 });
    }, 180_000);

    it('TR1290 – control: "Web Request" llama a un webhook propio y la prueba termina bien', async () => {
      const slug = `${RUN}_echo`;
      const target = await create(definition(slug, [node('1', 'WebHook', { method: 'POST', webhook: slug, roles: [user.roleId] }), END], edges(['1.data', '9.end'])));
      const count = async () => ((await ok('historial', call('GET', `/workflow/${target.id}/history?limit=20&page=1`))).data as Execution[]).length;

      await ok('llamada directa', call('POST', `/workflow/webhook/${slug}`, { directa: true }, user.token));
      await lastExecution(target.id, 1);
      const control = await count();
      // El token es el del usuario temporal: la definición de prueba no se guarda y el usuario se borra al terminar.
      const headers = [{ key: 'Authorization', value: `Bearer ${user.token}` }, { key: 'Content-Type', value: 'application/json' }];
      const run = await testRun([webhook(`${slug}_test`), node('2', 'WebRequest', { url: `${BASE_URL}/api/v1/workflow/webhook/${slug}`, method: 'POST', headers }), END], edges(['1.data', '2.body'], ['1.data', '9.end']), { prueba: true });
      expect(run.status).toBe('SUCCESS');
      expect(logOf(run, 'WebRequest'), 'el nodo se ejecuta').toHaveLength(1);
      await new Promise((r) => setTimeout(r, 3_000));
      calls = { control, after: await count() };
      expect(calls.control, 'la llamada directa queda en el historial').toBe(1);
    }, 120_000);

    // BUG-20 (tests/APIs/BACKEND_BUGS_REPORT.md; 2026-12-31): la prueba revierte la base de datos, pero "Web Request" hace la llamada
    // HTTP de verdad. TR1290 pide respuestas simuladas, sin acciones reales. Cuando se corrija: cambiar `it.fails` por `it`.
    it.fails('TR1290b – en modo de prueba "Web Request" no llama al servicio externo (BUG-20: hoy sí lo llama)', () => {
      if (!calls) return; // un fallo de preparación no debe contar como "expected fail"
      expect(calls.after).toBe(calls.control);
    });
  });

  // ── Map ────────────────────────────────────────────────────────────────────────

  describe('TR1277 – nodo Map', () => {
    /** Respuesta del webhook cuando "Extract Property" no tiene valor por defecto (BUG-19). */
    let withoutDefault: Res | undefined;

    const doubling = (name: string, items: WorkflowNode) =>
      definition(
        name,
        [webhook(name), items, node('3', 'Map'), constant('4', 'number', 2), node('5', 'MathOperation', { operation: 'multiply' }), END],
        edges(['1.data', '2.record'], ['2.value', '3.array'], ['3.currentElement', '5.number1'], ['4.value', '5.number2'], ['5.result', '3.mappedElement'], ['3.result', '9.end']),
      );

    it('TR1277 – transforma cada elemento por separado y conserva la cantidad y el orden', async () => {
      const slug = `${RUN}_map`;
      await create(doubling(slug, extract('2', 'items', 'array', { defaultValue: '[]' })));
      const { output, run } = await fire(slug, { items: [1, 2, 3] });
      expect(output).toEqual([2, 4, 6]);
      expect(logOf(run, 'MathOperation').map((n) => [n.inputs?.number1, n.outputs?.result]), 'una ejecución por elemento').toEqual([[1, 2], [2, 4], [3, 6]]);
      expect(logOf(run, 'Map').map((n) => [n.inputs, n.outputs])).toEqual([[{ array: [1, 2, 3] }, { result: [2, 4, 6] }]]);

      expect((await fire(slug, { items: [5, -1, 5, 0] })).output, 'desordenada y con repetidos').toEqual([10, -2, 10, 0]);
      expect((await fire(slug, { items: [] })).output, 'lista vacía').toEqual([]);

      const bare = `${RUN}_map_nodefault`;
      await create(doubling(bare, extract('2', 'items', 'array')));
      withoutDefault = await call('POST', `/workflow/webhook/${bare}`, { items: [1, 2, 3] });
    });

    // BUG-19 (tests/APIs/BACKEND_BUGS_REPORT.md; qaregression, 2026-12-30): "Extract Property" con tipo array u object y sin valor
    // por defecto (es opcional) falla aunque la propiedad exista. Cuando se corrija, este test fallará: cambiar `it.fails` por `it`.
    // Si falta el dato, termina sin error y se marca en rojo: no debe contar como defecto.
    it.fails('TR1277b – "Extract Property" de tipo array funciona sin valor por defecto (BUG-19: hoy 500)', () => {
      if (!withoutDefault) return;
      expect(withoutDefault.status, withoutDefault.text.slice(0, 200)).toBe(200);
    });
  });

  // ── Schedule Trigger ───────────────────────────────────────────────────────────

  const schedule = (name: string, data: Data, active: boolean) => definition(name, [node('1', 'ScheduleTrigger', data), END], edges(['1.timestamp', '9.end']), active);

  it('TR1302 – UTC es la zona por defecto, `startDate` conserva su offset y el workflow corre a la hora local configurada', async () => {
    expect((await nodeSchema('ScheduleTrigger')).timezone).toMatchObject({ type: 'string', default: 'UTC' });

    // Payload del caso: 10:00 en Bogotá.
    const data = { mode: 'once', time: '10:00:00', timezone: 'America/Bogota', startDate: '2099-07-15T10:00:00-05:00' };
    const saved = await create(schedule(`${RUN}_tz_payload`, data, false));
    expect((await ok('leer workflow', call('GET', `/workflow/${saved.id}`))).data.nodes[0].data, 'se guarda sin cambios').toEqual(data);

    // La misma hora de reloj en UTC sería 5 h antes: si se ignorara la zona o el offset, no correría en este momento.
    const at = Math.ceil((Date.now() + 15_000) / 1000) * 1000;
    const wall = (offsetHours: number) => new Date(at + offsetHours * 3_600_000).toISOString().slice(0, 19);
    const once = (timezone: string, local: string, offset: string) => ({ mode: 'once', time: local.slice(11), timezone, startDate: `${local}${offset}` });
    const bogota = await create(schedule(`${RUN}_tz_bogota`, once('America/Bogota', wall(-5), '-05:00'), true));
    const utc = await create(schedule(`${RUN}_tz_utc`, once('UTC', wall(0), '+00:00'), true));
    for (const [zone, wf] of [['America/Bogota', bogota], ['UTC', utc]] as const) {
      const run = await lastExecution(wf.id, 1, 45_000);
      expect(run, zone).toMatchObject({ status: 'SUCCESS', triggerSource: 'ScheduleTrigger' });
      const delay = Date.parse(run.startTime) - at;
      expect(delay, `${zone}: no antes de la hora`).toBeGreaterThanOrEqual(-1_000);
      expect(delay, `${zone}: desfase en ms`).toBeLessThan(15_000);
    }
  }, 120_000);

  it('TR1304 – el backend rechaza intervalos de menos de 30 segundos sin guardar nada, y acepta 30', async () => {
    const name = `${RUN}_interval`;
    const every = (intervalValue: number, intervalUnit = 'seconds') =>
      schedule(name, { mode: 'interval', timezone: 'UTC', startDate: '2099-01-01T00:00:00Z', intervalValue, intervalUnit }, false);
    const expectRejected = (r: Res, label: string, min: number) => {
      expect(r.status, `${label}: ${r.text.slice(0, 200)}`).toBe(400);
      expect(r.json.errors, label).toEqual([`Node '1' (ScheduleTrigger) field 'intervalValue' must be at least ${min}.`]);
    };
    for (const value of [10, 29, 0]) expectRejected(await call('POST', '/workflow', every(value)), `alta con ${value} s`, 30);
    expectRejected(await call('POST', '/workflow', every(0.4, 'minutes')), 'alta con 0.4 min', 0.5);
    expect(await named(name), 'no se crea ningún workflow').toEqual([]);

    const wf = await create(every(30));
    expectRejected(await update(wf.id, every(29)), 'edición a 29 s', 30);
    expect((await ok('leer workflow', call('GET', `/workflow/${wf.id}`))).data.nodes[0].data, 'conserva los 30 s').toMatchObject({ intervalValue: 30, intervalUnit: 'seconds' });
  });

  // ── Permisos ───────────────────────────────────────────────────────────────────

  it('TR1347 – sin "Run As User", el workflow usa los permisos de quien lo dispara: falla con el usuario limitado y funciona con el administrador', async () => {
    const objectName = (await listEntities()).find((e) => e.id === SPRINT.id)!.objectName;
    // Puede crear workflows y registros, pero no editar registros.
    const limited = await createLimitedUser({ workflow: ['Get', 'Create'], [objectName]: ['Create', 'Get Own'] });
    const target = await addRecord(SPRINT.id, { [SPRINT.textField]: `${RUN}_target`, [SPRINT.statusField]: 'Backlog' });
    const title = `${RUN}_trigger`;
    const wf = await create(
      definition(
        `${RUN}_norunas`,
        [onCreated(SPRINT.id, title), constant('2', 'string', target), constant('3', 'string', 'Done'), node('4', 'ValueToObject', { field: SPRINT.statusField }), node('5', 'UpdateRecord', { entity: SPRINT.id }), END],
        edges(['1.record', '2._trigger'], ['2.value', '5.recordId'], ['3.value', '4.value'], ['4.record', '5.record'], ['5.record', '9.end']),
      ),
      limited.token,
    );
    expect(wf, 'activo y sin usuario de ejecución').toMatchObject({ active: true, runAsUser: null });
    const statusOfTarget = async () => (await readRecord(SPRINT.id, target))[SPRINT.statusField];

    await addRecord(SPRINT.id, { [SPRINT.textField]: title }, limited.token);
    const denied = await lastExecution(wf.id, 1);
    expect(denied).toMatchObject({ status: 'FAILED', triggeredBy: { id: limited.id }, executedAs: { id: limited.id } });
    expect(denied.executionLog.filter((n) => n.error).map((n) => [n.nodeType, n.error])).toEqual([['UpdateRecord', "You can't perform this action"]]);
    expect(await statusOfTarget(), 'el registro no cambia').toBe('Backlog');

    await addRecord(SPRINT.id, { [SPRINT.textField]: title });
    const allowed = await lastExecution(wf.id, 2);
    expect(allowed).toMatchObject({ status: 'SUCCESS', triggeredBy: { id: adminId }, executedAs: { id: adminId } });
    expect(allowed.executionLog.filter((n) => n.error)).toEqual([]);
    expect(await statusOfTarget(), 'el registro cambia').toBe('Done');
  }, 120_000);

  // ── Advanced Filter ────────────────────────────────────────────────────────────

  describe('Nodo Advanced Filter', () => {
    const [TITLE, STATUS, ORDER] = [SPRINT.textField, SPRINT.statusField, 'order'];
    const title = (name: string) => `${RUN}_f_${name}`;
    const ids = new Map<string, string>();

    beforeAll(async () => {
      for (const [name, status, order] of [
        ['rojo1', 'Done', 1],
        ['rojo2', 'Done', 2],
        ['rojo3', 'Backlog', 2],
        ['azul', 'Done', 2],
        ['gris', 'Backlog', 1],
        ['negro', 'Backlog', 2],
      ] as const)
        ids.set(await addRecord(SPRINT.id, { [TITLE]: title(name), [STATUS]: status, [ORDER]: order }), name);
    });

    /** Webhook → (Extract Properties →) Advanced Filter → Get Records → End Node. */
    const filtering = (name: string, filter: Rule[], inputs: string[] = []) =>
      definition(
        name,
        [
          webhook(name),
          ...(inputs.length ? [node('2', 'ExtractProperties', { extracts: inputs.map((key) => ({ key, type: 'string' })) })] : []),
          node('3', 'AdvancedFilter', { entity: SPRINT.id, filter, inputs: inputs.map((n) => ({ name: n, type: 'string' })) }),
          constant('4', 'number', 100),
          node('5', 'GetRecords', { entity: SPRINT.id }),
          END,
        ],
        edges(
          inputs.length ? ['1.data', '2.record'] : ['1.data', '3._trigger'],
          ...inputs.map((n, i): [string, string] => [`2.dynamic:output:${i}:${n}`, `3.dynamic:input:${i}:${n}`]),
          ['3.filter', '5.filter'],
          ['4.value', '5.limit'],
          ['5.records', '9.end'],
        ),
      );

    /**
     * Ejecuta el workflow y comprueba que devuelva lo mismo que el filtro de la tabla. Devuelve los nombres de los registros
     * temporales: una regla por estado u orden también puede traer registros ajenos.
     */
    async function results(slug: string, filter: Rule[], values: Record<string, string> = {}): Promise<string[]> {
      const { output, run } = await fire(slug, values);
      const got = (output as { id: string }[]).map((r) => r.id).sort();
      const plain = filter.map((r) => (r.condition.inputType === 'input' ? { ...r, condition: { ...r.condition, value: values[r.condition.value] } } : r));
      expect(got, 'igual que el filtro de la tabla').toEqual((await tableRows(SPRINT.id, plain)).map((r) => r.id).sort());
      expect(logOf(run, 'GetRecords')[0].outputs?.count, 'total del historial').toBe(got.length);
      return got.flatMap((id) => ids.get(id) ?? []).sort();
    }

    it('TR1372 – combina dos y tres reglas fijas con AND y con OR', async () => {
      const slug = `${RUN}_plain`;
      const rules = (second: 'AND' | 'OR', third?: 'AND' | 'OR') => [
        rule('AND', TITLE, 'lk', title('rojo')),
        rule(second, STATUS, 'eq', 'Done'),
        ...(third ? [rule(third, ORDER, 'eq', 1)] : []),
      ];
      const { id } = await create(filtering(slug, rules('AND')));
      /** Cambia las reglas del mismo workflow, como en el caso, y lo ejecuta. */
      const edited = async (filter: Rule[]) => {
        await ok('editar las reglas', update(id, filtering(slug, filter)));
        return results(slug, filter);
      };
      expect(await results(slug, rules('AND')), 'A y B').toEqual(['rojo1', 'rojo2']);
      expect(await edited(rules('OR')), 'A o B').toEqual(['azul', 'rojo1', 'rojo2', 'rojo3']);
      expect(await edited(rules('AND', 'AND')), 'A y B y C').toEqual(['rojo1']);
      expect(await edited(rules('OR', 'OR')), 'A o B o C').toEqual(['azul', 'gris', 'rojo1', 'rojo2', 'rojo3']);
    }, 60_000);

    it('TR1373 – usa valores recibidos por el webhook, solos o combinados con reglas fijas y con otra entrada', async () => {
      const slug = `${RUN}_inputs`;
      const byName = rule('AND', TITLE, 'lk', 'Nombre', 'input');
      const { id } = await create(filtering(slug, [byName], ['Nombre']));
      const edited = async (filter: Rule[], inputs: string[], values: Record<string, string>) => {
        await ok('editar las reglas', update(id, filtering(slug, filter, inputs)));
        return results(slug, filter, values);
      };
      expect(await results(slug, [byName], { Nombre: title('rojo') }), 'una entrada').toEqual(['rojo1', 'rojo2', 'rojo3']);
      expect(await results(slug, [byName], { Nombre: title('gris') }), 'otro valor, sin editar el workflow').toEqual(['gris']);

      expect(await edited([byName, rule('AND', STATUS, 'eq', 'Done')], ['Nombre'], { Nombre: title('rojo') }), 'entrada y regla fija').toEqual(['rojo1', 'rojo2']);
      expect(await edited([byName, rule('OR', STATUS, 'eq', 'Done')], ['Nombre'], { Nombre: title('gris') }), 'entrada o regla fija').toEqual(['azul', 'gris', 'rojo1', 'rojo2']);

      const both = [byName, rule('AND', STATUS, 'eq', 'Estado', 'input')];
      expect(await edited(both, ['Nombre', 'Estado'], { Nombre: title('rojo'), Estado: 'Backlog' }), 'dos entradas').toEqual(['rojo3']);
      expect(await results(slug, both, { Nombre: title('rojo'), Estado: 'Done' }), 'dos entradas, otro estado').toEqual(['rojo1', 'rojo2']);
    }, 60_000);

    it('TR1374 – agrupa reglas y las combina con otra de fuera del grupo, también con una entrada dentro', async () => {
      const slug = `${RUN}_groups`;
      const byName = rule('AND', TITLE, 'lk', title('rojo'), 'value', '(');
      const done = rule('AND', STATUS, 'eq', 'Done', 'value', ')');
      const { id } = await create(filtering(slug, [byName, done]));
      const edited = async (filter: Rule[], values?: Record<string, string>) => {
        await ok('editar las reglas', update(id, filtering(slug, filter, Object.keys(values ?? {}))));
        return results(slug, filter, values);
      };
      expect(await results(slug, [byName, done]), '(A y B)').toEqual(['rojo1', 'rojo2']);
      expect(await edited([byName, done, rule('OR', ORDER, 'eq', 1)]), '(A y B) o C').toEqual(['gris', 'rojo1', 'rojo2']);
      expect(await edited([byName, done, rule('AND', ORDER, 'eq', 1)]), '(A y B) y C').toEqual(['rojo1']);
      const input = rule('AND', TITLE, 'lk', 'Nombre', 'input', '(');
      expect(await edited([input, done, rule('OR', ORDER, 'eq', 1)], { Nombre: title('azul') }), '(entrada y B) o C').toEqual(['azul', 'gris', 'rojo1']);
      // Con AND dentro, los paréntesis no cambian el resultado. Aquí sí: sin ellos entrarían los tres rojos.
      expect(await edited([byName, { ...done, connector: 'OR' }, rule('AND', ORDER, 'eq', 1)]), '(A o B) y C').toEqual(['rojo1']);
    }, 60_000);
  });

  // ── Record Selector y String Template ──────────────────────────────────────────

  it('TR1460 – Record Selector devuelve el id del registro y el de la entidad como texto', async () => {
    const recordID = await addRecord(SPRINT.id, { [SPRINT.textField]: `${RUN}_selected` });
    const slug = `${RUN}_selector`;
    await create(
      definition(
        slug,
        [webhook(slug), node('2', 'RecordSelector', { recordSelector: { entityID: SPRINT.id, domainID: domain, recordID } }), node('3', 'GetRecord', { entity: SPRINT.id }), END],
        edges(['1.data', '2._trigger'], ['2.recordID', '3.recordId'], ['3.record', '9.end']),
      ),
    );
    const { output, run } = await fire(slug, {});
    expect(logOf(run, 'RecordSelector').map((n) => n.outputs)).toEqual([{ entityID: SPRINT.id, recordID }]);
    expect(output, 'el id sirve para leer el registro').toMatchObject({ id: recordID, data: { [SPRINT.textField]: `${RUN}_selected` } });
  });

  it('TR1467 – String Template sustituye todas las variables por los valores recibidos', async () => {
    const slug = `${RUN}_template`;
    const template = 'Hola {{val.nombre}}: {{val.tareas[0].titulo}} y {{val.tareas[1].titulo}} ({{val.total}}).';
    await create(definition(slug, [webhook(slug), node('2', 'StringTemplate', { template }), END], edges(['1.data', '2.input'], ['2.output', '9.end'])));
    for (const [nombre, total] of [['Ana Ñúñez', 2], ['Luis', 0]] as const) {
      const { output, run } = await fire(slug, { nombre, total, tareas: [{ titulo: 'Uno' }, { titulo: 'Dos' }] });
      expect(output).toBe(`Hola ${nombre}: Uno y Dos (${total}).`);
      expect(logOf(run, 'StringTemplate').map((n) => n.outputs), 'visible en el historial').toEqual([{ output }]);
    }
  });

  // ── Disparadores sobre User ────────────────────────────────────────────────────

  describe('Disparadores sobre la entidad User', () => {
    const TRIGGERS = ['RecordCreated', 'RecordUpdated', 'RecordDeleted', 'RecordRetrieved'] as const;
    let userEntity = '';

    beforeAll(async () => {
      const options = (await nodeSchema('RecordCreated')).entity.anyOf as { const: string; title: string }[];
      userEntity = options.find((o) => o.title === 'User')?.const ?? '';
      expect(userEntity, 'entidad User').not.toBe('');
    });

    it('TR1485 – User aparece una sola vez y habilitada en el selector de cada disparador, y se puede guardar', async () => {
      for (const type of TRIGGERS) {
        const options = (await nodeSchema(type)).entity.anyOf as Data[];
        expect(options.filter((o) => o.title === 'User' || o.const === userEntity), type).toEqual([{ const: userEntity, title: 'User' }]);
        const wf = await create(definition(`${RUN}_user_${type}`, [onRecord(type, userEntity, 'email', `${RUN}_nadie@yopmail.com`), END], edges(['1.record', '9.end']), false));
        expect((await ok('leer workflow', call('GET', `/workflow/${wf.id}`))).data.nodes[0].data, type).toMatchObject({ entity: userEntity });
      }
    });

    it('TR1486 – crear, leer, editar y borrar un usuario dispara su workflow, sin datos sensibles en el historial', async () => {
      const email = `${RUN}_observed@yopmail.com`;
      const wfs = {} as Record<(typeof TRIGGERS)[number], string>;
      for (const type of TRIGGERS) wfs[type] = (await create(definition(`${RUN}_on_${type}`, [onRecord(type, userEntity, 'email', email), END], edges(['1.record', '9.end'])))).id;

      const user = await createUser('observed');
      expect(user.email).toBe(email);
      /** Comprueba la última de las `count` ejecuciones del disparador y que ni sus claves ni sus valores incluyan datos sensibles. */
      const expectRun = async (type: (typeof TRIGGERS)[number], expected: Data, count = 1) => {
        const run = await lastExecution(wfs[type], count);
        expect(run, type).toMatchObject({ status: 'SUCCESS', triggerSource: type, triggerData: { data: { record: { id: user.id, email, ...expected } } } });
        expect(run.executionLog.filter((n) => n.error), type).toEqual([]);
        const keys: string[] = [];
        const raw = JSON.stringify(run, (key, value) => (keys.push(key), value));
        expect(keys, 'control: se revisan los datos del usuario').toContain('firstName');
        expect(keys.filter((k) => /passw|token|session|hash|secret|salt/i.test(k)), `${type}: claves sensibles`).toEqual([]);
        expect(raw.includes(user.password) || /\$2[aby]\$\d\d\$/.test(raw), `${type}: contraseña o hash`).toBe(false);
      };
      await expectRun('RecordCreated', { firstName: 'QA' });
      await expectRun('RecordRetrieved', { firstName: 'QA' }); // asignar el dominio también lee al usuario
      await ok('leer el usuario', call('GET', `/entities/${userEntity}/${user.id}?${ACTIVE}`));
      await expectRun('RecordRetrieved', { firstName: 'QA' }, 2);
      await ok('editar el usuario', call('PUT', `/users/${user.id}`, { firstName: 'QaEditado', lastName: 'Workflows observed', email, active: true }));
      await expectRun('RecordUpdated', { firstName: 'QaEditado' });
      const removed = await deleteOrInactivateUser(user.id, { token });
      expect(removed.outcome, 'borrar o inactivar').not.toBe('failed');
      temp.users = temp.users.filter((u) => u.id !== user.id);
      await expectRun('RecordDeleted', { firstName: 'QaEditado' });
    }, 90_000);
  });

  // ── Role Manager ───────────────────────────────────────────────────────────────

  describe('Nodo Role Manager', () => {
    const roles = {} as Record<'a' | 'b' | 'c' | 'd', string>;
    type Key = keyof typeof roles;
    let userId = '';

    beforeAll(async () => {
      for (const key of ['a', 'b', 'c', 'd'] as const) roles[key] = await createRole(key);
      userId = (await createUser('managed')).id;
    }, 60_000);

    /** Roles del usuario, con repetidos si los hubiera. */
    const current = async (): Promise<string[]> => {
      const list: { id: string }[] = (await ok('roles del usuario', call('GET', `/users-data/${userId}/roles`))).data;
      return list.map((r) => (Object.keys(roles) as Key[]).find((k) => roles[k] === r.id) ?? r.id).sort();
    };
    /** Ejecuta la acción con un solo id (`roleId`) o con una lista (`roleIds`) y devuelve los roles resultantes. */
    async function manage(action: 'add' | 'remove' | 'replace', target: Key | Key[]): Promise<string[]> {
      const many = Array.isArray(target);
      const slug = `${RUN}_${action}_${many ? 'many' : 'one'}`;
      await create(
        definition(
          slug,
          [webhook(slug), extract('2', 'userId'), many ? extract('3', 'roles', 'array', { defaultValue: '[]' }) : extract('3', 'roles'), node('4', 'RoleManager', { roleManager: { action } }), END],
          edges(['1.data', '2.record'], ['1.data', '3.record'], ['2.value', '4.userId'], ['3.value', many ? '4.roleIds' : '4.roleId'], ['4.success', '9.end']),
        ),
      );
      const ids = many ? target.map((k) => roles[k]) : roles[target];
      const { output, run } = await fire(slug, { userId, roles: ids });
      expect(output).toBe(true);
      expect(logOf(run, 'RoleManager').map((n) => [n.inputs, n.outputs])).toEqual([[{ userId, [many ? 'roleIds' : 'roleId']: ids }, { success: true }]]);
      return current();
    }
    async function startWith(...keys: Key[]): Promise<void> {
      const now = await current();
      for (const k of keys) if (!now.includes(k)) await ok(`asignar ${k}`, call('PUT', `/roles/${roles[k]}/users/${userId}`, {}));
      for (const k of now) if (!keys.includes(k as Key)) await ok(`quitar ${k}`, call('DELETE', `/roles/${roles[k as Key]}/users/${userId}`));
      expect(await current(), 'roles iniciales').toEqual(keys);
    }

    it('TR1515 – "Assign Roles" suma un rol o una lista sin quitar ni duplicar los que ya tenía', async () => {
      await startWith('a');
      expect(await manage('add', 'b'), 'un rol').toEqual(['a', 'b']);
      expect(await manage('add', ['b', 'c', 'd']), 'lista con uno que ya tenía').toEqual(['a', 'b', 'c', 'd']);
    }, 60_000);

    it('TR1516 – "Revoke Roles" quita solo el rol o la lista indicados', async () => {
      await startWith('a', 'b', 'c', 'd');
      expect(await manage('remove', 'b'), 'un rol').toEqual(['a', 'c', 'd']);
      expect(await manage('remove', ['c', 'd']), 'lista').toEqual(['a']);
    }, 60_000);

    it('TR1517 – "Replace All Roles" deja exactamente el rol o la lista indicados', async () => {
      await startWith('a', 'b');
      expect(await manage('replace', 'c'), 'un rol').toEqual(['c']);
      expect(await manage('replace', ['a', 'd']), 'lista').toEqual(['a', 'd']);
    }, 60_000);
  });

  // ── Con entidades temporales ───────────────────────────────────────────────────

  describe.skipIf(!ALLOW_SCHEMA_CHANGES)('Con entidades temporales @studio-schema', () => {
    it('TR1274 – Relationship Manager asigna y quita registros relacionados (M:1 y M:M)', async () => {
      const [parent, child] = [await createEntity('parent'), await createEntity('child')];
      await addRelation(child, parent, 'many-to-one', 'parent', 'children');
      await addRelation(child, parent, 'many-to-many', 'tags', 'posts');
      const [p1, p2] = [await addRecord(parent, { title: 'P1' }), await addRecord(parent, { title: 'P2' })];
      const recordId = await addRecord(child, { title: 'C1' });
      const related = async (field: string) => {
        const data = await readRecord(child, recordId, '&enriched=true');
        return ([data[field] ?? []].flat() as { id: string }[]).map((r) => r.id).sort();
      };

      /** Webhook `{ recordId, related }` → Relationship Manager → Update Record. */
      const managing = (name: string, action: 'add' | 'remove', relationshipName: string, many: boolean) =>
        definition(
          name,
          [webhook(name), extract('2', 'recordId'), many ? extract('3', 'related', 'array', { defaultValue: '[]' }) : extract('3', 'related'), constant('4', 'object', '{}'), node('5', 'RelationshipManager', { action, relationshipName }), node('6', 'UpdateRecord', { entity: child }), END],
          edges(['1.data', '2.record'], ['1.data', '3.record'], ['4.value', '5.targetRecord'], ['3.value', many ? '5.relatedRecords' : '5.relatedRecordId'], ['2.value', '6.recordId'], ['5.resultRecord', '6.record'], ['6.record', '9.end']),
        );
      for (const { field, many, add, remove, after } of [
        { field: 'parent', many: false, add: [p1], remove: [p1], after: [] },
        { field: 'tags', many: true, add: [p1, p2], remove: [p1], after: [p2] },
      ]) {
        const slug = `${RUN}_rel_${field}`;
        const run = async (action: 'add' | 'remove', list: string[]) => {
          const { run: execution } = await fire(slug, { recordId, related: many ? list : list[0] });
          expect(logOf(execution, 'RelationshipManager').map((n) => n.outputs), `${field}: salida del nodo`).toEqual([{ resultRecord: { [field]: list.map((id) => ({ record: { id }, operation: action })) } }]);
          return related(field);
        };
        const { id } = await create(managing(slug, 'add', field, many));
        expect(await related(field), `${field}: al inicio`).toEqual([]);
        expect(await run('add', add), `${field}: asignado`).toEqual([...add].sort());
        await ok('cambiar a "remove"', update(id, managing(slug, 'remove', field, many)));
        expect(await run('remove', remove), `${field}: quitado`).toEqual(after);
      }
      expect((await readRecord(child, recordId)).title, 'el resto del registro no cambia').toBe('C1');
    }, 600_000);

    /** Entidad temporal vacía y un workflow activo que la usa. */
    async function linked(key: string) {
      const entity = await createEntity(key);
      const body = definition(`${RUN}_wf_${key}`, [onCreated(entity, `${RUN}_nunca`), END], edges(['1.record', '9.end']));
      return { entity, body, wf: await create(body) };
    }
    const deleteEntity = (id: string) => call('DELETE', `/entities/?${ACTIVE}&entities=${id}`);

    async function expectBlocked({ entity, body, wf }: Awaited<ReturnType<typeof linked>>): Promise<void> {
      const r = await deleteEntity(entity);
      expect(r.status, r.text.slice(0, 300)).toBe(409);
      expect(r.json.message, 'dice qué workflow la usa').toBe(`Cannot delete entity ${entity} because it is referenced by workflows: ${body.name}`);
      expect(r.json.errors).toEqual([wf.id]);
      expect((await listEntities()).some((e) => e.id === entity), 'la entidad sigue en el listado').toBe(true);
      await ok('la tabla sigue existiendo', call('GET', `/entities/${entity}?${ACTIVE}&limit=1&page=1`));
    }

    it('TR1281 – no se puede borrar una entidad que usa un workflow activo', async () => {
      const data = await linked('active');
      expect(data.wf.active).toBe(true);
      await expectBlocked(data);
    }, 300_000);

    it('TR1282 – tampoco si el workflow está inactivo; sin el workflow, sí se borra', async () => {
      const data = await linked('inactive');
      expect((await ok('desactivar', update(data.wf.id, { ...data.body, active: false }))).data.active).toBe(false);
      await expectBlocked(data);

      // Control: el bloqueo se debía al workflow.
      await ok('borrar el workflow', call('DELETE', `/workflow/${data.wf.id}`));
      await ok('borrar la entidad', deleteEntity(data.entity));
      expect((await call('GET', `/entities/${data.entity}/fields?${ACTIVE}`)).status).toBe(404);
    }, 300_000);

    it('TR1542 – los nodos de Smart Field calculan un valor, bloquean, ocultan e invalidan campos según el valor de otro', async () => {
      const entity = await createEntity('smart', { a: 'integer', b: 'integer', c: 'string' });
      const recordId = await addRecord(entity, { title: 'smart', a: 1, c: 'intacto' });
      /** Workflow de tipo Entity que reacciona al campo "a". */
      const smart = async (key: string, nodes: WorkflowNode[], links: [string, string][]) => {
        const body = definition(`${RUN}_smart_${key}`, [node('1', 'FieldValueChange', { entity, field: 'a' }), ...nodes, END], edges(...links));
        return create({ ...body, type: 'Entity' });
      };
      /** Lo que recibe el formulario al cambiar "a": `{ campo.propiedad: valor }`. */
      const change = async (a: number | null): Promise<Data> => {
        const { data } = await ok('cambiar "a"', call('POST', '/workflow/field-change', { entity, field: 'a', record: { id: recordId, title: 'smart', a, c: 'intacto' } }));
        expect(data.field).toBe('a');
        return Object.fromEntries((data.uiActions as Data[]).map((x) => [`${x.elementId}.${x.stateProperty}`, x.stateValue]));
      };
      const drop = async (id: string) => ok('borrar workflow', call('DELETE', `/workflow/${id}`));

      // Set Field Value: B = A × 3. El formulario guarda el valor con el registro.
      const value = await smart('value', [constant('2', 'number', 3), node('3', 'MathOperation', { operation: 'multiply' }), node('4', 'SetFieldValue', { fieldName: 'b' })], [['1.value', '3.number1'], ['2.value', '3.number2'], ['3.result', '4.value'], ['4.success', '9.end']]);
      expect(await change(5)).toEqual({ 'b.value': 15 });
      const actions = await change(7);
      expect(actions).toEqual({ 'b.value': 21 });
      await ok('guardar el registro', call('PATCH', `/entities/${entity}?${ACTIVE}&filter%5Bid%5D=${recordId}`, { a: 7, b: actions['b.value'] }));
      expect(await readRecord(entity, recordId), 'el valor calculado persiste').toMatchObject({ title: 'smart', a: 7, b: 21, c: 'intacto' });
      await drop(value.id);
      expect(await change(5), 'sin workflows no hay acciones').toEqual({});

      // Editability y Visibility: solo cuando A vale 10.
      for (const [type, field, state] of [['SetFieldEditability', 'enabled', 'editability'], ['SetFieldVisibility', 'visible', 'visibility']] as const) {
        const wf = await smart(field, [constant('2', 'number', 10), node('3', 'Equals'), node('4', type, { fieldName: 'c', [field]: false })], [['1.value', '3.value1'], ['2.value', '3.value2'], ['3.equals', '4._trigger'], ['4.success', '9.end']]);
        expect(await change(10), type).toEqual({ [`c.${state}`]: false });
        expect(await change(11), `${type} con otro valor`).toEqual({});
        await drop(wf.id);
      }

      // Validity: B no es válido si A está vacío.
      const message = 'Completa A antes de B';
      await smart('validity', [node('3', 'IsEmpty'), node('4', 'SetFieldValidity', { fieldName: 'b', validity: false, message })], [['1.value', '3.value'], ['3.isEmpty', '4._trigger'], ['4.success', '9.end']]);
      expect(await change(null)).toEqual({ 'b.validity': { valid: false, message } });
      expect(await change(3), 'con A relleno').toEqual({});
    }, 300_000);
  });
});
