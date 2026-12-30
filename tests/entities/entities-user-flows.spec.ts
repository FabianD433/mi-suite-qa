/**
 * DatAscend (QA Regression) – Entities: flujos de usuario sobre un registro (Fase 10, bloque P3).
 *
 * Casos del Test Run "Regression Test - DatAscend V 1.6.0": TR1159 (cambio de owner), TR1264 (mención con "@"), TR1414 y
 * TR1415 (filtros guardados compartidos), TR1587 y TR1590 (subir, ver y descargar archivos).
 *
 * Solo nightly (`@studio-schema`, con `DATASCEND_ALLOW_SCHEMA_CHANGES=true`): crea una entidad con texto, imagen y archivos.
 *
 * Datos: entidad `qa_e2e_uf_<ts>`, rol `qa_e2e_role_uf_<ts>` y usuarios `qa_e2e_uf_<ts>_{a,b}`, todos temporales. A y B
 * tienen el mismo rol, con todos los permisos sobre la entidad y sobre `saved_filters`: así, lo que B no puede hacer con un
 * filtro de A se debe a que no es su creador. La cuenta de QA solo actúa como el "tercer usuario" de TR1159.
 *
 * TR1264 falló en el run manual, pero no se reproduce (2026-12-30). El menú de menciones solo aparece si el atributo tiene
 * `canReferenceUsers: true` y el usuario tiene "Get" sobre `user`; sin eso, "@" es texto normal.
 *
 * TR1415: los pasos del CSV dicen "User A" en todos, pero el título y el resultado esperado hablan de quien no es el dueño;
 * el filtro lo modifica User B.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, startBrowser, waitUntil, type Browser, type Page } from '../support/datascend';
import { activeTargetEnv, requireEnv } from '../support/env';
import { TRACK_SCRIPT, resetTracking, trackedRequests, waitForToast } from '../support/network';
import { EntityRecordsPage } from '../support/pages/EntityRecordsPage';
import { FILTER_SEL, FilterDrawer } from '../support/pages/FilterDrawer';
import { NOTIF_SEL, NotificationsDrawer } from '../support/pages/NotificationsDrawer';
import { RecordActionsPage } from '../support/pages/RecordActionsPage';
import { SavedFiltersMenu } from '../support/pages/SavedFiltersMenu';
import { loggedInPage, loginWithRetry, navigate } from '../support/session';
import { cleanupStaleQaUsers, deleteOrInactivateUser } from '../support/userFixtures';

const ENABLED = process.env.DATASCEND_ALLOW_SCHEMA_CHANGES === 'true' && activeTargetEnv() === 'qaregression';

const stamp = Date.now();
const ENTITY = { name: `qa_e2e_uf_${stamp}`, label: `QA UF ${stamp}` };
const ROLE = `qa_e2e_role_uf_${stamp}`;
/** Únicas entidades y roles que este spec puede borrar. */
const TEMP = /^qa_e2e_(?:role_)?uf_(\d{13})$/;
/** Los de otra ejecución solo se borran pasado este tiempo, para no romper una que esté en curso. */
const STALE_MS = 60 * 60_000;
const mine = (name: string) => {
  const ts = Number(name.match(TEMP)?.[1] ?? NaN);
  return ts === stamp || Date.now() - ts > STALE_MS;
};

/** La app avisa con `beforeunload` al dejar un formulario con cambios, y eso aborta la navegación del test. */
const NO_UNLOAD_PROMPT = `window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true);`;
const ACTIVE = 'version=active';

type Who = 'admin' | 'a' | 'b';
type Data = Record<string, unknown>;
interface User {
  id: string;
  name: string;
  email: string;
  password: string;
}
interface Res<T = any> {
  status: number;
  json: T;
  text: string;
}
interface Notification {
  id: string;
  type: string;
  body: string;
  link: string | null;
  recordId: string;
}
interface SavedFilter {
  id: string;
  name: string;
  ownerId: string;
  isShared: boolean;
  configJson: { condition: { field: string; operator: string; value: string } }[];
}

let b: Browser;
let domain = '';
let entityId = '';
let roleId = '';
const tokens = {} as Record<Who, string>;
const users = {} as Record<'a' | 'b', User>;
const pages: Partial<Record<Who, Page>> = {};
/** Archivos subidos (ids de `stored_file`), para descartarlos al terminar. */
const uploads = new Set<string>();

// ── API ─────────────────────────────────────────────────────────────────────────

async function call<T = any>(who: Who, method: string, path: string, body?: unknown): Promise<Res<T>> {
  const res = await fetch(`${BASE_URL}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/json', ...(domain ? { domain } : {}) },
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

const listEntities = async (): Promise<{ id: string; objectName: string }[]> => (await ok('listar entidades', call('admin', 'GET', `/entities/?${ACTIVE}`))).data;
const listRoles = async (): Promise<{ id: string; item: string }[]> => (await ok('listar roles', call('admin', 'GET', '/roles/?limit=500&page=1'))).data;

/** Registro creado por A, que queda como su owner. */
const addRecord = async (title: string, data: Data = {}): Promise<string> => first(await ok(`alta de ${title}`, call('a', 'POST', `/entities/${entityId}?${ACTIVE}`, { title, ...data }))).id;
const readRecord = async (id: string): Promise<{ data: Data; owner?: string }> => first(await ok(`leer ${id}`, call('admin', 'GET', `/entities/${entityId}/${id}?${ACTIVE}`)));

const savedFilters = async (who: Who): Promise<SavedFilter[]> => (await ok('filtros guardados', call(who, 'GET', `/entities/${entityId}/saved-filters`))).data;
const hours = (f: SavedFilter) => f.configJson.map((c) => [c.condition.field, c.condition.operator, c.condition.value]);

/** Notificaciones del usuario sobre un registro. */
const notificationsOf = async (who: Who, recordId: string): Promise<Notification[]> =>
  ((await ok('notificaciones', call(who, 'GET', '/notifications?limit=50&page=1'))).data as Notification[]).filter((n) => n.recordId === recordId);

async function waitForNotification(who: Who, recordId: string, body: string): Promise<Notification> {
  for (const end = Date.now() + 30_000; ; ) {
    const list = await notificationsOf(who, recordId);
    const hit = list.find((n) => n.body.includes(body));
    if (hit) return hit;
    if (Date.now() > end) throw new Error(`No llegó a ${who} la notificación "${body}". Recibidas: ${JSON.stringify(list.map((n) => n.body))}`);
    await new Promise((r) => setTimeout(r, 1_000));
  }
}

// ── Datos temporales ────────────────────────────────────────────────────────────

async function createEntity(): Promise<void> {
  const field = (name: string, label: string, type: string, extra: Data = {}) => ({ name, label, type, required: false, indexable: false, editable: true, comments: '', len: 0, size: 0, ...extra });
  const r = await call('admin', 'POST', `/entities/?${ACTIVE}`, {
    object_name: ENTITY.name,
    object_label: ENTITY.label,
    listAs: ['title'],
    fields: [
      field('id', 'id', 'integer', { required: true, indexable: true, editable: false }),
      field('title', 'Title', 'string', { required: true, indexable: true }),
      field('hours', 'Hours Spent', 'integer'),
      field('body', 'Body', 'text', { canReferenceUsers: true }),
      field('photo', 'Photo', 'image'),
      field('doc', 'Document', 'file'),
      field('video', 'Video', 'file'),
    ],
  });
  entityId = (await listEntities()).find((e) => e.objectName === ENTITY.name)?.id ?? '';
  expect(entityId, `crear ${ENTITY.name}: ${r.status} ${r.text.slice(0, 200)}`).not.toBe('');
}

async function createRole(): Promise<void> {
  roleId = first(await ok('crear rol', call('admin', 'POST', '/roles/', { item: ROLE, description: 'Temporal de la suite QA', dashboardCustomQuery: '' }))).id;
  const [actions, objects] = [(await ok('acciones', call('admin', 'GET', '/roles/actions'))).data, (await ok('objetos', call('admin', 'GET', '/roles/objects'))).data] as { id: string; item: string }[][];
  const all = ['Get', 'Create', 'Update', 'Delete'];
  const grants = { [ENTITY.name]: all, saved_filters: all, entity: ['Get'], user: ['Get', 'Update Own'], notification: ['Get Own', 'Update Own'] };
  const id = (list: { id: string; item: string }[], item: string) => {
    const found = list.find((x) => x.item === item);
    if (!found) throw new Error(`No existe "${item}" en los permisos`);
    return found.id;
  };
  const permissions = Object.entries(grants).flatMap(([object, names]) => names.map((a) => ({ actionId: id(actions, a), objectId: id(objects, object), active: true, allowed: true })));
  await ok('permisos del rol', call('admin', 'POST', `/data-studio/${roleId}/permission`, { permissions }));
}

async function createUser(who: 'a' | 'b'): Promise<void> {
  const [firstName, lastName] = [`QaUf${who.toUpperCase()}`, `Tmp${stamp}`];
  const [email, password] = [`qa_e2e_uf_${stamp}_${who}@yopmail.com`, `Qa!${Math.random().toString(36).slice(2, 10)}A9`];
  const { id } = first(await ok('crear usuario', call('admin', 'POST', '/users/', { firstName, lastName, email, password, active: true })));
  users[who] = { id, name: `${firstName} ${lastName}`, email, password };
  await ok('asignar dominio', call('admin', 'POST', `/domains/${domain}/users/${id}`, {}));
  await ok('asignar rol', call('admin', 'PUT', `/roles/${roleId}/users/${id}`, {}));
  tokens[who] = await loginWithRetry(email, password);
}

/** Borra todo lo temporal y falla, al final, con la lista de lo que haya quedado. */
async function cleanup(): Promise<void> {
  const left: string[] = [];
  const attempt = (what: string, fn: () => Promise<unknown>) => fn().catch((e: Error) => left.push(`${what}: ${e.message.replace(/\s+/g, ' ')}`));

  for (const who of ['a', 'b'] as const) {
    if (!entityId || !tokens[who]) continue;
    await attempt(`filtros de ${who}`, async () => {
      for (const f of await savedFilters(who)) if (f.ownerId === users[who].id) await call(who, 'DELETE', `/saved-filters/${f.id}`);
      expect((await savedFilters(who)).filter((f) => f.ownerId === users[who].id).map((f) => f.name)).toEqual([]);
    });
  }
  await attempt('entidades', async () => {
    for (const e of (await listEntities()).filter((x) => mine(x.objectName))) {
      const list = await call('admin', 'GET', `/entities/${e.id}?${ACTIVE}&page=1&limit=100`);
      // Un archivo solo se puede descartar si ningún registro ni revisión lo usa: el historial está desactivado (ver
      // `beforeAll`) y aquí se vacían los campos.
      if (e.id === entityId && uploads.size) {
        for (const r of list.json?.data ?? []) await call('admin', 'PATCH', `/entities/${e.id}?${ACTIVE}&filter%5Bid%5D=${r.id}`, { photo: null, doc: null, video: null });
        for (const id of uploads) if ((await call('admin', 'DELETE', `/files/${id}/discard`)).status < 300) uploads.delete(id);
      }
      for (const r of list.json?.data ?? []) await call('admin', 'DELETE', `/entities/${e.id}/${r.id}?${ACTIVE}`);
      const del = await call('admin', 'DELETE', `/entities/?${ACTIVE}&entities=${e.id}`);
      if ((await call('admin', 'GET', `/entities/${e.id}/fields?${ACTIVE}`)).status !== 404) left.push(`entidad ${e.objectName} (DELETE → ${del.status})`);
    }
    const objects: { item: string }[] = (await ok('objetos de permisos', call('admin', 'GET', '/roles/objects'))).data;
    left.push(...objects.filter((o) => mine(o.item)).map((o) => `objeto de permisos ${o.item}`));
  });
  for (const u of Object.values(users)) {
    await attempt(`usuario ${u.email}`, async () => {
      const r = await deleteOrInactivateUser(u.id, { token: tokens.admin });
      if (r.outcome === 'failed') throw new Error(r.detail);
    });
  }
  await attempt('roles', async () => {
    for (const r of (await listRoles()).filter((x) => mine(x.item))) await call('admin', 'DELETE', `/roles/${r.id}`);
    left.push(...(await listRoles()).filter((x) => mine(x.item)).map((r) => `rol ${r.item}`));
  });
  if (uploads.size) left.push(`archivos ${[...uploads].join(', ')}`);
  if (left.length) throw new Error(`Limpieza incompleta: ${left.join(' · ')}`);
}

// ── UI ──────────────────────────────────────────────────────────────────────────

/** Página con la sesión del usuario; se reutiliza entre tests. */
async function as(who: Who): Promise<Page> {
  pages[who] ??= await loggedInPage(b, { initScript: `${NO_UNLOAD_PROMPT}\n${TRACK_SCRIPT}`, ...(who === 'admin' ? {} : { email: users[who].email, password: users[who].password }) });
  return pages[who];
}

const recordsOf = (page: Page) => new EntityRecordsPage(page, entityId, ENTITY.label);

/** Abre la edición desde el listado y espera a que cargue el registro ("Update" vuelve a la página anterior del historial). */
async function openEdit(page: Page, id: string, title: string): Promise<RecordActionsPage> {
  await recordsOf(page).goto();
  await recordsOf(page).openEdit(id);
  await waitUntil(page, `document.querySelector('.main-content [name="title"]')?.value === ${JSON.stringify(title)}`, 20_000);
  await page.wait(1000);
  return new RecordActionsPage(page);
}

/** "Update": guarda y vuelve al listado. */
async function update(page: Page): Promise<void> {
  await recordsOf(page).update();
  await recordsOf(page).waitForLoaded();
}

/** Valor de "Hours Spent" en el drawer de filtros abierto. */
const drawerHours = async (page: Page): Promise<string> => {
  const input = `document.querySelector('${FILTER_SEL.drawer} input[name="hours"]')`;
  await waitUntil(page, `${input}?.value`, 10_000);
  return page.evaluate<string>(`${input}.value`);
};

// ────────────────────────────────────────────────────────────────────────────────

describe.skipIf(!ENABLED)('Entities · flujos de usuario: owner, menciones, filtros guardados y archivos @studio-schema', () => {
  let dir = '';

  beforeAll(async () => {
    tokens.admin = await loginWithRetry(requireEnv('DATASCEND_EMAIL'), requireEnv('DATASCEND_PASSWORD'));
    const domains = (await ok('dominios', call('admin', 'GET', '/domains/?limit=100&page=1'))).data as { id: string; name: string; active: boolean }[];
    domain = domains.find((d) => d.name === 'Multiplied' && d.active)?.id ?? '';
    expect(domain, 'dominio "Multiplied" activo').not.toBe('');
    await cleanup(); // restos de ejecuciones interrumpidas
    await cleanupStaleQaUsers({ token: tokens.admin });
    dir = mkdtempSync(join(tmpdir(), 'qa-uf-'));

    await createEntity();
    // Sin historial: una revisión retendría para siempre los archivos subidos (`DELETE /files/<id>/discard` → 409).
    await ok('desactivar el historial', call('admin', 'PUT', `/entities/${entityId}?${ACTIVE}`, { properties: { revisionTracking: false } }));
    await createRole();
    await createUser('a');
    await createUser('b');
    b = await startBrowser();
  }, 600_000);

  afterAll(async () => {
    try {
      await b?.stop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    } finally {
      if (tokens.admin) await cleanup();
    }
  }, 300_000);

  // ── Owner ──────────────────────────────────────────────────────────────────────

  it('TR1159 – el owner cede su registro: la edición muestra al nuevo owner, solo él recibe el aviso y puede entrar', async () => {
    const id = await addRecord('qa_uf_owner');
    const page = await as('a');
    const actions = await openEdit(page, id, 'qa_uf_owner');
    expect(await actions.owner()).toBe(users.a.name);
    expect(await actions.openMenu()).toEqual(expect.arrayContaining(['Change Domain', 'Change Owner', 'Delete']));
    const modal = await actions.openChangeOwner();
    expect(modal).toMatchObject({ title: 'Change Owner', current: users.a.name, buttons: ['Cancel', 'Save'] });
    expect(modal.options).toEqual(expect.arrayContaining([users.a.name, users.b.name]));

    await actions.saveOwner(users.b.id);
    await actions.waitForOwner(users.b.name);
    expect(await page.evaluate<string>('location.pathname'), 'sigue en la edición').toBe(`/dashboard/entity/${entityId}/${id}`);

    const notice = await waitForNotification('b', id, 'You are now the owner of a record');
    expect(notice.body).toContain(users.a.name);
    expect((await notificationsOf('a', id)).filter((n) => /owner/.test(n.body)), 'quien hace el cambio no recibe aviso').toEqual([]);

    // El nuevo owner entra a la aplicación y ve el registro como suyo.
    const pageB = await as('b');
    expect(await pageB.evaluate<string>('location.pathname')).toMatch(/^\/dashboard/);
    expect(await (await openEdit(pageB, id, 'qa_uf_owner')).owner()).toBe(users.b.name);
  }, 180_000);

  it('TR1159 – si el owner lo cambia un tercero, avisa al nuevo y al anterior', async () => {
    const id = await addRecord('qa_uf_owner3');
    // Por la URL: la cuenta de QA entra en otro dominio, y la app cambia al del registro al abrirlo.
    const page = await as('admin');
    await navigate(page, `/dashboard/entity/${entityId}/${id}`);
    const actions = new RecordActionsPage(page);
    await actions.waitForOwner(users.a.name);
    await actions.openMenu();
    expect((await actions.openChangeOwner()).current).toBe(users.a.name);
    await actions.saveOwner(users.b.id);
    await actions.waitForOwner(users.b.name);
    await waitForNotification('b', id, 'You are now the owner of a record');
    await waitForNotification('a', id, 'You are no longer the owner of a record');
  }, 180_000);

  // ── Menciones ──────────────────────────────────────────────────────────────────

  it('TR1264 – mencionar a un usuario con "@" le envía una notificación de tipo Records que lleva al registro', async () => {
    const profile = first(await ok('perfil de B', call('b', 'GET', '/users/profile')));
    expect(profile.notificationPreferences.website.record, 'B tiene activadas las notificaciones "Records"').toBe(true);

    const id = await addRecord('qa_uf_mention');
    const page = await as('a');
    const actions = await openEdit(page, id, 'qa_uf_mention');
    expect(await actions.typeMention('body', 'Hola ', 'QaUfB')).toEqual([`@${users.b.name}`]);
    expect(await actions.pickMention('body', users.b.name), 'la mención se resalta con "@"').toBe(`@${users.b.name}`);
    await update(page);
    expect((await readRecord(id)).data.body, 'el texto guarda a quién se menciona').toContain(users.b.id);

    const notice = await waitForNotification('b', id, 'You were referenced in');
    expect(notice).toMatchObject({ type: 'record', body: expect.stringContaining('qa_uf_mention') });
    expect(notice.body).toContain(users.a.name);
    expect((await notificationsOf('a', id)).filter((n) => /referenced/.test(n.body)), 'solo avisa al mencionado').toEqual([]);

    // El usuario mencionado la abre desde la campana y llega a la vista del registro.
    const pageB = await as('b');
    await navigate(pageB, '/dashboard/welcome');
    const drawer = new NotificationsDrawer(pageB);
    await drawer.waitForBell();
    await drawer.open();
    expect(await drawer.itemBody(notice.id)).toContain('You were referenced in');
    await pageB.find(`${NOTIF_SEL.itemOf(notice.id)} .notification-body`).click();
    await waitUntil(pageB, `location.pathname === '/dashboard/entity/${entityId}/view/${id}'`, 20_000);
    expect(await recordsOf(pageB).viewText('qa_uf_mention')).toContain(`@${users.b.name}`);
  }, 180_000);

  // ── Filtros guardados ──────────────────────────────────────────────────────────

  it('TR1414 – un filtro compartido solo lo puede editar o borrar quien lo creó', async () => {
    const name = 'QA Filter 1414';
    const page = await as('a');
    await recordsOf(page).goto();
    await new FilterDrawer(page).addCondition({ field: 'Hours Spent', operator: 'Equals to', value: '1', input: { name: 'hours' } });
    const menu = new SavedFiltersMenu(page);
    expect((await menu.openSave()).title).toBe('Save Current Filter');
    await menu.confirmSave('Save', { name, share: true });
    await waitForToast(page, 'Filter saved successfully.');

    await recordsOf(page).goto();
    expect((await menu.open()).find((f) => f.name === name)).toEqual({ name, by: 'Shared by you', checked: false, canEdit: true, canDelete: true });

    const pageB = await as('b');
    await recordsOf(pageB).goto();
    expect((await new SavedFiltersMenu(pageB).open()).find((f) => f.name === name)).toEqual({ name, by: `By ${users.a.name}`, checked: false, canEdit: false, canDelete: false });

    // La API lo impide también, aunque el rol de B tenga Update y Delete sobre `saved_filters`.
    const filter = (await savedFilters('b')).find((f) => f.name === name)!;
    expect(filter).toMatchObject({ ownerId: users.a.id, isShared: true });
    const edit = await call('b', 'PUT', `/saved-filters/${filter.id}`, { name: 'cambiado', entity_id: entityId, config_json: filter.configJson, is_shared: true });
    const remove = await call('b', 'DELETE', `/saved-filters/${filter.id}`);
    expect([edit, remove].map((r) => [r.status, r.json?.message])).toEqual(Array(2).fill([400, 'errors.saved_filters.permission_denied']));
    expect((await savedFilters('a')).find((f) => f.id === filter.id), 'el filtro no cambia').toEqual(filter);
  }, 180_000);

  it('TR1415 – modificar un filtro compartido de otro usuario guarda una copia y no cambia el original', async () => {
    const name = 'QA Filter 1415';
    const one = await addRecord('qa_uf_hours_71', { hours: 71 });
    const two = await addRecord('qa_uf_hours_72', { hours: 72 });
    const config = [{ id: 'c1', condition: { field: 'hours', operator: 'eq', value: '71', inputType: 'value' }, connector: 'AND', open_parens: 0, close_parens: 0 }];
    const original: SavedFilter = first(await ok('filtro de A', call('a', 'POST', '/saved-filters', { name, entity_id: entityId, config_json: config, is_shared: true })));

    const page = await as('b');
    const records = recordsOf(page);
    const menu = new SavedFiltersMenu(page);
    await records.goto();
    await menu.open();
    await menu.select(name);
    await waitUntil(page, `document.querySelector('[id="row-${one}"]') && !document.querySelector('[id="row-${two}"]')`, 15_000);
    expect((await menu.open()).filter((f) => f.checked).map((f) => f.name), 'marcado en el menú').toEqual([name]);
    await menu.close();

    await new FilterDrawer(page).open();
    expect(await drawerHours(page), 'el drawer trae la condición de A').toBe('71');
    await page.find(`${FILTER_SEL.drawer} input[name="hours"]`).fill('72');
    expect(await menu.openSave()).toEqual({ title: 'Save as New Filter', name: `${name} (Copy)` });
    await menu.confirmSave('Save as new');
    await waitForToast(page, 'Filter saved successfully.');
    await waitUntil(page, `document.querySelector('[id="row-${two}"]') && !document.querySelector('[id="row-${one}"]')`, 15_000);

    const copy = (await savedFilters('b')).find((f) => f.name === `${name} (Copy)`)!;
    expect([copy.ownerId, hours(copy)]).toEqual([users.b.id, [['hours', 'eq', '72']]]);
    const after = await savedFilters('a');
    expect(after.find((f) => f.id === original.id), 'el original no cambia').toMatchObject({ name, ownerId: users.a.id, isShared: true });
    expect(hours(after.find((f) => f.id === original.id)!)).toEqual([['hours', 'eq', '71']]);

    // User A sigue viendo su condición.
    const pageA = await as('a');
    await recordsOf(pageA).goto();
    const menuA = new SavedFiltersMenu(pageA);
    await menuA.open();
    await menuA.select(name);
    await new FilterDrawer(pageA).open();
    expect(await drawerHours(pageA)).toBe('71');
  }, 180_000);

  // ── Archivos ───────────────────────────────────────────────────────────────────

  /** Imagen PNG de 160×120 y vídeo WebM de ~2 s, generados en el navegador. */
  async function media(page: Page): Promise<{ png: Buffer; webm: Buffer }> {
    const raw = await page.evaluate<string>(`(async () => {
      const c = document.createElement('canvas'); c.width = 160; c.height = 120;
      const g = c.getContext('2d'); g.fillStyle = '#c33'; g.fillRect(0, 0, 160, 120);
      const png = c.toDataURL('image/png').split(',')[1];
      const rec = new MediaRecorder(c.captureStream(20), { mimeType: 'video/webm' }); const chunks = [];
      rec.ondataavailable = (e) => chunks.push(e.data); rec.start(200);
      for (let i = 0; i < 30; i++) { g.fillStyle = 'hsl(' + i * 12 + ',80%,50%)'; g.fillRect(0, 0, 160, 120); await new Promise((r) => setTimeout(r, 60)); }
      await new Promise((r) => { rec.onstop = r; rec.stop(); });
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      return JSON.stringify({ png, webm: btoa([...bytes].map((x) => String.fromCharCode(x)).join('')) });
    })()`);
    const { png, webm } = JSON.parse(raw) as { png: string; webm: string };
    return { png: Buffer.from(png, 'base64'), webm: Buffer.from(webm, 'base64') };
  }

  /** Sube los archivos en la edición, comprueba las peticiones y guarda el registro. */
  async function upload(page: Page, id: string, title: string, files: Record<string, string>): Promise<Data> {
    const actions = await openEdit(page, id, title);
    await resetTracking(page);
    const confirmed = `(window.__reqs ?? []).filter(r => /\\/files\\/multipart\\/[^/]+\\/confirm$/.test(r.url) && r.status !== 0).length`;
    let count = 0;
    for (const [attr, name] of Object.entries(files)) {
      await actions.chooseFile(attr, join(dir, name));
      await waitUntil(page, `${confirmed} >= ${++count}`, 30_000);
      expect(await actions.chosenFileName(attr)).toBe(name);
    }
    const requests = (await trackedRequests(page)).filter((r) => r.url.includes('/files/multipart'));
    for (const r of requests) {
      const fileId = r.url.match(/multipart\/([0-9a-f-]{36})\/confirm/)?.[1];
      if (fileId) uploads.add(fileId);
    }
    expect(requests.filter((r) => r.status !== 200).map((r) => [r.method, r.url, r.status]), 'todas las peticiones de subida responden 200').toEqual([]);
    if (files.photo) await actions.waitForImagePreview('photo');
    await update(page);
    return (await readRecord(id)).data;
  }

  it('TR1587 – subir una imagen muestra su vista previa y, al guardar, queda en el registro', async () => {
    const id = await addRecord('qa_uf_image');
    const page = await as('a');
    const { png } = await media(page);
    writeFileSync(join(dir, 'qa_foto.png'), png);
    const data = await upload(page, id, 'qa_uf_image', { photo: 'qa_foto.png' });
    expect([...uploads], 'el registro guarda el id del archivo subido').toContain(data.photo);

    const actions = await openEdit(page, id, 'qa_uf_image');
    await actions.waitForImagePreview('photo');
    await navigate(page, `/dashboard/entity/${entityId}/view/${id}`);
    expect(await actions.viewImageWidth('photo')).toBe(160);
  }, 180_000);

  it('TR1590 – la vista abre la imagen y el vídeo, y descarga el archivo con su nombre y su contenido', async () => {
    const id = await addRecord('qa_uf_files');
    const page = await as('a');
    const { png, webm } = await media(page);
    const text = `Contenido de prueba ${stamp} · ñ`;
    writeFileSync(join(dir, 'qa_foto2.png'), png);
    writeFileSync(join(dir, 'qa_video.webm'), webm);
    writeFileSync(join(dir, 'qa_doc.txt'), text);
    const data = await upload(page, id, 'qa_uf_files', { photo: 'qa_foto2.png', doc: 'qa_doc.txt', video: 'qa_video.webm' });
    expect([data.photo, data.doc, data.video].filter((x) => uploads.has(String(x)))).toHaveLength(3);

    await navigate(page, `/dashboard/entity/${entityId}/view/${id}`);
    const view = new RecordActionsPage(page);
    expect(await view.viewImageWidth('photo')).toBe(160);
    expect(await view.openImage('photo'), 'el visor muestra la imagen').toBe(160);
    await view.closeModal();
    await view.playVideo();
    await view.closeModal();
    const target = join(dir, 'descargado.txt');
    expect(await view.download('Document', target)).toBe('qa_doc.txt');
    expect(readFileSync(target, 'utf8')).toBe(text);
  }, 180_000);
});
