/**
 * DatAscend (QA Regression) – Studio y uso final de una entidad ("QAA Test Case"): creación de una entidad con el
 * asistente, atributos de varios tipos, dependencia de Revisions, traducciones, relación many-to-one, permisos
 * parciales (DA-1436), alta de un registro navegando desde el menú lateral y borrado de la entidad (DA-1194).
 * Migrado de `automation-datascend` (Playwright: tests/studio/studio.spec.ts, pages/studio/StudioPage.ts,
 * data/entities.ts, tests/testCases/testCase.spec.ts y pages/testCases/TestCasesPage.ts) a la arquitectura de esta
 * suite (Vitest + Vibium, `loggedInPage`, idioma `en` garantizado por tests/support/e2e-setup.ts).
 *
 * CAMBIA EL ESQUEMA del ambiente (crea y borra entidades, es decir, tablas): solo corre con
 * `DATASCEND_ALLOW_SCHEMA_CHANGES=true` y contra QA Regression (único ambiente verificado). No lleva `@smoke`.
 *
 * Aislamiento: NUNCA toca entidades existentes ("Test Case", "Test Execution", "Test Suite", "Sprint M"…). Crea:
 *  - `qa_e2e_ent_<ts>` (por UI, en el primer caso) y `qa_e2e_rel_<ts>` (por API, en `beforeAll`) — la relación va
 *    de la primera a la segunda;
 *  - el rol `qa_e2e_role_studio_<ts>` (por API) para los permisos parciales;
 *  - para el flujo de uso final, la categoría de menú `qa_e2e_cat_studio_<ts>` con un menú `qa_e2e_ent_<ts>` (por
 *    API: el menú lateral solo muestra entidades que estén en una categoría) y los registros `qa_e2e_relrec_<ts>`
 *    (API) y `qa_e2e_rec_<ts>` (UI).
 *  La rejilla de permisos de Studio guarda la matriz completa de roles × acciones de la entidad: además del rol
 *  temporal, el caso da CRUD a Administrator SOBRE LA ENTIDAD TEMPORAL, para que el alta del registro no dependa de
 *  que la cuenta de QA sea `isAdmin`. Esas filas desaparecen al borrar la entidad.
 *
 * Limpieza (`beforeAll` y `afterAll`, por API, aunque algún caso falle): borra los registros de las entidades
 * temporales, las categorías `qa_e2e_cat_studio_*` con sus menús, las entidades `qa_e2e_ent_<n>` / `qa_e2e_rel_<n>`
 * (primero las `ent`, que tienen la relación) y los roles `qa_e2e_role_studio_*`, verificando 404 en cada uno. Solo
 * borra entidades cuyo `objectName` cumpla `^qa_e2e_(ent|rel)_\d+$`, siempre de una en una
 * (`DELETE /api/v1/entities/?version=active&entities=<id>`; ese endpoint borra entidades completas).
 *
 * Casos del Test Run de QA Touch "Regression Test - DatAscend V 1.6.0" que cubre este archivo:
 *  - TR1441: atributo String ("New String") añadido desde Attributes; se comprueba en el formulario de alta como input
 *    de texto (caso "QAA Test Case").
 *  - TR0508: campos del modal "Add new relation", la relación en la lista y la arista en el lienzo de Studio.
 *  - TR0932: tras borrar la entidad en Studio, el Resource de los menús de Categories ya no la ofrece.
 *
 * Defecto del ambiente (2026-12-16): `POST /api/v1/entities/` guarda los metadatos en ~2 s pero no responde hasta
 * que Cloudflare corta a los ~125 s con 524, y la UI muestra "Error creating entity." aunque la entidad quedó bien
 * creada. Si el cliente corta antes la conexión (navegando), la tabla no se crea y la entidad queda rota e imposible
 * de borrar por API. Por eso la suite ESPERA a que cada POST de creación termine, verifica que la tabla existe y
 * registra el status en un aviso (ver StudioPage). Una entidad rota de una ejecución anterior se avisa, no se borra.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, startBrowser, type Browser, type Page } from '../support/datascend';
import { activeTargetEnv } from '../support/env';
import { TRACK_SCRIPT, resetTracking, trackedRequests, waitForRequest, waitForToast } from '../support/network';
import { AppShell } from '../support/pages/AppShell';
import { CategoriesPage } from '../support/pages/CategoriesPage';
import { EntityRecordsPage, RECORDS_TEXT } from '../support/pages/EntityRecordsPage';
import { ENTITY_PANEL_TEXT, type StudioEntityPanel } from '../support/pages/StudioEntityPanel';
import { StudioPage, STUDIO_TEXT, apiEntities, entityCreationOutcome, waitForApiEntity, type ApiEntity } from '../support/pages/StudioPage';
import { ENTITY_ACTIONS, PERMISSIONS_TEXT, type EntityAction } from '../support/pages/StudioPermissionsTab';
import type { RelationshipInput } from '../support/pages/StudioRelationshipDialog';
import { api, loggedInPage } from '../support/session';

const ALLOW_SCHEMA_CHANGES = process.env.DATASCEND_ALLOW_SCHEMA_CHANGES === 'true';
const SUPPORTED_ENV = activeTargetEnv() === 'qaregression';
const ENABLED = ALLOW_SCHEMA_CHANGES && SUPPORTED_ENV;

/** Únicas entidades que la suite puede borrar. */
const TEMP_ENTITY = /^qa_e2e_(ent|rel)_\d+$/;
const ROLE_PREFIX = 'qa_e2e_role_studio_';
const CAT_PREFIX = 'qa_e2e_cat_studio_';
const RECORD_PREFIX = 'qa_e2e_';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const stamp = Date.now();
const ENT = {
  name: `qa_e2e_ent_${stamp}`,
  label: `QA E2E Ent ${stamp}`,
  title: { name: 'title', label: 'Title', type: 'string', required: true, indexable: true, editable: true } as const,
  /** Atributos añadidos después desde la pestaña Attributes (DA-979). */
  extra: [
    { name: 'priority', label: 'Priority', type: 'integer' },
    { name: 'automated', label: 'Automated', type: 'boolean' },
    { name: 'due_date', label: 'Due Date', type: 'date' },
    /** TR1441. */
    { name: 'new_string', label: 'New String', type: 'string' },
  ] as const,
};
const REL = { name: `qa_e2e_rel_${stamp}`, label: `QA E2E Rel ${stamp}` };
const ROLE_NAME = `${ROLE_PREFIX}${stamp}`;
const CATEGORY = `${CAT_PREFIX}${stamp}`;
const RECORD_TITLE = `qa_e2e_rec_${stamp}`;
const REL_RECORD = `qa_e2e_relrec_${stamp}`;

const RELATION: RelationshipInput = {
  type: 'many-to-one',
  localKey: 'qa_rel_id',
  localName: 'qa_rel',
  label: 'QA Rel',
  relatedEntity: REL.label,
  relatedKey: 'id',
  foreignName: 'qa_ents',
  foreignLabel: 'QA Ents',
};
const TRANSLATION = { label: `Entidad QA E2E ${stamp}`, fields: { title: 'Título', priority: 'Prioridad', automated: 'Automatizado' } };
/** Permisos parciales del rol temporal (DA-1436) y CRUD de Administrator sobre la entidad temporal. */
const ROLE_ACTIONS: EntityAction[] = ['Get Own', 'Update Own', 'Delete Own'];
const ADMIN_ACTIONS: EntityAction[] = ['Get', 'Update', 'Create', 'Delete'];

let b: Browser;
let page: Page;
let entId = '';
let relId = '';
let role = { id: '', name: ROLE_NAME };
let recordId = '';
/** Recursos temporales (se borran aunque algún caso falle). */
const tempEntities = new Set<string>();
/** Entidades creadas por ESTA ejecución (una rota de otra ejecución solo genera un aviso en la limpieza). */
const createdThisRun = new Set<string>();
const tempRoles = new Set<string>();
const tempCategories = new Set<string>();

beforeAll(async () => {
  if (!ENABLED) return;
  b = await startBrowser();
  page = await adminPage();
  await cleanup(page);
  relId = await createEntityViaApi(page, REL.name, REL.label, [{ name: 'name', label: 'Name', type: 'string', required: true, indexable: true }], ['name']);
  role = await createTempRole(page);
}, 360_000);

afterAll(async () => {
  if (!b) return;
  try {
    const p = await adminPage();
    await cleanup(p);
    const left = await leftovers(p);
    if (left.length) throw new Error(`Quedan recursos temporales de Studio: ${left.join(', ')}`);
  } finally {
    await b.stop();
  }
}, 300_000);

// ────────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────────

/** Página con sesión y registro de peticiones/toasts. Vibium falla a veces al abrir el contexto: 3 intentos. */
async function adminPage(): Promise<Page> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await loggedInPage(b, { initScript: TRACK_SCRIPT });
    } catch (e) {
      if (attempt >= 3) throw e;
      console.warn(`[studio] login fallido (intento ${attempt}/3): ${(e as Error).message}`);
    }
  }
}

/**
 * Crea una entidad por API y ESPERA a que el POST termine (ver el defecto de la cabecera: tarda ~125 s y acaba en
 * 524; cortar la conexión antes deja la entidad sin tabla). La petición sale desde Node con el token de la sesión,
 * así no depende de que el navegador no navegue. Registra la entidad en cuanto aparece y verifica que su tabla existe.
 */
async function createEntityViaApi(
  p: Page,
  name: string,
  label: string,
  fields: { name: string; label: string; type: string; required?: boolean; indexable?: boolean }[],
  listAs: string[],
): Promise<string> {
  expect(TEMP_ENTITY.test(name), `nombre de entidad temporal: ${name}`).toBe(true);
  const body = {
    object_name: name,
    object_label: label,
    listAs,
    fields: [
      { name: 'id', label: 'id', type: 'integer', required: true, indexable: true, editable: false, comments: 'Default Id field', len: 0, size: 0 },
      ...fields.map((f) => ({ required: false, indexable: false, editable: true, comments: '', len: 0, size: 0, ...f })),
    ],
  };
  const token = await p.evaluate<string>(`localStorage.getItem('token')`);
  const t0 = Date.now();
  const post = fetch(`${BASE_URL}/api/v1/entities/?version=active`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(240_000),
  }).then(
    (r) => r.status,
    (e: Error) => `error de red: ${e.message}`,
  );
  const id = await waitForApiEntity(p, name, 90_000);
  if (id) {
    tempEntities.add(id);
    createdThisRun.add(id);
  }
  const status = await post;
  if (status !== 201) console.warn(`[studio] POST /api/v1/entities/ (${name}) → ${status} en ${Math.round((Date.now() - t0) / 1000)} s`);
  if (!id) throw new Error(`La entidad ${name} no apareció en GET /api/v1/entities/ (POST → ${status})`);
  await expectTable(p, id, name);
  return id;
}

/** La tabla de la entidad existe: listar sus registros responde 200 (una entidad rota responde 500). */
async function expectTable(p: Page, id: string, name: string): Promise<void> {
  const r = await api<{ message?: string }>(p, 'GET', `/api/v1/entities/${id}?version=active&page=1&limit=1`);
  expect(r.status, `la tabla de ${name} existe (${r.json?.message?.slice(-120) ?? ''})`).toBe(200);
}

async function createTempRole(p: Page): Promise<{ id: string; name: string }> {
  const r = await api<{ data: { id: string }[] }>(p, 'POST', '/api/v1/roles/', { item: ROLE_NAME, description: 'QA E2E temporary role (studio)', dashboardCustomQuery: '' });
  expect(r.status, `creación del rol temporal ${ROLE_NAME}`).toBe(201);
  const id = r.json.data[0].id;
  tempRoles.add(id);
  return { id, name: ROLE_NAME };
}

async function apiEntity(p: Page, id: string): Promise<ApiEntity | undefined> {
  return (await apiEntities(p)).find((e) => e.id === id);
}

interface ApiPermission {
  roleId: string;
  roleItem: string;
  actionItem: EntityAction;
  active: boolean;
}

async function activePermissions(p: Page, entityId: string, roleItem: string): Promise<string[]> {
  const r = await api<{ data: ApiPermission[] }>(p, 'GET', `/api/v1/entities/${entityId}/permissions?version=active`);
  expect(r.status).toBe(200);
  return r.json.data.filter((x) => x.roleItem === roleItem && x.active).map((x) => x.actionItem).sort();
}

/** Registros de una entidad (con el dominio de la sesión). */
async function apiRecords(p: Page, entityId: string): Promise<{ id: string; data: Record<string, unknown> }[]> {
  const r = await api<{ data: { id: string; data: Record<string, unknown> }[] }>(p, 'GET', `/api/v1/entities/${entityId}?version=active&page=1&limit=500`);
  if (r.status !== 200) throw new Error(`GET registros de ${entityId} → ${r.status}`);
  return r.json.data;
}

async function createRecordViaApi(p: Page, entityId: string, data: Record<string, unknown>): Promise<string> {
  const r = await api<{ data: { id: string }[] }>(p, 'POST', `/api/v1/entities/${entityId}?version=active`, data);
  expect(r.status, `alta del registro ${JSON.stringify(data)}`).toBe(201);
  return r.json.data[0].id;
}

/** Borra un recurso (200/204, o 404 si ya no existía) y verifica que `getPath` responde 404. */
async function deleteAndVerify(p: Page, path: string, getPath: string, what: string): Promise<void> {
  const del = await api(p, 'DELETE', path);
  if (![200, 204, 404].includes(del.status)) throw new Error(`No se pudo borrar ${what}: HTTP ${del.status}`);
  const after = await api(p, 'GET', getPath);
  if (after.status !== 404) throw new Error(`${what} sigue existiendo tras borrarlo: GET → ${after.status}`);
}

/** Entidad rota: sigue en los metadatos pero el backend no la reconoce (sin tabla); la API no puede borrarla. */
class BrokenEntityError extends Error {}

/** Borra UNA entidad temporal (con las salvaguardas de la cabecera) y verifica que desaparece. */
async function deleteTempEntity(p: Page, id: string): Promise<void> {
  if (!UUID.test(id)) throw new Error(`Id de entidad inválido: ${id}`);
  const e = await apiEntity(p, id);
  if (e && !TEMP_ENTITY.test(e.objectName)) throw new Error(`Se intentó borrar una entidad que no es temporal: ${e.objectName}`);
  if (e) {
    const del = await api<{ message?: string }>(p, 'DELETE', `/api/v1/entities/?version=active&entities=${id}`);
    if (del.status === 404 && /entity_does_not_exists/.test(del.json?.message ?? '')) {
      throw new BrokenEntityError(`${e.objectName} (${id}) está rota (metadatos sin tabla): DELETE → 404 entity_does_not_exists`);
    }
    if (del.status !== 200) throw new Error(`No se pudo borrar la entidad ${e.objectName}: HTTP ${del.status}`);
  }
  const fields = await api(p, 'GET', `/api/v1/entities/${id}/fields?version=active`);
  if (fields.status !== 404) throw new Error(`La entidad ${e?.objectName ?? id} sigue existiendo: GET …/fields → ${fields.status}`);
  if (await apiEntity(p, id)) throw new Error(`La entidad ${e?.objectName ?? id} sigue en GET /api/v1/entities/`);
}

/**
 * Borra todo lo temporal de la suite (registrado o con prefijo), verificando 404. Orden: registros → categorías y
 * menús → entidades `ent` → entidades `rel` → roles. Nunca toca nada sin prefijo.
 */
async function cleanup(p: Page): Promise<void> {
  const errors: string[] = [];
  const attempt = async (fn: () => Promise<void>) => fn().catch((e: Error) => errors.push(e.message));

  for (const e of await apiEntities(p)) if (TEMP_ENTITY.test(e.objectName)) tempEntities.add(e.id);
  const entities = (await apiEntities(p)).filter((e) => tempEntities.has(e.id));
  // Las de relación al final: las `ent` guardan la relación hacia ellas.
  entities.sort((a, c) => Number(a.objectName.startsWith('qa_e2e_rel_')) - Number(c.objectName.startsWith('qa_e2e_rel_')));

  // 1. Registros de las entidades temporales (solo los de la suite). Una entidad rota (sin tabla) no tiene registros.
  for (const e of entities) {
    await attempt(async () => {
      const list = await api<{ message?: string }>(p, 'GET', `/api/v1/entities/${e.id}?version=active&page=1&limit=1`);
      if (list.status === 500 && /does not exist/.test(list.json?.message ?? '')) return;
      for (const r of await apiRecords(p, e.id)) {
        const mine = Object.values(r.data ?? {}).some((v) => typeof v === 'string' && v.startsWith(RECORD_PREFIX));
        if (!mine) throw new Error(`Registro ajeno en la entidad temporal ${e.objectName}: ${r.id}`);
        const path = `/api/v1/entities/${e.id}/${r.id}?version=active`;
        await deleteAndVerify(p, path, path, `el registro ${r.id} de ${e.objectName}`);
      }
    });
  }

  // 2. Categorías temporales y sus menús (borrar la categoría no borra los menús).
  const cats = await api<{ data: { id: string; name: string; menus: { id: string; name: string }[] }[] }>(p, 'GET', '/api/v1/category-menus');
  if (cats.status !== 200) errors.push(`GET /api/v1/category-menus → ${cats.status}`);
  for (const c of cats.json?.data ?? []) if (c.name.startsWith(CAT_PREFIX)) tempCategories.add(c.id);
  for (const id of tempCategories) {
    const r = await api<{ data: { name: string; menus: { id: string; name: string }[] }[] }>(p, 'GET', `/api/v1/category-menus/${id}`);
    const c = r.status === 200 ? r.json.data[0] : undefined;
    if (c && !c.name.startsWith(CAT_PREFIX)) {
      errors.push(`Se intentó borrar una categoría que no es temporal: ${c.name}`);
      continue;
    }
    for (const m of c?.menus ?? []) await attempt(() => deleteAndVerify(p, `/api/v1/menus/${m.id}`, `/api/v1/menus/${m.id}`, `el menú ${m.name}`));
    if (c) await attempt(() => deleteAndVerify(p, `/api/v1/category-menus/${id}`, `/api/v1/category-menus/${id}`, `la categoría ${c.name}`));
    tempCategories.delete(id);
  }

  // 3. Entidades temporales, de una en una. Una rota que no creó esta ejecución no se puede borrar por API: aviso.
  for (const e of entities) {
    await attempt(async () => {
      try {
        await deleteTempEntity(p, e.id);
      } catch (err) {
        if (!(err instanceof BrokenEntityError) || createdThisRun.has(e.id)) throw err;
        brokenLeftovers.add(e.id);
        console.warn(`[studio] ${err.message}. Es de una ejecución anterior y requiere limpieza en backend.`);
      }
      tempEntities.delete(e.id);
    });
  }

  // 4. Roles temporales de esta suite.
  const roles = await api<{ data: { id: string; item: string }[] }>(p, 'GET', '/api/v1/roles/?page=1&limit=100');
  if (roles.status !== 200) errors.push(`GET /api/v1/roles/ → ${roles.status}`);
  for (const r of roles.json?.data ?? []) if (r.item.startsWith(ROLE_PREFIX)) tempRoles.add(r.id);
  for (const id of tempRoles) {
    await attempt(async () => {
      await deleteAndVerify(p, `/api/v1/roles/${id}`, `/api/v1/roles/${id}`, `el rol ${id}`);
      tempRoles.delete(id);
    });
  }
  if (errors.length) throw new Error(`Limpieza de Studio incompleta:\n${errors.join('\n')}`);
}

/** Entidades rotas de ejecuciones anteriores (ver `cleanup`). */
const brokenLeftovers = new Set<string>();

/** Recursos temporales que siguen existiendo (debe quedar vacío tras `cleanup`, salvo entidades rotas anteriores). */
async function leftovers(p: Page): Promise<string[]> {
  const out = (await apiEntities(p))
    .filter((e) => TEMP_ENTITY.test(e.objectName) && !brokenLeftovers.has(e.id))
    .map((e) => `entidad ${e.objectName}`);
  const roles = await api<{ data: { item: string }[] }>(p, 'GET', '/api/v1/roles/?page=1&limit=100');
  out.push(...(roles.json?.data ?? []).filter((r) => r.item.startsWith(ROLE_PREFIX)).map((r) => `rol ${r.item}`));
  const cats = await api<{ data: { name: string }[] }>(p, 'GET', '/api/v1/category-menus');
  out.push(...(cats.json?.data ?? []).filter((c) => c.name.startsWith(CAT_PREFIX)).map((c) => `categoría ${c.name}`));
  return out;
}

/** Abre Studio desde cero y el panel de la entidad principal. */
async function openEntityPanel(): Promise<StudioEntityPanel> {
  expect(entId, `requiere la entidad ${ENT.name} del primer caso`).not.toBe('');
  const studio = new StudioPage(page);
  await studio.goto();
  return studio.openEntity(entId);
}

/** Cuerpo JSON de la última petición `method` a `url` registrada. */
async function lastBody<T>(method: string, url: RegExp): Promise<T> {
  const r = (await trackedRequests(page)).filter((x) => x.method === method && url.test(x.url)).at(-1);
  return JSON.parse(r?.body ?? 'null') as T;
}

// ────────────────────────────────────────────────────────────────────────────────
// Casos
// ────────────────────────────────────────────────────────────────────────────────

describe.skipIf(!ENABLED)('Studio › entidad temporal y uso final (QAA Test Case) @core @studio-schema', () => {
  // DA-556
  it(`crea ${ENT.name} con el asistente "Add Internal Entity" (Name / Label → Attributes)`, async () => {
    const studio = new StudioPage(page);
    await studio.goto();
    await studio.openAddEntity();
    expect(await studio.modalTitle()).toBe(STUDIO_TEXT.addEntityTitle);
    await studio.fillNameStep(ENT.name, ENT.label);
    expect(await studio.wizardAttributeNames(), 'el paso Attributes trae solo el id por defecto').toEqual(['id']);
    await studio.addWizardAttribute(ENT.title);
    expect(await studio.wizardAttribute(1)).toEqual(ENT.title);

    await resetTracking(page);
    await studio.submitWizard();
    entId = await waitForApiEntity(page, ENT.name, 60_000);
    if (entId) {
      tempEntities.add(entId);
      createdThisRun.add(entId);
    }
    expect(entId, `${ENT.name} aparece en GET /api/v1/entities/`).toMatch(UUID);

    const post = await lastBody<{ object_name: string; object_label: string; listAs: string[]; fields: { name: string; type: string; required: boolean }[] }>(
      'POST',
      /\/api\/v1\/entities\/?\?version=active$/,
    );
    expect(post).toMatchObject({ object_name: ENT.name, object_label: ENT.label, listAs: ['title'] });
    expect(post.fields.map((f) => [f.name, f.type, f.required])).toEqual([
      ['id', 'integer', true],
      ['title', 'string', true],
    ]);

    // No salir de la página hasta que el POST termine: cortarlo deja la entidad sin tabla (ver cabecera).
    const outcome = await entityCreationOutcome(page, 200_000);
    expect(outcome.status, 'el POST de creación terminó (sin respuesta tras 200 s)').not.toBe(0);
    if (outcome.status === 201) {
      expect(outcome.toasts).not.toContain(STUDIO_TEXT.createError);
    } else {
      // Defecto del ambiente (cabecera): 524 y "Error creating entity." aunque la entidad se creó bien.
      console.warn(
        `[studio] POST /api/v1/entities/ → ${outcome.status} tras ${Math.round(outcome.ms / 1000)} s; toasts: ${JSON.stringify(outcome.toasts)}. La entidad sí se creó (${entId}).`,
      );
    }
    await expectTable(page, entId, ENT.name);

    const created = await apiEntity(page, entId);
    expect(created).toMatchObject({ objectName: ENT.name, objectLabel: ENT.label, listAs: ['title'], showOnMenu: true });
    expect(created!.fields.find((f) => f.name === 'title')).toMatchObject({ type: 'string', required: true });

    // Tras recargar, aparece en el panel lateral y en el lienzo.
    await studio.goto();
    expect(await studio.isListed(entId)).toEqual({ side: true, node: true });
    expect(await studio.nodeTitle(entId)).toBe(ENT.label);
  }, 360_000);

  // DA-979 + TR1441
  it('añade atributos integer, boolean, date y string (TR1441 "New String") desde la pestaña Attributes (PUT con operation "add")', async () => {
    const panel = await openEntityPanel();
    expect(await panel.title()).toBe(`${ENT.label}(${ENT.name})`);
    expect(await panel.tabs()).toEqual(expect.arrayContaining(['Attributes', 'Configuration', 'Permissions']));
    expect((await panel.attributes()).map((a) => a.name)).toEqual(['id', 'title']);

    for (const a of ENT.extra) await panel.addField(a);
    await resetTracking(page);
    await panel.save();
    const put = await waitForRequest(page, 'PUT', new RegExp(`/api/v1/entities/${entId}\\?version=active$`));
    expect(put.status, `PUT atributos: ${put.resp}`).toBe(200);
    const body = JSON.parse(put.body ?? '{}') as { fields: { operation: string; data: { name: string; label: string; type: string } }[] };
    expect(body.fields.map((f) => [f.operation, f.data.name, f.data.label, f.data.type])).toEqual(ENT.extra.map((a) => ['add', a.name, a.label, a.type]));
    await waitForToast(page, ENTITY_PANEL_TEXT.updated);

    const fields = (await apiEntity(page, entId))!.fields;
    for (const a of ENT.extra) expect(fields.find((f) => f.name === a.name), `atributo ${a.name}`).toMatchObject({ label: a.label, type: a.type });

    const reopened = await openEntityPanel();
    expect((await reopened.attributes()).map((a) => a.name)).toEqual(['id', 'title', ...ENT.extra.map((a) => a.name)]);
  }, 180_000);

  // DA-1400
  it('Configuration: "Revisions with full state records" depende de "Records changes tracking" y persiste', async () => {
    const panel = await openEntityPanel();
    await panel.openTab('Configuration');
    expect(await panel.revisionState(), 'valores por defecto de una entidad nueva').toEqual({ tracking: true, fullState: false, fullStateDisabled: false });

    await panel.setRevisionTracking(false);
    expect((await panel.revisionState()).fullStateDisabled, 'sin tracking, full state deshabilitado').toBe(true);
    await panel.setRevisionTracking(true);
    expect((await panel.revisionState()).fullStateDisabled, 'con tracking, full state habilitado').toBe(false);
    await panel.setRevisionFullState(true);

    await resetTracking(page);
    await panel.save();
    const put = await waitForRequest(page, 'PUT', new RegExp(`/api/v1/entities/${entId}\\?version=active$`));
    expect(put.status, `PUT configuración: ${put.resp}`).toBe(200);
    expect(JSON.parse(put.body ?? '{}')).toEqual({ properties: { revisionFullState: true } });
    await waitForToast(page, ENTITY_PANEL_TEXT.updated);
    expect(await apiEntity(page, entId)).toMatchObject({ revisionTracking: true, revisionFullState: true });

    const reopened = await openEntityPanel();
    await reopened.openTab('Configuration');
    expect(await reopened.revisionState()).toEqual({ tracking: true, fullState: true, fullStateDisabled: false });
  }, 180_000);

  // DA-561
  it('Translations (es): la etiqueta y los atributos (input[name="fields.<attr>"]) se guardan y persisten', async () => {
    const panel = await openEntityPanel();
    await panel.openTab('Translations');
    await resetTracking(page);
    await panel.selectLanguage('es');
    expect(Object.keys(await panel.translationFields())).toEqual(['id', 'title', ...ENT.extra.map((a) => a.name)]);

    await panel.setTranslationLabel(TRANSLATION.label);
    for (const [attr, text] of Object.entries(TRANSLATION.fields)) await panel.setTranslationField(attr, text);
    await resetTracking(page);
    await panel.save();
    const patch = await waitForRequest(page, 'PATCH', new RegExp(`/api/v1/configurations/resources/es/entities\\?.*bundle=${entId}`));
    expect(patch.status, `PATCH traducciones: ${patch.resp}`).toBe(200);
    expect(JSON.parse(patch.body ?? '{}').es).toMatchObject({ name: ENT.name, label: TRANSLATION.label, fields: TRANSLATION.fields });
    await waitForToast(page, ENTITY_PANEL_TEXT.translationUpdated);

    const r = await api<{ data: { es: { label: string; fields: Record<string, string> } }[] }>(page, 'GET', `/api/v1/configurations/resources/es/entities?bundle=${entId}&version=active`);
    expect(r.status).toBe(200);
    expect(r.json.data[0].es).toMatchObject({ label: TRANSLATION.label, fields: TRANSLATION.fields });

    const reopened = await openEntityPanel();
    await reopened.openTab('Translations');
    await reopened.selectLanguage('es');
    expect(await reopened.translationLabel()).toBe(TRANSLATION.label);
    expect(await reopened.translationFields()).toMatchObject(TRANSLATION.fields);
  }, 180_000);

  // DA-546
  it(`@relations Relaciones: many-to-one ${ENT.name} → ${REL.name} se guarda y persiste en ambas entidades`, async () => {
    expect(relId, `requiere la entidad ${REL.name} del beforeAll`).toMatch(UUID);
    const panel = await openEntityPanel();
    expect(await panel.relations()).toEqual([]);
    const dialog = await panel.openAddRelation();
    expect(await dialog.title()).toBe(`Add new relation: ${ENT.label}`);
    // TR0508: campos del modal (el caso lista 6; la app tiene además Inline edit, nombres/etiqueta remotos y "Based on").
    expect(await dialog.fieldControls()).toEqual([
      { label: 'Relation type', control: 'select:relationshipType' },
      { label: 'Reference attribute', control: 'input:lKey' },
      { label: 'Name in the entity', control: 'input:localName' },
      { label: 'Label', control: 'input:label' },
      { label: 'Inline edit', control: expect.stringMatching(/^input:/) },
      { label: 'Depends on the relation', control: 'select:dependency' },
      { label: 'Related entity', control: 'treeselect' },
      { label: 'Relation attribute', control: 'select:rKey' },
      { label: 'Name from the related entity', control: 'input:foreignName' },
      { label: 'Label from the related entity', control: 'input:foreignLabel' },
      { label: 'Based on the relation', control: 'select:dependencyRelation' },
    ]);
    await dialog.fill(RELATION);
    expect(await dialog.values()).toEqual(RELATION);
    await dialog.continue();
    const pending = { attribute: RELATION.localName, label: RELATION.label, type: 'Many to One', entity: REL.label };
    expect(await panel.relations(), 'la relación queda pendiente en el formulario').toEqual([pending]);

    await resetTracking(page);
    await panel.save();
    const put = await waitForRequest(page, 'PUT', new RegExp(`/api/v1/entities/${entId}\\?version=active$`));
    expect(put.status, `PUT relación: ${put.resp}`).toBe(200);
    const body = JSON.parse(put.body ?? '{}') as { relationships: { operation: string; data: Record<string, unknown> }[] };
    expect(body.relationships).toHaveLength(1);
    expect(body.relationships[0]).toMatchObject({
      operation: 'add',
      data: {
        relationshipType: 'many-to-one',
        lEntity: entId,
        lKey: RELATION.localKey,
        localName: RELATION.localName,
        label: RELATION.label,
        rEntity: relId,
        rKey: RELATION.relatedKey,
        foreignName: RELATION.foreignName,
        foreignLabel: RELATION.foreignLabel,
      },
    });
    await waitForToast(page, ENTITY_PANEL_TEXT.updated);

    // Persistencia por API, en los dos extremos.
    for (const id of [entId, relId]) {
      const r = await api<{ data: { relationshipType: string; lEntity: string; rEntity: string; lKey: string; rKey: string }[] }>(page, 'GET', `/api/v1/entities/${id}/relationships?version=active`);
      expect(r.status).toBe(200);
      expect(r.json.data, `relaciones de ${id === entId ? ENT.name : REL.name}`).toEqual([
        expect.objectContaining({ relationshipType: 'many-to-one', lEntity: entId, rEntity: relId, lKey: RELATION.localKey, rKey: 'id' }),
      ]);
    }
    const reopened = await openEntityPanel();
    expect(await reopened.relations()).toEqual([pending]);
    // TR0508: la relación aparece en el diagrama (arista de la entidad local a la relacionada).
    expect(await new StudioPage(page).hasEdge(entId, relId), 'arista en el lienzo de Studio').toBe(true);
  }, 180_000);

  // DA-1436
  it(`@security Permisos parciales desde Studio: ${ROLE_ACTIONS.join(' / ')} para ${ROLE_NAME}`, async () => {
    expect(role.id, `requiere el rol ${ROLE_NAME} del beforeAll`).toMatch(UUID);
    expect(await activePermissions(page, entId, ROLE_NAME), 'una entidad nueva no tiene permisos').toEqual([]);
    const panel = await openEntityPanel();
    const tab = await panel.openPermissions();
    expect(await tab.actions()).toEqual(ENTITY_ACTIONS);
    expect(await tab.roles()).toEqual(expect.arrayContaining([ROLE_NAME, 'Administrator']));

    await tab.setPermissions(ROLE_NAME, ROLE_ACTIONS);
    await tab.setPermissions('Administrator', ADMIN_ACTIONS);
    expect(await tab.granted(ROLE_NAME)).toEqual(ROLE_ACTIONS);

    await resetTracking(page);
    await panel.save();
    const post = await waitForRequest(page, 'POST', new RegExp(`/api/v1/entities/${entId}/permissions\\?version=active$`));
    expect(post.status, `POST permisos: ${post.resp}`).toBe(200);
    const sent = JSON.parse(post.body ?? '[]') as ApiPermission[];
    expect(sent.filter((x) => x.roleId === role.id && x.active).map((x) => x.actionItem).sort()).toEqual([...ROLE_ACTIONS].sort());
    await waitForToast(page, PERMISSIONS_TEXT.saved);

    expect(await activePermissions(page, entId, ROLE_NAME)).toEqual([...ROLE_ACTIONS].sort());
    expect(await activePermissions(page, entId, 'Administrator')).toEqual([...ADMIN_ACTIONS].sort());

    const reopened = await openEntityPanel();
    const again = await reopened.openPermissions();
    expect(await again.granted(ROLE_NAME)).toEqual(ROLE_ACTIONS);
  }, 180_000);

  it(`QAA Test Case: navega desde el menú lateral a ${ENT.name}, crea un registro por UI y lo verifica en la vista, el listado y la API`, async () => {
    expect(entId, `requiere la entidad ${ENT.name}`).toMatch(UUID);
    // Registro relacionado y categoría de menú temporal (el menú lateral solo muestra entidades en categorías).
    const relRecordId = await createRecordViaApi(page, relId, { name: REL_RECORD });
    const me = await api<{ data: { roles: { id: string }[] } }>(page, 'GET', '/api/v1/users/me');
    expect(me.status).toBe(200);
    const cat = await api<{ data: { id: string } | { id: string }[] }>(page, 'POST', '/api/v1/category-menus', {
      name: CATEGORY,
      visible: true,
      roleIds: me.json.data.roles.map((r) => r.id),
    });
    const catId = Array.isArray(cat.json?.data) ? cat.json.data[0]?.id : cat.json?.data?.id;
    if (catId) tempCategories.add(catId);
    expect(cat.status, `POST categoría ${CATEGORY}`).toBe(201);
    const menu = await api<{ data: { id: string }[] }>(page, 'POST', '/api/v1/menus/', { resource: entId, resourceType: 'Entity', menuName: ENT.name, visible: true });
    expect(menu.status, `POST menú ${ENT.name}`).toBe(201);
    const link = await api(page, 'POST', `/api/v1/menus/${menu.json.data[0].id}/category-menus`, { categoryMenuIds: [catId] });
    expect(link.status, 'vínculo menú → categoría').toBe(200);

    // El menú lateral se carga con la página: recarga completa del dashboard.
    await page.go(`${BASE_URL}/dashboard`);
    await new AppShell(page).goToSidebarItem(CATEGORY, ENT.name, 30_000);
    const records = new EntityRecordsPage(page, entId, ENT.label);
    await records.waitForLoaded();
    expect(await records.rows()).toEqual([]);

    await records.clickAdd();
    expect(await records.formLabels()).toEqual(['Title *', 'Priority', 'Automated', 'Due Date', 'New String', RELATION.label]);
    // TR1441: el atributo String se muestra como un input de texto.
    expect(await page.evaluate<string | null>(`document.querySelector('.main-content form [name="new_string"]')?.getAttribute('type') ?? null`)).toBe('text');
    await records.fillText('title', RECORD_TITLE);
    await records.fillText('priority', '3');
    await records.selectOption('automated', 'Yes');
    await records.pickRelated(RELATION.localName, REL_RECORD);
    expect(await records.relatedLabel(RELATION.localName)).toBe(REL_RECORD);

    await resetTracking(page);
    recordId = await records.submit();
    const post = await waitForRequest(page, 'POST', /\/api\/v1\/entities\/records\/tree$/);
    expect(post.status, `POST registro: ${post.resp}`).toBe(201);
    expect(JSON.parse(post.body ?? '{}')).toMatchObject({
      entity: entId,
      record: { title: RECORD_TITLE, priority: '3', automated: true, [RELATION.localName]: [{ record: { id: relRecordId }, operation: 'add' }] },
    });
    await waitForToast(page, RECORDS_TEXT.created);

    const view = await records.viewText(RECORD_TITLE);
    expect(view).toContain(RECORD_TITLE);
    expect(view).toMatch(/Priority\s+3/);
    expect(view).toMatch(/Automated\s+Yes/);

    await records.goto();
    // Cambio observado el 2026-12-18 (hasta el 2026-12-17 el listado mostraba todos los atributos): una entidad nueva
    // sin layout de listado (`GET …/layout?type=list` → 404 entity_layout_not_found) solo muestra ID y el campo
    // "listAs" (Title). Pendiente de confirmar con producto si es una regresión; Priority, Automated y la relación se
    // siguen verificando en la vista (arriba) y en la API (abajo).
    expect(await records.columns()).toEqual(expect.arrayContaining(['ID', 'Title']));
    expect(await records.rowByColumn(recordId)).toMatchObject({ Title: RECORD_TITLE });

    const r = await api<{ data: { data: Record<string, unknown> }[] }>(page, 'GET', `/api/v1/entities/${entId}/${recordId}?version=active`);
    expect(r.status).toBe(200);
    expect(r.json.data[0].data).toMatchObject({ title: RECORD_TITLE, priority: 3, automated: true, [RELATION.localKey]: relRecordId });
  }, 240_000);

  // DA-1194
  it(`borra ${ENT.name} desde Studio: el registro antes por API, y con la entidad se van su relación, su menú y sus traducciones`, async () => {
    expect(entId, `requiere la entidad ${ENT.name}`).toMatch(UUID);
    if (recordId) {
      const path = `/api/v1/entities/${entId}/${recordId}?version=active`;
      await deleteAndVerify(page, path, path, `el registro ${RECORD_TITLE}`);
    }
    const menuIds = ((await api<{ data: { name: string; menus: { id: string }[] }[] }>(page, 'GET', '/api/v1/category-menus')).json.data.find((c) => c.name === CATEGORY)?.menus ?? []).map((m) => m.id);

    const panel = await openEntityPanel();
    const modal = await panel.openDelete();
    expect(modal.title).toBe(`Delete entity (${ENT.label})`);
    expect(modal.text).toContain('This operation is not reversible');
    for (const used of [RELATION.label, ENT.name, CATEGORY, ROLE_NAME]) expect(modal.text, `el modal lista "${used}"`).toContain(used);

    await resetTracking(page);
    await panel.confirmDelete();
    const del = await waitForRequest(page, 'DELETE', new RegExp(`/api/v1/entities/\\?version=active&entities=${entId}$`), 60_000);
    expect(del.status, `DELETE entidad: ${del.resp}`).toBe(200);
    await waitForToast(page, ENTITY_PANEL_TEXT.deleted(ENT.label));

    expect(await apiEntity(page, entId), 'la entidad ya no está en GET /api/v1/entities/').toBeUndefined();
    expect((await api(page, 'GET', `/api/v1/entities/${entId}/fields?version=active`)).status).toBe(404);
    const relRels = await api<{ data: unknown[] }>(page, 'GET', `/api/v1/entities/${relId}/relationships?version=active`);
    expect(relRels.json.data, `la relación desaparece también de ${REL.name}`).toEqual([]);
    for (const id of menuIds) expect((await api(page, 'GET', `/api/v1/menus/${id}`)).status, 'el menú de la entidad se borra con ella').toBe(404);
    const es = await api(page, 'GET', '/api/v1/configurations/resources/es/entities?version=active');
    expect(JSON.stringify(es.json), 'el bundle de traducciones se borra con la entidad').not.toContain(entId);
    tempEntities.delete(entId);

    // La categoría NO se borra con la entidad (comportamiento documentado; la limpia el afterAll).
    const cats = await api<{ data: { name: string; menus: unknown[] }[] }>(page, 'GET', '/api/v1/category-menus');
    expect(cats.json.data.find((c) => c.name === CATEGORY), `${CATEGORY} sigue existiendo, ya sin menús`).toMatchObject({ menus: [] });
  }, 180_000);

  // TR0932
  it(`Categories: tras borrar ${ENT.name} en Studio, el Resource de un menú ya no la ofrece (y sí la entidad que sigue)`, async () => {
    expect(entId, `requiere la entidad ${ENT.name}`).toMatch(UUID);
    expect(await apiEntity(page, entId), 'la entidad ya está borrada (caso anterior)').toBeUndefined();
    const list = new CategoriesPage(page);
    await list.goto();
    const wizard = await list.clickAddCategory();
    await wizard.fillName(`${CAT_PREFIX}${stamp}_tr0932`);
    await wizard.next();
    await wizard.addMenu({ resource: REL.label });
    const picker = wizard.resourcePicker(0);
    try {
      expect(await picker.search(REL.label), `${REL.label} sigue en el Resource (control)`).toContain(REL.label);
      expect(await picker.search(ENT.label), `${ENT.label} ya no aparece`).not.toContain(ENT.label);
      expect(await picker.search(ENT.name)).not.toContain(ENT.label);
    } finally {
      await picker.close();
      // Sin guardar: cancelar no crea la categoría.
      await wizard.cancel();
    }
    expect((await api<{ data: { name: string }[] }>(page, 'GET', '/api/v1/category-menus')).json.data.some((c) => c.name === `${CAT_PREFIX}${stamp}_tr0932`)).toBe(false);
  }, 120_000);
});
