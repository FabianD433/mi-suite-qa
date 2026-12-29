/**
 * DatAscend (QA Regression) – Settings › Workflows: cobertura ampliada (Fase 7).
 *
 * WF-API-01 a 03 y TR1182, TR1348 y TR1518 (Fase 10) llevan `@core`: son rápidos, no abren navegador y corren en cada push a `main`. El tag
 * va en cada `it` y no en el `describe`, para no arrastrar al resto. Los demás no llevan tag a propósito: según
 * docs/TEST_SUITES_STRATEGY.md (§1), solo corren en nightly / full. La paginación, el filtro por `type` y el
 * `GET /workflow/{id}` con ids inválidos ya están en tests/APIs.
 *
 * SEGURIDAD DE DATOS: un workflow activo reacciona a los registros de todo el ambiente. Por eso cada workflow de este
 * spec lleva en su disparador un `filter` por el título del registro temporal que lo debe activar, y nunca se activa uno
 * sin ese filtro. Los datos son `qa_e2e_wf_<ts>_*` (workflows, registros de `testEntities().record`, roles y usuarios). Al
 * terminar se borran y se comprueba que no queden. No se cambia el esquema ni se usan self-relations.
 *
 * Comportamiento verificado en QA Regression (2026-12-22):
 *  - El backend genera el id del workflow (ignora el que se envía) y exige un disparador y un End Node, también cuando
 *    el flujo termina en "Throw Error".
 *  - Hook "before" + Error: el alta responde con el status y el mensaje del nodo y el registro no se guarda.
 *  - El duplicado nace inactivo aunque el original esté activo.
 *  - Borrar un workflow borra su historial.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, credentials, startBrowser, waitUntil, type Browser, type Page } from '../support/datascend';
import { testEntities } from '../support/env';
import { TRACK_SCRIPT, resetTracking, trackedRequests, waitForRequest, waitForToast } from '../support/network';
import { FilterDrawer } from '../support/pages/FilterDrawer';
import { clickElement } from '../support/pages/reportDom';
import { SettingsListPage } from '../support/pages/SettingsListPage';
import { loggedInPage, loginWithRetry, navigate } from '../support/session';
import { cleanupStaleQaUsers, deleteOrInactivateUser } from '../support/userFixtures';

const PREFIX = 'qa_e2e_wf_';
/** Los temporales de otras ejecuciones solo se borran pasado este tiempo, para no romper una que esté en curso. */
const STALE_MS = 60 * 60_000;
const { record: ENTITY } = testEntities();
/** Errores internos que nunca deben llegar al cliente. */
const LEAK = /\bselect\b.*\bfrom\b|"dasec"|"public"|TypeError|\bat .*\.(js|ts):\d+/i;

interface WorkflowNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: Record<string, unknown>;
}
interface WorkflowEdge {
  id: string;
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
}
interface Workflow {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}
type WorkflowBody = Omit<Workflow, 'id'> & { id?: string; type?: string; runAsUser?: string | null; createdAt: string; updatedAt: string };
interface Execution {
  id: string;
  status: string;
  triggerSource: string;
}
/** Detalle de `GET /workflow/history/{id}`. */
interface ExecutionDetail extends Execution {
  executionLog: { nodeType: string; error?: string }[];
  triggeredBy: { id: string } | null;
  executedAs: { id: string } | null;
}
interface TempUser {
  id: string;
  token: string;
}
interface Res<T> {
  status: number;
  json: T;
  text: string;
}

// ── Definición de workflows ─────────────────────────────────────────────────────

const node = (id: string, type: string, data: Record<string, unknown> = {}): WorkflowNode => ({ id, type, data, position: { x: Number(id) * 250, y: 0 } });
/** Arista "origen.puerto" → "destino.puerto". */
const edge = (from: string, to: string): WorkflowEdge => {
  const [[source, sourceHandle], [target, targetHandle]] = [from.split('.'), to.split('.')];
  return { id: randomUUID(), source, sourceHandle, target, targetHandle };
};
/** Disparador de registro limitado al registro temporal cuyo título es exactamente `title`. */
const onRecord = (type: 'RecordCreated' | 'RecordUpdated', title: string, hook: 'before' | 'after') =>
  node('1', type, {
    entity: ENTITY.id,
    hook,
    filter: [{ connector: 'AND', condition: { field: ENTITY.textField, operator: 'eq', value: title }, open_parens: 0, close_parens: 0 }],
  });
const onCreated = (title: string, hook: 'before' | 'after') => onRecord('RecordCreated', title, hook);
const textValue = (id: string, value: string) => node(id, 'ConstantValue', { type: 'string', value });
const END = node('9', 'EndNode');

function workflow(name: string, nodes: WorkflowNode[], edges: WorkflowEdge[], active = false): WorkflowBody {
  const now = new Date().toISOString();
  return { name, description: 'Temporal de la suite QA', type: 'Basic', nodes, edges, active, createdAt: now, updatedAt: now };
}
/** Workflow mínimo válido: disparador → End Node, sin efectos. */
const noop = (name: string, title: string, active = false) => workflow(name, [onCreated(title, 'after'), END], [edge('1.record', '9.end')], active);

// ── Cliente y limpieza ──────────────────────────────────────────────────────────

/** API con token propio. Registra lo que crea y `cleanup()` lo borra y comprueba que no quede nada de la ejecución. */
class WorkflowsApi {
  private readonly records = new Set<string>();
  /** Usuarios temporales; `dropUsers()` los borra. */
  readonly users = new Set<string>();
  private readonly roles = new Set<string>();

  private constructor(
    readonly token: string,
    private readonly domain: string,
    /** Prefijo de los nombres y títulos de esta ejecución. */
    readonly run: string,
  ) {}

  static async login(run: string): Promise<WorkflowsApi> {
    const { email, password } = credentials();
    const token = await loginWithRetry(email, password);
    const me = await new WorkflowsApi(token, '', run).call<{ data: { domains: { id: string; name: string; active?: boolean }[] } }>('GET', '/api/v1/users/me');
    const domain = me.json.data.domains.find((d) => d.active !== false && !d.name.startsWith('qa_e2e_'));
    expect(domain, 'la cuenta de QA tiene un dominio activo').toBeDefined();
    const http = new WorkflowsApi(token, domain!.id, run);
    await http.sweepStale();
    return http;
  }

  async call<T = unknown>(method: string, path: string, body?: unknown, token = this.token): Promise<Res<T>> {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(this.domain ? { domain: this.domain } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* body no JSON */
    }
    return { status: res.status, json: json as T, text };
  }

  post = (body: unknown, token?: string) => this.call<{ data: Workflow }>('POST', '/api/v1/workflow', body, token);
  put = (id: string, body: unknown, token?: string) => this.call<{ data: Workflow }>('PUT', `/api/v1/workflow/${id}`, body, token);
  del = (id: string, token?: string) => this.call('DELETE', `/api/v1/workflow/${id}`, undefined, token);
  /** Con un id borrado el backend responde 200 y `data: []` (BUG-04d), no 404. */
  read = (id: string) => this.call<{ data: Workflow | [] }>('GET', `/api/v1/workflow/${id}`);

  async create(body: WorkflowBody): Promise<Workflow> {
    const r = await this.post(body);
    expect(r.status, `crear workflow: ${r.text.slice(0, 300)}`).toBe(201);
    return r.json.data;
  }

  /** Workflows cuyo nombre empieza por `prefix`. */
  async named(prefix: string): Promise<Workflow[]> {
    const r = await this.call<{ data: Workflow[] }>(
      'GET',
      `/api/v1/workflow?limit=100&page=1&key=name&operator=lk&value=${encodeURIComponent(prefix)}&condition=AND&open_parens=0&close_parens=0`,
    );
    expect(r.status, 'listar workflows').toBe(200);
    return r.json.data.filter((w) => w.name.startsWith(prefix));
  }

  async history(id: string): Promise<Execution[]> {
    const r = await this.call<{ data: Execution[] }>('GET', `/api/v1/workflow/${id}/history?limit=20&page=1`);
    expect(r.status, 'historial del workflow').toBe(200);
    return r.json.data;
  }

  /** Espera a que el historial tenga al menos `count` ejecuciones terminadas y lo devuelve; si vence, el último leído. */
  async historyEventually(id: string, count: number, timeout = 15_000): Promise<Execution[]> {
    for (const end = Date.now() + timeout; ; ) {
      const runs = await this.history(id);
      if (runs.filter((x) => /SUCCESS|FAILED/.test(x.status)).length >= count || Date.now() > end) return runs;
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  /** Espera la primera ejecución terminada y devuelve su detalle. */
  async firstExecution(id: string): Promise<ExecutionDetail> {
    const [run] = await this.historyEventually(id, 1);
    expect(run, 'el workflow se ejecutó').toBeDefined();
    const r = await this.call<{ data: ExecutionDetail }>('GET', `/api/v1/workflow/history/${run.id}`);
    expect(r.status, 'detalle de la ejecución').toBe(200);
    return r.json.data;
  }

  /** Rol temporal con permisos `[objeto, acciones]`. */
  async createRole(label: string, permissions: [object: string, actions: string[]][] = []): Promise<string> {
    const r = await this.call<{ data: { id: string }[] }>('POST', '/api/v1/roles/', { item: `${this.run}_role_${label}`, description: 'Temporal de la suite QA', dashboardCustomQuery: '' });
    expect(r.status, `crear rol: ${r.text.slice(0, 200)}`).toBe(201);
    const { id } = r.json.data[0];
    this.roles.add(id);
    if (permissions.length) {
      const idsOf = async (path: string) => new Map((await this.call<{ data: { id: string; item: string }[] }>('GET', path)).json.data.map((x) => [x.item, x.id]));
      const [actions, objects] = [await idsOf('/api/v1/roles/actions'), await idsOf('/api/v1/roles/objects')];
      const rows = permissions.flatMap(([object, names]) => names.map((name) => ({ actionId: actions.get(name), objectId: objects.get(object), active: true, allowed: true })));
      expect(rows.every((p) => p.actionId && p.objectId), 'acciones y objetos de los permisos').toBe(true);
      expect((await this.call('POST', `/api/v1/data-studio/${id}/permission`, { permissions: rows })).status, 'permisos del rol').toBe(200);
    }
    return id;
  }

  /** Usuario temporal con el dominio de la suite y los roles indicados, ya con sesión. */
  async createUser(label: string, roleIds: string[] = []): Promise<TempUser> {
    const email = `${this.run}_${label}@yopmail.com`;
    const password = `Qa!Wf${Date.now() % 100000}x`;
    const r = await this.call<{ data: { id: string } | { id: string }[] }>('POST', '/api/v1/users/', { firstName: 'QA', lastName: `Workflows ${label}`, email, password, active: true });
    expect(r.status, `crear usuario: ${r.text.slice(0, 200)}`).toBe(201);
    const { id } = [r.json.data].flat()[0];
    this.users.add(id);
    expect((await this.call('POST', `/api/v1/domains/${this.domain}/users/${id}`, {})).status, 'asignar dominio').toBe(200);
    for (const roleId of roleIds) expect((await this.call('PUT', `/api/v1/roles/${roleId}/users/${id}`, {})).status, 'asignar rol').toBe(200);
    return { id, token: await loginWithRetry(email, password) };
  }

  /** El tenant tiene pocos cupos de usuario (`max_users_reached`): se liberan al terminar cada test. */
  async dropUsers(): Promise<void> {
    for (const id of this.users) {
      expect((await deleteOrInactivateUser(id, { token: this.token })).outcome, 'usuario temporal').not.toBe('failed');
      this.users.delete(id);
    }
  }

  async rolesOf(userId: string): Promise<string[]> {
    const r = await this.call<{ data: { id: string }[] }>('GET', `/api/v1/users-data/${userId}/roles`);
    expect(r.status, 'roles del usuario').toBe(200);
    return r.json.data.map((x) => x.id).sort();
  }

  patchRecord = (id: string, data: Record<string, unknown>, token?: string) =>
    this.call('PATCH', `/api/v1/entities/${ENTITY.id}?version=active&filter%5Bid%5D=${id}`, data, token);

  async createRecord(title: string, token?: string): Promise<Res<{ data: { id: string }[]; message: string }>> {
    const r = await this.call<{ data: { id: string }[]; message: string }>('POST', `/api/v1/entities/${ENTITY.id}?version=active`, {
      [ENTITY.textField]: title,
      [ENTITY.statusField]: 'Backlog',
    }, token);
    if (r.status === 201) this.records.add(r.json.data[0].id);
    return r;
  }

  async recordData(id: string): Promise<Record<string, unknown>> {
    const r = await this.call<{ data: { data: Record<string, unknown> }[] }>('GET', `/api/v1/entities/${ENTITY.id}/${id}?version=active`);
    expect(r.status, 'leer registro').toBe(200);
    return r.json.data[0].data;
  }

  async recordsTitled(prefix: string): Promise<{ id: string; title: string }[]> {
    const r = await this.call<{ data: { id: string; data: Record<string, unknown> }[] }>(
      'GET',
      `/api/v1/entities/${ENTITY.id}?version=active&limit=50&page=1&key=${ENTITY.textField}&operator=lk&value=${encodeURIComponent(prefix)}&condition=AND&open_parens=0&close_parens=0`,
    );
    expect(r.status, 'listar registros').toBe(200);
    return r.json.data.map((x) => ({ id: x.id, title: String(x.data[ENTITY.textField] ?? '') })).filter((x) => x.title.startsWith(prefix));
  }

  private deleteRecord = (id: string) => this.call('DELETE', `/api/v1/entities/${ENTITY.id}/${id}?version=active`);

  /** Primero los workflows (para que no reaccionen al borrado), después los registros y los roles. */
  async cleanup(): Promise<void> {
    for (const w of await this.named(this.run)) await this.del(w.id);
    for (const id of new Set([...this.records, ...(await this.recordsTitled(this.run)).map((x) => x.id)])) await this.deleteRecord(id);
    const roleStatus = [];
    for (const id of this.roles) {
      await this.call('DELETE', `/api/v1/roles/${id}`);
      roleStatus.push((await this.call('GET', `/api/v1/roles/${id}`)).status);
    }
    expect((await this.named(this.run)).map((w) => w.name), 'workflows temporales sin borrar').toEqual([]);
    expect(await this.recordsTitled(this.run), 'registros temporales sin borrar').toEqual([]);
    expect(roleStatus.filter((s) => s !== 404), 'roles temporales sin borrar').toEqual([]);
  }

  /** Borra lo que dejó una ejecución anterior interrumpida (prefijo y antigüedad). */
  private async sweepStale(): Promise<void> {
    const stale = (name: string) => {
      const ts = name.match(new RegExp(`^${PREFIX}(\\d{13})_`))?.[1];
      return ts !== undefined && Date.now() - Number(ts) > STALE_MS;
    };
    for (const w of await this.named(PREFIX)) if (stale(w.name)) await this.del(w.id);
    for (const r of await this.recordsTitled(PREFIX)) if (stale(r.title)) await this.deleteRecord(r.id);
    const roles = await this.call<{ data: { id: string; item: string }[] }>('GET', '/api/v1/roles/?limit=500&page=1');
    for (const r of roles.json.data) if (stale(r.item)) await this.call('DELETE', `/api/v1/roles/${r.id}`);
  }
}

// ════════════════════════════════════════════════════════════════════════════════
// API
// ════════════════════════════════════════════════════════════════════════════════

describe('Workflows ampliado · API', () => {
  const run = `${PREFIX}${Date.now()}_api`;
  let http: WorkflowsApi;

  beforeAll(async () => {
    http = await WorkflowsApi.login(run);
  });

  afterEach(() => http?.dropUsers());

  afterAll(async () => {
    if (!http) return;
    try {
      await http.dropUsers();
    } finally {
      await http.cleanup();
    }
  });

  it('@core WF-API-01 – ciclo de vida: crear, leer, editar y borrar un workflow básico, y su definición persiste', async () => {
    const body = noop(`${run}_crud`, `${run}_crud_rec`);
    const created = await http.create(body);
    expect(created).toMatchObject({ name: body.name, description: body.description, active: false, nodes: body.nodes, edges: body.edges });
    expect((await http.read(created.id)).json.data).toMatchObject({ id: created.id, name: body.name, nodes: body.nodes, edges: body.edges });

    const nodes = [...body.nodes, node('2', 'ConstantValue', { type: 'string', value: 'editado' })];
    const put = await http.put(created.id, { ...body, id: created.id, name: `${run}_crud_edit`, description: 'editada', nodes });
    expect(put.status, put.text.slice(0, 200)).toBe(200);
    expect((await http.read(created.id)).json.data).toMatchObject({ id: created.id, name: `${run}_crud_edit`, description: 'editada', active: false, nodes });
    expect((await http.named(`${run}_crud`)).map((w) => w.id), 'editar no crea otro workflow').toEqual([created.id]);

    expect((await http.del(created.id)).status).toBe(200);
    expect((await http.read(created.id)).json.data, 'ya no existe').toEqual([]);
    expect(await http.named(`${run}_crud`)).toEqual([]);
  });

  it('@core WF-API-02 – "Record Created" (after) actualiza el registro que cumple el filtro, y desactivado no se ejecuta', async () => {
    const title = `${run}_after`;
    const body = workflow(
      `${run}_wf_after`,
      [
        onCreated(title, 'after'),
        node('2', 'ExtractProperty', { field: 'id', defaultValueType: 'string' }),
        node('3', 'ConstantValue', { type: 'string', value: 'In progress' }),
        node('4', 'ValueToObject', { field: ENTITY.statusField }),
        node('5', 'UpdateRecord', { entity: ENTITY.id }),
        END,
      ],
      [edge('1.record', '2.record'), edge('2.value', '5.recordId'), edge('3.value', '4.value'), edge('4.record', '5.record'), edge('5.record', '9.end')],
      true,
    );
    const wf = await http.create(body);
    const add = async (t: string) => {
      const r = await http.createRecord(t);
      expect(r.status, r.text.slice(0, 200)).toBe(201);
      return r.json.data[0].id;
    };

    // Primero el que no cumple el filtro: cuando termine la ejecución del segundo, la del primero ya constaría.
    const other = await add(`${title}_no`);
    const match = await add(title);
    expect(await http.historyEventually(wf.id, 1), 'una sola ejecución').toEqual([expect.objectContaining({ status: 'SUCCESS', triggerSource: 'RecordCreated' })]);
    expect((await http.recordData(match))[ENTITY.statusField], 'el workflow escribió en el registro').toBe('In progress');
    expect((await http.recordData(other))[ENTITY.statusField], 'el registro fuera del filtro no cambia').toBe('Backlog');

    // Desactivado no se ejecuta. Al reactivarlo y dispararlo otra vez, el historial debe sumar solo esa ejecución.
    expect((await http.put(wf.id, { ...body, id: wf.id, active: false })).json.data.active).toBe(false);
    const whileOff = await add(title);
    expect((await http.put(wf.id, { ...body, id: wf.id, active: true })).json.data.active).toBe(true);
    const whileOn = await add(title);
    expect((await http.historyEventually(wf.id, 2)).map((x) => x.status), 'desactivado no deja ejecución').toEqual(['SUCCESS', 'SUCCESS']);
    expect((await http.recordData(whileOff))[ENTITY.statusField]).toBe('Backlog');
    expect((await http.recordData(whileOn))[ENTITY.statusField]).toBe('In progress');
  });

  it('@core WF-API-03 – "Record Created" (before) + "Throw Error" impide el alta con el status y el mensaje configurados', async () => {
    const title = `${run}_before`;
    const message = 'Bloqueado por la suite QA';
    const wf = await http.create(
      workflow(`${run}_wf_before`, [onCreated(title, 'before'), node('2', 'Error', { message, status: 422 }), END], [edge('1.record', '2.end'), edge('1.record', '9.end')], true),
    );
    const blocked = await http.createRecord(title);
    expect([blocked.status, blocked.json.message], blocked.text.slice(0, 200)).toEqual([422, message]);
    expect(await http.recordsTitled(title), 'el registro no se guarda').toEqual([]);
    expect(await http.historyEventually(wf.id, 1)).toEqual([expect.objectContaining({ status: 'FAILED', triggerSource: 'RecordCreated' })]);

    expect((await http.del(wf.id)).status).toBe(200);
    expect((await http.createRecord(title)).status, 'sin el workflow el alta vuelve a funcionar').toBe(201);
    expect(await http.history(wf.id), 'el historial se borra con el workflow').toEqual([]);
  });

  it('WF-API-04 – una definición inválida responde 400 sin errores internos y no crea nada', async () => {
    const ok = noop(`${run}_invalid`, `${run}_invalid_rec`);
    const [trigger, end] = ok.nodes;
    const constant = node('2', 'ConstantValue', { type: 'string', value: 'x' });
    const extract = node('3', 'ExtractProperty', { field: 'id', defaultValueType: 'string' });
    const cases: [label: string, body: unknown, error: RegExp][] = [
      ['sin name', { ...ok, name: undefined }, /bad_request/],
      ['name vacío', { ...ok, name: '' }, /bad_request/],
      ['sin nodos', { ...ok, nodes: [], edges: [] }, /no_nodes_provided/],
      ['sin disparador', { ...ok, nodes: [constant, end], edges: [edge('2.value', '9.end')] }, /at least one trigger node/],
      ['sin End Node', { ...ok, nodes: [trigger, extract], edges: [edge('1.record', '3.record')] }, /must contain an End node/],
      ['nodo de tipo desconocido', { ...ok, nodes: [trigger, end, node('2', 'QaNoExiste')] }, /unknown type 'QaNoExiste'/],
      ['arista a un nodo que no existe', { ...ok, edges: [edge('1.record', '77.end')] }, /invalid target node '77'/],
    ];
    for (const [label, body, error] of cases) {
      const r = await http.post(body);
      expect(r.status, `${label} → ${r.text.slice(0, 200)}`).toBe(400);
      expect(r.text, label).toMatch(error);
      expect(r.text, `${label}: sin errores internos`).not.toMatch(LEAK);
    }
    expect(await http.named(`${run}_invalid`)).toEqual([]);
  });

  // BUG-14 (tests/APIs/BACKEND_BUGS_REPORT.md; qaregression, 2026-12-22): `POST /workflow` no valida `type` (enum Basic | Entity en su OpenAPI)
  // y responde 500 `status_messages.internal_server_error` en vez de 400. El mismo body con `type: 'Basic'` da 201
  // (WF-API-01). También da 500 un `id` que no es UUID. Cuando se corrija, este test fallará: cambiar `it.fails` por `it`.
  it.fails('WF-API-05 – POST /workflow con un `type` fuera del enum responde 400 (BUG-14: hoy 500)', async () => {
    const r = await http.post({ ...noop(`${run}_type`, `${run}_type_rec`), type: 'QaInvalid' });
    expect(r.status, r.text.slice(0, 200)).toBe(400);
  });

  it('WF-API-06 – un usuario sin roles no puede leer, crear, editar, duplicar ni borrar workflows', async () => {
    const body = noop(`${run}_perm`, `${run}_perm_rec`);
    const wf = await http.create(body);

    await cleanupStaleQaUsers({ token: http.token });
    const email = `${run}@yopmail.com`;
    const password = `Qa!Wf${Date.now() % 100000}x`;
    const user = await http.call<{ data: { id: string } | { id: string }[] }>('POST', '/api/v1/users/', { firstName: 'QA', lastName: 'Workflows sin rol', email, password, active: true });
    expect(user.status, `crear usuario: ${user.text.slice(0, 200)}`).toBe(201);
    const userId = [user.json.data].flat()[0].id;
    http.users.add(userId);
    expect((await http.call<{ data: unknown[] }>('GET', `/api/v1/users-data/${userId}/roles`)).json.data, 'el usuario no tiene roles').toEqual([]);
    const token = await loginWithRetry(email, password);
    // Control: el token sirve, así que los 403 de abajo son por permisos.
    expect((await http.call('GET', '/api/v1/users/me', undefined, token)).status).toBe(200);

    const attempts: [label: string, res: Res<unknown>][] = [
      ['listar', await http.call('GET', '/api/v1/workflow?limit=1&page=1', undefined, token)],
      ['leer', await http.call('GET', `/api/v1/workflow/${wf.id}`, undefined, token)],
      ['historial', await http.call('GET', '/api/v1/workflow/history?limit=1&page=1', undefined, token)],
      ['crear', await http.post(noop(`${run}_perm_new`, `${run}_perm_rec`), token)],
      ['editar', await http.put(wf.id, { ...body, id: wf.id, name: `${run}_perm_hacked` }, token)],
      ['duplicar', await http.call('POST', `/api/v1/workflow/${wf.id}/duplicate`, { name: `${run}_perm_copy` }, token)],
      ['borrar', await http.del(wf.id, token)],
    ];
    expect(attempts.map(([label, r]) => [label, r.status])).toEqual(attempts.map(([label]) => [label, 403]));
    expect((await http.named(`${run}_perm`)).map((w) => [w.id, w.name]), 'el workflow sigue intacto y no hay otros').toEqual([[wf.id, body.name]]);
  });

  it('@core TR1182 – "Record Updated" + "Send Notification" crea una notificación de tipo workflow que enlaza el registro', async () => {
    const title = `${run}_notify`;
    const text = `Aviso ${title}`;
    const user = await http.createUser('notified', [await http.createRole('notified', [['notification', ['Get Own']]])]);
    const wf = await http.create(
      workflow(
        `${run}_wf_notify`,
        [
          onRecord('RecordUpdated', title, 'after'),
          node('2', 'ExtractProperty', { field: 'id', defaultValueType: 'string' }),
          textValue('3', text),
          textValue('4', ENTITY.id),
          textValue('5', user.id),
          node('6', 'SendNotification'),
          END,
        ],
        [edge('1.record', '2.record'), edge('2.value', '6.recordId'), edge('3.value', '6.body'), edge('4.value', '6.entityId'), edge('5.value', '6.userId'), edge('6.success', '9.end')],
        true,
      ),
    );
    const mine = async () => {
      const r = await http.call<{ data: { type: string; body: string; entityId: string; recordId: string }[] }>('GET', '/api/v1/notifications?limit=50&page=1', undefined, user.token);
      expect(r.status, 'notificaciones del usuario').toBe(200);
      return r.json.data.filter((n) => n.type === 'workflow');
    };
    const recordId = (await http.createRecord(title)).json.data[0].id;
    expect(await mine(), 'el alta no notifica').toEqual([]);

    expect((await http.patchRecord(recordId, { [ENTITY.statusField]: 'In progress' })).status).toBe(200);
    expect(await http.firstExecution(wf.id)).toMatchObject({ status: 'SUCCESS', triggerSource: 'RecordUpdated' });
    expect(await mine()).toEqual([expect.objectContaining({ body: text, entityId: ENTITY.id, recordId })]);
  });

  it('@core @security TR1348 – con "Run As User" el workflow usa los permisos de ese usuario; sin él, los de quien lo dispara', async () => {
    const objects = await http.call<{ data: { id: string; objectName: string }[] }>('GET', '/api/v1/entities/?version=active');
    const objectName = objects.json.data.find((e) => e.id === ENTITY.id)!.objectName;
    // Puede crear registros, pero no editar el de otra persona.
    const limited = await http.createUser('limited', [await http.createRole('limited', [[objectName, ['Create', 'Get Own']]])]);
    const adminId = (await http.call<{ data: { id: string } }>('GET', '/api/v1/users/me')).json.data.id;
    const target = (await http.createRecord(`${run}_runas_target`)).json.data[0].id;
    expect((await http.patchRecord(target, { [ENTITY.statusField]: 'Done' }, limited.token)).status, 'control: sin permiso de edición').toBe(403);

    const trigger = async (label: string, status: string, runAsUser: string | null) => {
      const title = `${run}_runas_${label}`;
      const body = workflow(
        `${run}_wf_runas_${label}`,
        [onCreated(title, 'after'), textValue('2', target), textValue('3', status), node('4', 'ValueToObject', { field: ENTITY.statusField }), node('5', 'UpdateRecord', { entity: ENTITY.id }), END],
        [edge('1.record', '2._trigger'), edge('2.value', '5.recordId'), edge('3.value', '4.value'), edge('4.record', '5.record'), edge('5.record', '9.end')],
        true,
      );
      const wf = await http.create({ ...body, runAsUser });
      expect((await http.createRecord(title, limited.token)).status, 'alta con el usuario limitado').toBe(201);
      const { status: result, triggeredBy, executedAs } = await http.firstExecution(wf.id);
      return { result, triggeredBy: triggeredBy?.id, executedAs: executedAs?.id, target: (await http.recordData(target))[ENTITY.statusField] };
    };
    expect(await trigger('none', 'Done', null)).toEqual({ result: 'FAILED', triggeredBy: limited.id, executedAs: limited.id, target: 'Backlog' });
    expect(await trigger('admin', 'In progress', adminId)).toEqual({ result: 'SUCCESS', triggeredBy: limited.id, executedAs: adminId, target: 'In progress' });
  });

  /**
   * TR1518 – nodo Role Manager con ids que no existen. El paso del caso manual que intenta quitar al último administrador
   * NO se automatiza: si la protección fallara, dejaría el ambiente sin administrador. Aquí solo se usan un rol y un usuario
   * temporales, y siempre la acción "add".
   */
  describe('TR1518 – Role Manager con ids inexistentes', () => {
    const UNKNOWN = '00000000-0000-4000-8000-00000000dead';
    const seen = {} as Record<'unknownUser' | 'unknownRole' | 'valid', { result: string; error: string; roles: string[] }>;
    let roleId = '';

    // Las ejecuciones van aquí para que un fallo de preparación no cuente como "expected fail" en BUG-17.
    beforeAll(async () => {
      roleId = await http.createRole('managed');
      const { id: userId } = await http.createUser('managed');
      for (const [key, user, role] of [['unknownUser', UNKNOWN, roleId], ['unknownRole', userId, UNKNOWN], ['valid', userId, roleId]] as const) {
        const title = `${run}_rm_${key}`;
        const wf = await http.create(
          workflow(
            `${run}_wf_rm_${key}`,
            [onCreated(title, 'after'), textValue('2', user), textValue('3', role), node('4', 'RoleManager', { roleManager: { action: 'add' } }), END],
            [edge('1.record', '2._trigger'), edge('2.value', '4.userId'), edge('3.value', '4.roleId'), edge('4.success', '9.end')],
            true,
          ),
        );
        expect((await http.createRecord(title)).status).toBe(201);
        const { status, executionLog } = await http.firstExecution(wf.id);
        seen[key] = { result: status, error: executionLog.find((n) => n.nodeType === 'RoleManager')?.error ?? '', roles: await http.rolesOf(userId) };
      }
    });

    it('@core @security TR1518 – falla sin cambiar roles si el usuario o el rol no existen; con ids válidos asigna el rol', () => {
      expect(seen.unknownUser).toMatchObject({ result: 'FAILED', roles: [] });
      expect(seen.unknownRole).toMatchObject({ result: 'FAILED', roles: [], error: expect.stringMatching(/not found/i) });
      expect(seen.unknownRole.error, 'sin errores internos').not.toMatch(LEAK);
      expect(seen.valid).toEqual({ result: 'SUCCESS', error: '', roles: [roleId] });
    });

    // BUG-17 (tests/APIs/BACKEND_BUGS_REPORT.md; qaregression, 2026-12-29): con un usuario inexistente el historial muestra el
    // INSERT de PostgreSQL con esquema, tabla y columnas. Cuando se corrija, este test fallará: cambiar `it.fails` por `it`.
    it.fails('@core @security TR1518 – con un usuario inexistente el error lo explica y no expone SQL (BUG-17)', () => {
      expect(seen.unknownUser.error).not.toMatch(LEAK);
    });
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// UI
// ════════════════════════════════════════════════════════════════════════════════

/**
 * El editor avisa con `beforeunload` al salir con cambios y eso aborta la navegación del test. Se neutraliza solo en este
 * spec (el aviso no se prueba aquí). Debe registrarse antes que el de la app.
 */
const NO_UNLOAD_PROMPT = `window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true);`;

describe('Workflows ampliado · UI', () => {
  const run = `${PREFIX}${Date.now()}_ui`;
  const EDITOR = {
    /** El campo Name del editor no tiene id ni name: es el primer campo que no es el buscador de nodos. */
    name: 'input.form-control-sm:not([placeholder])',
    active: 'input.form-check-input[type=checkbox]',
    save: '#save-button',
  };
  const WARNINGS = ['Missing Trigger Node', 'Missing End Node', 'Missing Name'];
  let b: Browser;
  let page: Page;
  let http: WorkflowsApi;
  let list: SettingsListPage;

  /** Estado del editor: avisos visibles, casilla Active y botón Save. */
  const editorState = async () =>
    JSON.parse(
      await page.evaluate<string>(`JSON.stringify({
        warnings: ${JSON.stringify(WARNINGS)}.filter(t => document.body.innerText.includes(t)),
        active: document.querySelector('${EDITOR.active}')?.checked,
        canSave: document.querySelector('${EDITOR.save}')?.disabled === false,
      })`),
    ) as { warnings: string[]; active: boolean; canSave: boolean };

  const openEditor = async (path: string, name: string) => {
    await navigate(page, path);
    await waitUntil(page, `document.querySelector('${EDITOR.save}') && document.querySelector('${EDITOR.name}')?.value === ${JSON.stringify(name)}`, 20_000);
    await page.wait(500);
  };

  /** Abre el listado y lo filtra por "Name" Like `name`. */
  async function showOnly(name: string): Promise<void> {
    await list.goto();
    const drawer = new FilterDrawer(page);
    await drawer.addCondition({ field: 'Name', operator: 'Like', value: name, input: { name: 'name' } });
    await resetTracking(page);
    await drawer.apply();
    const req = await waitForRequest(page, 'GET', /^\/api\/v1\/workflow\?.*key=name&operator=lk/);
    expect(req.status).toBe(200);
    await list.waitForLoaded();
  }

  beforeAll(async () => {
    b = await startBrowser();
    page = await loggedInPage(b, { initScript: `${NO_UNLOAD_PROMPT}\n${TRACK_SCRIPT}` });
    http = await WorkflowsApi.login(run);
    list = new SettingsListPage(page, { path: '/settings/workflows', listApi: '/api/v1/workflow?' });
  });

  afterAll(async () => {
    await b?.stop();
    await http?.cleanup();
  });

  it('WF-UI-01 – el editor exige disparador, End Node y nombre; renombrar y activar se guarda y se ve en el listado filtrado', async () => {
    await openEditor('/settings/workflows/create', '');
    expect(await editorState(), 'workflow nuevo y vacío').toMatchObject({ warnings: WARNINGS, canSave: false });

    const wf = await http.create(noop(`${run}_edit`, `${run}_edit_rec`));
    const neighbour = await http.create(noop(`${run}_vecino`, `${run}_vecino_rec`));
    await openEditor(`/settings/workflows/${wf.id}/edit`, wf.name);
    expect(await editorState()).toEqual({ warnings: [], active: false, canSave: true });

    await page.find(EDITOR.name).clear();
    await waitUntil(page, `document.querySelector('${EDITOR.save}').disabled`, 5_000);
    expect(await editorState(), 'sin nombre').toEqual({ warnings: ['Missing Name'], active: false, canSave: false });

    const renamed = `${run}_edit_renombrado`;
    await page.find(EDITOR.name).fill(renamed);
    await page.find(EDITOR.active).click();
    await waitUntil(page, `!document.querySelector('${EDITOR.save}').disabled`, 5_000);
    expect(await editorState()).toEqual({ warnings: [], active: true, canSave: true });
    await resetTracking(page);
    await page.find(EDITOR.save).click();
    await waitForToast(page, 'Workflow saved successfully');
    const writes = (await trackedRequests(page)).filter((r) => r.method !== 'GET');
    expect(writes.map((r) => [r.method, r.url, r.status]), 'un único PUT').toEqual([['PUT', `/api/v1/workflow/${wf.id}`, 200]]);
    expect((await http.read(wf.id)).json.data).toMatchObject({ name: renamed, active: true, nodes: wf.nodes.map(({ id, type, data }) => ({ id, type, data })) });

    await showOnly(run);
    expect((await list.rowIds()).sort(), 'los dos workflows de la ejecución').toEqual([wf.id, neighbour.id].sort());
    expect([await list.cellText(wf.id, '1'), await list.cellText(wf.id, '4'), await list.cellText(neighbour.id, '4')]).toEqual([renamed, 'Yes', 'No']);
    await showOnly(renamed);
    expect(await list.rowIds(), 'el filtro deja solo el renombrado').toEqual([wf.id]);
  });

  it('TR1354 – "Duplicate" exige un nombre y crea una copia inactiva con la misma definición', async () => {
    const original = await http.create(noop(`${run}_original`, `${run}_original_rec`, true));
    await showOnly(original.name);
    expect(await list.openRowMenu(original.id)).toEqual(['Edit', 'Duplicate', 'Delete']);
    await clickElement(
      page,
      `(() => { const m = [...document.querySelectorAll('${SettingsListPage.LIST_SEL.menuItem}')].find(m => m.innerText.trim() === 'Duplicate'); return m.querySelector('a, button') ?? m; })()`,
      'la opción "Duplicate"',
    );

    const input = '#duplicateWorkflowName';
    const confirm = `document.querySelector('.modal.show .modal-footer .btn-primary')`;
    await waitUntil(page, `document.querySelector('.modal.show ${input}')`, 5_000);
    expect(await page.evaluate<string>(`document.querySelector('${input}').value`), 'nombre propuesto').toBe(`${original.name} - copy`);
    await page.find(input).clear();
    await waitUntil(page, `document.querySelector('${input}').value === ''`, 3_000);
    expect(await page.evaluate<boolean>(`${confirm}.disabled`), '"Duplicate" sin nombre').toBe(true);

    const copyName = `${run}_original_copia`;
    await page.find(input).fill(copyName);
    await waitUntil(page, `!${confirm}.disabled`, 3_000);
    await resetTracking(page);
    await clickElement(page, confirm, 'el botón "Duplicate" del modal');
    await waitForToast(page, `Workflow ${copyName} duplicated successfully.`);
    const posts = (await trackedRequests(page)).filter((r) => r.method === 'POST');
    expect(posts.map((r) => [r.url, r.status]), 'un único POST').toEqual([[`/api/v1/workflow/${original.id}/duplicate`, 201]]);

    const [copy] = await http.named(copyName);
    expect(copy).toMatchObject({ active: false, description: original.description, nodes: original.nodes, edges: original.edges });
    expect(copy.id).not.toBe(original.id);
    expect((await http.read(original.id)).json.data, 'el original no cambia').toMatchObject({ name: original.name, active: true });
    await list.waitForRow(copy.id);
    expect([await list.cellText(copy.id, '1'), await list.cellText(copy.id, '4')]).toEqual([copyName, 'No']);
  });
});
