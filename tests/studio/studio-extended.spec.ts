/**
 * DatAscend (QA Regression) – Studio: cobertura ampliada (Fase 8). Validaciones de nombres, edición y borrado de
 * atributos, Required / Unique / Options, layouts de listado, edición y lectura, alta (1:1, 1:M y M:M), cambio de tipo y
 * borrado de relaciones entre dos entidades distintas, y bloqueo del borrado con registros. El alta de entidades, los permisos, las traducciones, las
 * revisiones y el borrado de una entidad vacía están en studio.spec.ts.
 *
 * CAMBIA EL ESQUEMA del ambiente: solo corre con `DATASCEND_ALLOW_SCHEMA_CHANGES=true` y contra QA Regression. Solo lleva
 * `@studio-schema`, así que corre en nightly y no en el push a `main`. No usa self-relations.
 *
 * Datos: cuatro entidades temporales, `qa_e2e_stx_{a,b,c,d}_<ts>` (C y D solo para el alta y el borrado de relaciones), creadas por API esperando a que cada POST
 * termine (BUG-12: cortarlo deja la entidad sin tabla). El prefijo es distinto del de studio.spec.ts, cuya limpieza no las
 * toca. Al terminar se borran registros y entidades, y se comprueba por API que no quede ninguna.
 *
 * Comportamiento verificado en QA Regression (2026-12-28):
 *  - Los nombres se normalizan al escribir: minúsculas y "_" en lugar de espacios.
 *  - `id` no es un nombre reservado aparte: se rechaza como duplicado, porque toda entidad ya lo tiene.
 *  - Los campos se añaden a un layout con el menú "⋮" › "Root" de la paleta, sin arrastrar.
 *  - Cambiar el tipo de una relación vacía sus claves en el modal y pide confirmar que se borran los vínculos.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, evalJson, startBrowser, waitUntil, type Browser, type Page } from '../support/datascend';
import { activeTargetEnv } from '../support/env';
import { TRACK_SCRIPT, resetTracking, trackedRequests, trackedToasts, waitForRequest, waitForToast } from '../support/network';
import { EntityRecordsPage } from '../support/pages/EntityRecordsPage';
import { buttonByText, clickButton, clickElement, clickUntil, selectByValue, setCheckbox } from '../support/pages/reportDom';
import { ENTITY_PANEL_SEL, ENTITY_PANEL_TEXT, type StudioEntityPanel } from '../support/pages/StudioEntityPanel';
import { STUDIO_SEL, StudioPage, apiEntities, waitForApiEntity, type ApiEntity } from '../support/pages/StudioPage';
import type { RelationshipInput } from '../support/pages/StudioRelationshipDialog';
import { TreeSelect } from '../support/pages/TreeSelect';
import { api, loggedInPage, navigate } from '../support/session';

const ENABLED = process.env.DATASCEND_ALLOW_SCHEMA_CHANGES === 'true' && activeTargetEnv() === 'qaregression';

/** Únicas entidades que este spec puede borrar. */
const TEMP_ENTITY = /^qa_e2e_stx_[a-z]+_(\d{13})$/;
/** Las de otra ejecución solo se borran pasado este tiempo, para no romper una que esté en curso. */
const STALE_MS = 60 * 60_000;
const stamp = Date.now();
const A = { name: `qa_e2e_stx_a_${stamp}`, label: `QA STX A ${stamp}` };
const B = { name: `qa_e2e_stx_b_${stamp}`, label: `QA STX B ${stamp}` };
const REL = { key: 'qa_rel_id', name: 'qa_rel' };

const PANEL = ENTITY_PANEL_SEL.root;
const MODAL = '.modal.show';
const EDITOR = '.layout-editor.show';
const MENU_ITEM = '.dropdown-menu.show .dropdown-item';

/**
 * La app avisa con `beforeunload` si se abandona un formulario con cambios, y eso aborta la navegación del test. Se
 * neutraliza solo en este spec (el aviso no se prueba aquí). Debe registrarse antes que el de la app.
 */
const NO_UNLOAD_PROMPT = `window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true);`;

type Data = Record<string, unknown>;
type LayoutType = 'list' | 'edit' | 'read';
interface Layout {
  type: LayoutType;
  resolvedFrom?: LayoutType;
  components: { desktop: { name: string }[] };
}

let b: Browser;
let page: Page;
let aId = '';
let bId = '';
let recordsA: EntityRecordsPage;

/**
 * Lo que observa cada test normal y comprueba después su `it.fails`. Un `it.fails` pasa con CUALQUIER error, así que solo
 * contiene la aserción del defecto. Si falta el dato (el test normal falló antes o no se ejecutó), termina sin error y
 * Vitest lo marca en rojo, en vez de darlo por bueno por otro motivo.
 */
const observed: { duplicateToast?: string; formLabels?: string[]; unlinked?: Data; blockedToast?: string; parentChildren?: { read: string[]; expected: string[] } } = {};
const EDITED_LABEL = 'Summary editado';

// ── API ─────────────────────────────────────────────────────────────────────────

const BASE_FIELD = { required: false, indexable: false, editable: true, comments: '', len: 0, size: 0 };
const field = (name: string, label: string, type = 'string', extra: Data = {}) => ({ ...BASE_FIELD, name, label, type, ...extra });
const TITLE = field('title', 'Title', 'string', { required: true, indexable: true });

/** Crea una entidad y ESPERA a que el POST termine (desde Node, para que ninguna navegación lo corte: BUG-12). */
async function createEntity({ name, label }: typeof A, fields: ReturnType<typeof field>[]): Promise<string> {
  const token = await page.evaluate<string>(`localStorage.getItem('token')`);
  const id = field('id', 'id', 'integer', { required: true, indexable: true, editable: false });
  const status = await fetch(`${BASE_URL}/api/v1/entities/?version=active`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ object_name: name, object_label: label, listAs: ['title'], fields: [id, ...fields] }),
    signal: AbortSignal.timeout(240_000),
  }).then((r) => r.status, (e: Error) => e.message);
  if (status !== 201) console.warn(`[studio-extended] POST /api/v1/entities/ (${name}) → ${status}`);
  const entityId = await waitForApiEntity(page, name, 30_000);
  expect(entityId, `${name} existe (POST → ${status})`).not.toBe('');
  expect((await api(page, 'GET', `/api/v1/entities/${entityId}?version=active&page=1&limit=1`)).status, `la tabla de ${name} existe`).toBe(200);
  return entityId;
}

const entity = async (id: string): Promise<ApiEntity | undefined> => (await apiEntities(page)).find((e) => e.id === id);
const named = async (name: string) => (await apiEntities(page)).filter((e) => e.objectName === name);
const putEntity = (id: string, body: unknown) => api<{ message: string }>(page, 'PUT', `/api/v1/entities/${id}?version=active`, body);

const postRecord = (id: string, data: Data) => api<{ message: string; data: { id: string }[] }>(page, 'POST', `/api/v1/entities/${id}?version=active`, data);

/** Alta de un registro de A. `category` y `code` siempre van informados: STX-04 los hace Required y Unique. */
async function addRecord(title: string, data: Data = {}): Promise<string> {
  const r = await postRecord(aId, { title: `qa_e2e_stx_${title}`, category: 'high', code: title, ...data });
  expect(r.status, `alta de ${title}: ${r.json?.message}`).toBe(201);
  return r.json.data[0].id;
}

async function readRecord(entityId: string, id: string): Promise<Data> {
  const r = await api<{ data: { data: Data }[] }>(page, 'GET', `/api/v1/entities/${entityId}/${id}?version=active`);
  expect(r.status, `leer el registro ${id}`).toBe(200);
  return r.json.data[0].data;
}

const layout = async (type: LayoutType) => (await api<{ data: Layout }>(page, 'GET', `/api/v1/entities/${aId}/layout?version=active&type=${type}`)).json.data;

/** Entidades de esta ejecución (también un duplicado que STX-01 no hubiera bloqueado) o temporales ya caducadas. */
async function tempEntities(): Promise<ApiEntity[]> {
  return (await apiEntities(page)).filter((e) => {
    const ts = Number(e.objectName.match(TEMP_ENTITY)?.[1] ?? NaN);
    return ts === stamp || Date.now() - ts > STALE_MS;
  });
}

/** Borra registros y entidades temporales y comprueba por API que no quede ninguna. */
async function cleanup(): Promise<void> {
  const temp = await tempEntities();
  // A guarda la clave de la relación hacia B: primero sus registros.
  temp.sort((x, y) => x.objectName.localeCompare(y.objectName));
  for (const e of temp) {
    const r = await api<{ data: { id: string }[] }>(page, 'GET', `/api/v1/entities/${e.id}?version=active&page=1&limit=500`);
    for (const rec of r.json?.data ?? []) await api(page, 'DELETE', `/api/v1/entities/${e.id}/${rec.id}?version=active`);
  }
  for (const e of temp) {
    const del = await api<{ message: string }>(page, 'DELETE', `/api/v1/entities/?version=active&entities=${e.id}`);
    if (del.status !== 200) console.warn(`[studio-extended] DELETE ${e.objectName} → ${del.status} ${del.json?.message}`);
  }
  expect((await tempEntities()).map((e) => e.objectName), 'entidades temporales sin borrar').toEqual([]);
  for (const e of temp) expect((await api(page, 'GET', `/api/v1/entities/${e.id}/fields?version=active`)).status, `${e.objectName} borrada`).toBe(404);
}

// ── Studio ──────────────────────────────────────────────────────────────────────

/**
 * Abre Studio desde cero y el panel de la entidad (por defecto, A). Al abrirse, el panel pide sus permisos y después otra vez la lista de
 * entidades, y esa respuesta reinicia el formulario: se espera a ella y a que la red quede en reposo 1 s, para no perder lo
 * que se escriba.
 */
async function openPanel(id = aId): Promise<StudioEntityPanel> {
  const studio = new StudioPage(page);
  await studio.goto();
  const panel = await studio.openEntity(id);
  await waitUntil(
    page,
    `(() => {
      const reqs = window.__reqs ?? [];
      const permissions = reqs.findLastIndex(r => r.url.includes('/entities/${id}/permissions'));
      const reload = reqs.slice(permissions + 1).filter(r => /\\/entities\\/\\?version=active$/.test(r.url));
      const idle = reqs.every(r => r.status !== 0);
      if (!idle || window.__idleCount !== reqs.length) { window.__idleCount = idle ? reqs.length : -1; window.__idleSince = Date.now(); }
      return permissions >= 0 && reload.length > 0 && idle && Date.now() - window.__idleSince >= 1000;
    })()`,
    30_000,
  );
  return panel;
}

/** Abre el panel y añade una fila sin guardar. Si un re-render descarta la fila, reabre el panel y lo repite una vez. */
async function openPanelWithNewField(name: string, label: string): Promise<StudioEntityPanel> {
  for (let attempt = 1; ; attempt++) {
    const panel = await openPanel();
    try {
      await panel.addField({ name, label, type: 'string' });
      return panel;
    } catch (e) {
      if (attempt >= 2) throw e;
    }
  }
}

/** Avisos de validación visibles en el panel. */
const panelErrors = () => evalJson<string[]>(page, `[...document.querySelectorAll('${PANEL} .invalid-feedback')].map(e => e.innerText.trim()).filter(Boolean)`);
/** Exige exactamente esos avisos. Save se deshabilita un render antes (~30 ms) de que se pinten: se espera a que lleguen. */
async function expectPanelErrors(expected: string[], message: string): Promise<void> {
  for (const end = Date.now() + 5_000; Date.now() < end && JSON.stringify(await panelErrors()) !== JSON.stringify(expected); ) await page.wait(100);
  expect(await panelErrors(), message).toEqual(expected);
}
const writes = async () => (await trackedRequests(page)).filter((r) => r.method !== 'GET');

/** Save del panel: espera el PUT y el toast, y devuelve su cuerpo. Exige que sea la única escritura. */
async function savePanel(panel: StudioEntityPanel, id = aId): Promise<{ fields?: { operation: string; target?: string; data?: Data }[]; relationships?: { operation: string; target?: string; data: Data }[]; properties?: Data }> {
  await resetTracking(page);
  await panel.save();
  const put = await waitForRequest(page, 'PUT', new RegExp(`/api/v1/entities/${id}\\?version=active$`));
  expect(put.status, `PUT: ${put.resp}`).toBe(200);
  await waitForToast(page, ENTITY_PANEL_TEXT.updated);
  expect((await writes()).map((r) => r.method), 'un único PUT').toEqual(['PUT']);
  return JSON.parse(put.body ?? '{}');
}

/** Elige `action` en el menú de la fila del atributo. */
async function attributeAction(panel: StudioEntityPanel, name: string, action: 'Configure Attribute' | 'Delete Attribute'): Promise<void> {
  const row = (await panel.attributes()).findIndex((a) => a.name === name);
  expect(row, `atributo ${name} en el panel`).toBeGreaterThan(0);
  await clickUntil(page, `document.querySelector('${PANEL} [id="row-${row}"] button.dropdown-toggle')`, `document.querySelector('${MENU_ITEM}')`, `el menú de ${name}`);
  await clickElement(page, `[...document.querySelectorAll('${MENU_ITEM}')].find(e => e.innerText.trim() === '${action}')`, action);
  await waitUntil(page, `document.querySelector('${MODAL}')`, 5_000);
  await page.wait(500); // animación del modal
}

/** Pulsa el botón del modal y espera a que se cierre o cambie de contenido. */
async function modalButton(text: string): Promise<void> {
  await clickButton(page, MODAL, text);
  await page.wait(700);
}

/** Abre el editor de layout desde Configuration. */
async function openLayoutEditor(name: 'Read' | 'Edit' | 'Table'): Promise<void> {
  const panel = await openPanel();
  await panel.openTab('Configuration');
  await clickUntil(page, `[...document.querySelectorAll('${PANEL} .btn-layout-action')].find(e => e.innerText.trim() === '${name}')`, `document.querySelector('${EDITOR} .palette-item-wrapper')`, `el layout ${name}`);
  await page.wait(800);
}

/** Quita del lienzo todos los campos. */
async function clearCanvas(): Promise<void> {
  const count = () => page.evaluate<number>(`document.querySelectorAll('${EDITOR} [data-id].component button.pi-times').length`);
  for (let left = await count(); left > 0; left = await count()) {
    await clickElement(page, `document.querySelector('${EDITOR} [data-id].component button.pi-times')`, 'quitar campo del layout');
    await waitUntil(page, `document.querySelectorAll('${EDITOR} [data-id].component button.pi-times').length < ${left}`, 5_000);
  }
}

/** Añade campos al lienzo con "⋮" › "Root", guarda y devuelve los nombres enviados. */
async function saveLayout(type: LayoutType, fields: string[]): Promise<void> {
  for (const f of fields) {
    const toggle = `[...document.querySelectorAll('${EDITOR} .palette-item-wrapper')].find(e => JSON.parse(e.dataset.component).name === '${f}')?.querySelector('.layout-add-toggle')`;
    await clickUntil(page, toggle, `document.querySelector('${MENU_ITEM}')`, `"⋮" de ${f}`);
    await clickElement(page, `[...document.querySelectorAll('${MENU_ITEM}')].find(e => e.innerText.trim() === 'Root')`, '"Root"');
    await waitUntil(page, `!document.querySelector('${MENU_ITEM}')`, 5_000);
    await page.wait(400);
  }
  await resetTracking(page);
  await clickButton(page, `${EDITOR} .offcanvas-header`, 'Save');
  const post = await waitForRequest(page, 'POST', new RegExp(`/api/v1/entities/${aId}/layout\\?version=active$`));
  expect(post.status, `POST layout: ${post.resp}`).toBe(200);
  await waitForToast(page, 'Layout saved successfully.');
  const saved = await layout(type);
  expect([saved.type, saved.components.desktop.map((c) => c.name)], `layout ${type} guardado`).toEqual([type, fields]);
}

/** Elige una opción. El panel puede cerrarse entre abrirlo y el clic: se reabre y se reintenta con esperas cortas. */
async function pickOption(select: TreeSelect, label: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await select.open();
      await page.wait(400); // animación del panel
      await page.find(`${TreeSelect.option(label)} .p-treenode-content`, { timeout: 5_000 }).click({ timeout: 5_000 });
      await waitUntil(page, `document.querySelector('${select.labelSelector}')?.innerText.trim() === ${JSON.stringify(label)}`, 5_000);
      break;
    } catch (e) {
      // El clic pudo registrarse con retraso: repetirlo deseleccionaría la opción.
      if ((await select.label()) === label) break;
      if (attempt >= 3) throw e;
      await select.close();
    }
  }
  await select.close();
}

/** Etiquetas de A que se muestran en la sección "Basic Information" de la vista del registro. */
async function viewLabels(id: string, candidates: string[]): Promise<string[]> {
  await navigate(page, `${recordsA.path}/view/${id}`);
  // El pie ("Last Updated") se pinta antes que los campos: se espera a que aparezca alguno.
  const shown = `(document.querySelector('.main-content')?.innerText ?? '').split('\\n').some(l => ${JSON.stringify(candidates)}.includes(l.trim()))`;
  await waitUntil(page, shown, 15_000);
  await page.wait(300);
  const lines = ((await recordsA.viewText('Last Updated')).split('Basic Information')[1] ?? '').split('Last Updated')[0].split('\n').map((l) => l.trim());
  return candidates.filter((c) => lines.includes(c));
}

// ────────────────────────────────────────────────────────────────────────────────

describe.skipIf(!ENABLED)('Studio ampliado · atributos, layouts y relaciones @studio-schema', () => {
  beforeAll(async () => {
    b = await startBrowser();
    page = await loggedInPage(b, { initScript: `${NO_UNLOAD_PROMPT}\n${TRACK_SCRIPT}` });
    await cleanup();
    aId = await createEntity(A, [
      TITLE,
      field('summary', 'Summary'),
      field('legacy', 'Legacy'),
      field('category', 'Category'),
      field('code', 'Code'),
      field('position', 'Position', 'integer'),
      field('note', 'Note'),
    ]);
    bId = await createEntity(B, [TITLE]);
    recordsA = new EntityRecordsPage(page, aId, A.label);
  }, 600_000);

  afterAll(async () => {
    if (!b) return;
    try {
      if (page) await cleanup();
    } finally {
      await b.stop();
    }
  }, 300_000);

  it('STX-01 (TR0978, TR1015) – el alta normaliza los espacios del nombre y bloquea una entidad con nombre duplicado', async () => {
    const studio = new StudioPage(page);
    await studio.goto();
    await studio.openAddEntity();
    const value = (sel: string) => page.evaluate<string>(`document.querySelector('${sel}')?.value ?? ''`);
    await page.find(STUDIO_SEL.objectName).fill('Value with a space');
    expect(await value(STUDIO_SEL.objectName), 'nombre de entidad normalizado').toBe('value_with_a_space');

    await studio.fillNameStep(A.name, 'QA STX duplicada');
    await studio.addWizardAttribute({ name: 'title', label: 'Title', type: 'string', required: true });
    await page.find(STUDIO_SEL.fieldName(1)).fill('Field with a space');
    expect(await value(STUDIO_SEL.fieldName(1)), 'nombre de atributo normalizado').toBe('field_with_a_space');
    await page.find(STUDIO_SEL.fieldName(1)).fill('title');

    await resetTracking(page);
    await studio.submitWizard();
    const post = await waitForRequest(page, 'POST', /\/api\/v1\/entities\/?\?version=active$/, 60_000);
    expect(post.status, post.resp).toBe(400);
    expect(post.resp).toContain('entity_name_already_exists');
    expect((await named(A.name)).map((e) => [e.id, e.objectLabel]), 'no se crea otra y la original no cambia').toEqual([[aId, A.label]]);

    await page.wait(1_500); // el toast llega justo después de la respuesta
    const toast = (await trackedToasts(page)).join(' | ');
    expect(toast, 'aparece un aviso').not.toBe('');
    observed.duplicateToast = toast;
  }, 120_000);

  // BUG en qaregression (2026-12-28): la API devuelve `entity_name_already_exists`, pero la UI solo muestra "Error creating
  // entity.". TR0978 pide que el aviso diga que el nombre ya existe. Cuando se corrija, este test fallará: cambiar
  // `it.fails` por `it`.
  it.fails('STX-01b (TR0978) – el aviso de entidad duplicada explica que el nombre ya existe (BUG: hoy es genérico)', () => {
    if (observed.duplicateToast === undefined) return;
    expect(observed.duplicateToast).toMatch(/already exists/i);
  });

  it('STX-02 (TR0986, TR0987) – un atributo con nombre duplicado, "id" o vacío no se guarda y el esquema no cambia', async () => {
    const before = (await entity(aId))!.fields;
    for (const name of ['title', 'id']) {
      await openPanelWithNewField(name, 'Duplicado');
      await waitUntil(page, `document.querySelector('${ENTITY_PANEL_SEL.save}')?.disabled`, 5_000);
      await expectPanelErrors(['This field name already exists in the entity, please choose another one'], `aviso con "${name}"`);
      const r = await putEntity(aId, { fields: [{ operation: 'add', data: field(name, 'Duplicado') }] });
      expect([r.status, r.json.message], `API con "${name}"`).toEqual([400, 'status_messages.field_already_exists_in_the_entity']);
    }

    const panel = await openPanelWithNewField('temporal', 'Sin nombre');
    await page.find(ENTITY_PANEL_SEL.fieldName(before.length)).clear();
    await resetTracking(page);
    // Según el momento, Save se deshabilita solo o al pulsarlo. El clic puede coincidir con ese cambio: decide la espera final.
    const disabled = `document.querySelector('${ENTITY_PANEL_SEL.save}')?.disabled`;
    await waitUntil(page, disabled, 1_500).catch(() => panel.save().catch(() => undefined));
    await waitUntil(page, disabled, 5_000);
    await expectPanelErrors(['Required'], 'aviso sin nombre');
    expect(await writes(), 'no se envía nada').toEqual([]);
    const r = await putEntity(aId, { fields: [{ operation: 'add', data: field('', 'Sin nombre') }] });
    expect([r.status, r.json.message], 'API sin nombre').toEqual([400, 'status_messages.name_attribute_is_required']);

    expect((await entity(aId))!.fields, 'el esquema no cambia').toEqual(before);
  }, 180_000);

  it('STX-03 (TR1313–1315) – editar un atributo y borrar otro envía un único PUT y conserva los demás campos y los datos', async () => {
    const id = await addRecord('edit', { summary: 'resumen', legacy: 'viejo', position: 5, note: 'nota' });
    const before = (await entity(aId))!.fields;
    const label = EDITED_LABEL;

    let panel = await openPanel();
    const row = (await panel.attributes()).findIndex((a) => a.name === 'summary');
    await page.find(ENTITY_PANEL_SEL.fieldLabel(row)).fill(label);
    expect((await savePanel(panel)).fields?.map((f) => [f.operation, f.target, f.data?.label])).toEqual([['update', 'summary', label]]);
    const edited = before.map((f) => (f.name === 'summary' ? { ...f, label } : f));
    expect((await entity(aId))!.fields, 'solo cambia la etiqueta').toEqual(edited);

    panel = await openPanel();
    expect((await panel.attributes())[row], 'persiste en Studio').toMatchObject({ name: 'summary', label });
    await attributeAction(panel, 'legacy', 'Delete Attribute');
    await modalButton('Accept');
    expect((await panel.attributes()).map((a) => a.name)).not.toContain('legacy');
    expect((await savePanel(panel)).fields).toEqual([{ operation: 'delete', target: 'legacy' }]);
    expect((await entity(aId))!.fields, 'solo desaparece el borrado').toEqual(edited.filter((f) => f.name !== 'legacy'));

    const data = await readRecord(aId, id);
    expect(data, 'los datos de los demás campos siguen').toMatchObject({ title: 'qa_e2e_stx_edit', summary: 'resumen', position: 5, note: 'nota' });
    expect(data).not.toHaveProperty('legacy');

    await navigate(page, `${recordsA.path}/create`);
    const labels = await recordsA.formLabels();
    expect(labels, 'el atributo borrado sale del formulario').not.toContain('Legacy');
    observed.formLabels = labels;
  }, 180_000);

  // PENDIENTE de confirmar con desarrollo (qaregression, 2026-12-28): la etiqueta editada se guarda en el esquema y se ve en
  // Studio, pero el formulario muestra la anterior, que es la que conservan las traducciones de la entidad. Falta saber si
  // es así por diseño. Si es un bug, al corregirlo este test fallará: cambiar `it.fails` por `it`. Si es por diseño,
  // sustituirlo por un test normal que espere la etiqueta anterior.
  it.fails('STX-03b (TR1313–1315) – el formulario muestra la etiqueta editada (pendiente de confirmar: hoy muestra la anterior)', () => {
    if (observed.formLabels === undefined) return;
    expect(observed.formLabels).toContain(EDITED_LABEL);
  });

  it('STX-04 (TR0992, TR1198, TR0998) – Required, Unique y Options se aplican en el formulario y en la API', async () => {
    let panel = await openPanel();
    await attributeAction(panel, 'category', 'Configure Attribute');
    await setCheckbox(page, `${MODAL} #required`, true);
    const options = [{ label: 'Alta', value: 'high' }, { label: 'Baja', value: 'low' }];
    for (const [i, o] of options.entries()) {
      await clickUntil(page, buttonByText(MODAL, '+'), `document.querySelector('${MODAL} input[name="options[${i}].label"]')`, 'añadir opción');
      await page.find(`${MODAL} input[name="options[${i}].label"]`).fill(o.label);
      await page.find(`${MODAL} input[name="options[${i}].value"]`).fill(o.value);
    }
    await modalButton('Save');
    await attributeAction(panel, 'code', 'Configure Attribute');
    await setCheckbox(page, `${MODAL} #unique`, true);
    await modalButton('Save');
    await savePanel(panel);
    const fields = (await entity(aId))!.fields;
    expect(fields.find((f) => f.name === 'category')).toMatchObject({ required: true, options });
    expect(fields.find((f) => f.name === 'code')).toMatchObject({ unique: true });

    const isAddEnabled = () => page.evaluate<boolean>(`(${buttonByText('.main-content', 'Add')})?.disabled === false`);
    await addRecord('unico');
    await navigate(page, `${recordsA.path}/create`);
    expect(await recordsA.formLabels()).toEqual(expect.arrayContaining(['Category *', 'Code']));
    await recordsA.fillText('title', 'qa_e2e_stx_repetido');
    await recordsA.fillText('code', 'unico');
    expect(await isAddEnabled(), '"Add" sin el requerido').toBe(false);
    const category = new TreeSelect(page, '.main-content [id="category"].p-treeselect');
    expect(await category.getOptions(), 'Options del atributo').toEqual(options.map((o) => o.label));
    await pickOption(category, 'Alta');
    await waitUntil(page, `(${buttonByText('.main-content', 'Add')})?.disabled === false`, 5_000);

    await resetTracking(page);
    await clickButton(page, '.main-content', 'Add');
    const post = await waitForRequest(page, 'POST', /\/api\/v1\/entities\/records\/tree$/);
    expect(post.status, `valor repetido: ${post.resp}`).toBe(400);
    await waitUntil(page, `(window.__toasts ?? []).length > 0`, 5_000).catch(() => undefined);
    expect((await trackedToasts(page)).join(' | '), 'aviso del valor repetido').toMatch(/exists|unique/i);

    const missing = await postRecord(aId, { title: 'qa_e2e_stx_sin_categoria', code: 'otro' });
    expect([missing.status, missing.json.message]).toEqual([400, 'The field category is required']);
    const repeated = await postRecord(aId, { title: 'qa_e2e_stx_repetido', category: 'low', code: 'unico' });
    expect(repeated.status).toBe(400);
    expect(repeated.json.message).toMatch(/unique field \[Code\] already exists/);
    const all = await api<{ data: { data: Data }[] }>(page, 'GET', `/api/v1/entities/${aId}?version=active&page=1&limit=100`);
    expect(all.json.data.filter((r) => r.data.code === 'unico'), 'no se guarda ningún repetido').toHaveLength(1);
  }, 180_000);

  // Va antes que los layouts: guarda desde el formulario por defecto, que incluye la relación.
  // TODO: hallazgo sin cubrir (qaregression, 2026-12-28): con la relación ya en 1:1, la API permitió que dos registros de A
  // apuntaran al mismo registro de B (dos PATCH de `qa_rel_id`, los dos con 200). Confirmar con desarrollo si debe
  // rechazarlo y, si es así, añadir un caso.
  it('STX-07 (TR1199, TR1200) – cambiar una relación M:1 a 1:1 limpia los vínculos y los registros se pueden volver a guardar', async () => {
    const relationName = `${aId}.${REL.key}_${bId}.id`;
    const added = await putEntity(aId, {
      relationships: [{ operation: 'add', data: { relationName, relationshipType: 'many-to-one', label: 'QA Rel', lEntity: aId, lKey: REL.key, localName: REL.name, rEntity: bId, rKey: 'id', foreignName: 'qa_as', foreignLabel: 'QA As' } }],
    });
    expect(added.status, added.json?.message).toBe(200);
    const target = await postRecord(bId, { title: 'qa_e2e_stx_destino' });
    expect(target.status).toBe(201);
    const targetId = target.json.data[0].id;
    // Como lo hace el formulario: el vínculo se envía por `records/tree`.
    const linked: string[] = [];
    for (const title of ['vinculo_1', 'vinculo_2']) {
      const r = await api<{ message: string }>(page, 'POST', '/api/v1/entities/records/tree', {
        entity: aId,
        record: { title: `qa_e2e_stx_${title}`, category: 'high', code: title, [REL.name]: [{ record: { id: targetId }, operation: 'add' }] },
        children: [],
      });
      expect(r.status, `alta de ${title}: ${r.json?.message}`).toBe(201);
    }
    const all = await api<{ data: { id: string; data: Data }[] }>(page, 'GET', `/api/v1/entities/${aId}?version=active&page=1&limit=100`);
    linked.push(...all.json.data.filter((r) => String(r.data.title).startsWith('qa_e2e_stx_vinculo_')).map((r) => r.id));
    expect(linked).toHaveLength(2);
    const before = new Map<string, Data>();
    for (const id of linked) before.set(id, await readRecord(aId, id));
    expect([...before.values()].map((d) => d[REL.key]), 'los dos apuntan al mismo registro').toEqual([targetId, targetId]);

    const panel = await openPanel();
    const toggle = `[...document.querySelectorAll('${PANEL} [role=row]')].find(r => !r.querySelector('input') && r.innerText.includes('Many to One'))?.querySelector('.dropdown-toggle')`;
    await clickUntil(page, toggle, `document.querySelector('${MENU_ITEM}')`, 'el menú de la relación');
    await clickElement(page, `[...document.querySelectorAll('${MENU_ITEM}')].find(e => e.innerText.trim() === 'Edit Relation')`, '"Edit Relation"');
    await waitUntil(page, `document.querySelector('${MODAL} select[name="relationshipType"]')`, 5_000);
    await page.wait(800);
    await selectByValue(page, `${MODAL} select[name="relationshipType"]`, 'one-to-one');
    // Al cambiar el tipo, el modal vacía las claves.
    await page.find(`${MODAL} input[name="lKey"]`).fill(REL.key);
    await selectByValue(page, `${MODAL} select[name="rKey"]`, 'id');
    await modalButton('Continue');
    expect(await page.evaluate<string>(`document.querySelector('${MODAL}')?.innerText ?? ''`), 'avisa de que se borran los vínculos').toMatch(/currently related records in the table will be deleted/);
    await modalButton('Accept');
    const body = await savePanel(panel);
    expect(body.relationships?.map((r) => [r.operation, r.data.relationshipType])).toEqual([['update', 'one-to-one']]);

    for (const id of [aId, bId]) {
      const r = await api<{ data: { relationshipType: string }[] }>(page, 'GET', `/api/v1/entities/${id}/relationships?version=active`);
      expect(r.json.data.map((x) => x.relationshipType), 'un solo vínculo 1:1 en las dos entidades').toEqual(['one-to-one']);
    }
    expect(await readRecord(bId, targetId), 'el registro relacionado sigue').toMatchObject({ title: 'qa_e2e_stx_destino' });

    // Un registro que tenía vínculo se edita desde el formulario y se vuelve a relacionar.
    const [first, second] = linked;
    await recordsA.goto(); // "Update" vuelve a la página anterior: se entra desde el listado
    await navigate(page, `${recordsA.path}/${first}`);
    await recordsA.formLabels();
    const title = String(before.get(first)!.title);
    await waitUntil(page, `document.querySelector('.main-content [name="title"]')?.value === ${JSON.stringify(title)}`, 20_000);
    expect(await recordsA.relatedLabel(REL.name), 'el formulario ya no muestra el vínculo').not.toContain('qa_e2e_stx_destino');
    await recordsA.fillText('title', `${title}_editado`);
    await recordsA.pickRelated(REL.name, 'qa_e2e_stx_destino');
    await recordsA.update();
    expect(await readRecord(aId, first)).toMatchObject({ title: `${title}_editado`, category: 'high', [REL.key]: targetId });

    // El que no se tocó conserva sus datos y ya no muestra el vínculo anterior.
    const after = await readRecord(aId, second);
    expect(after, 'los demás datos no cambian').toMatchObject({ title: before.get(second)!.title, category: 'high', code: before.get(second)!.code });
    expect(after[REL.name] ?? null, 'sin vínculo').toBeNull();
    observed.unlinked = after;
  }, 240_000);

  // BUG en qaregression (2026-12-28): al pasar de M:1 a 1:1, `qa_rel` queda en `null`, pero `qa_rel_id` conserva el ID
  // anterior, aunque el modal avisa de que los vínculos se borran. Cuando se corrija, este test fallará: cambiar
  // `it.fails` por `it`.
  it.fails('STX-07b (TR1199) – el cambio a 1:1 también vacía la clave del vínculo (BUG: hoy conserva el ID anterior)', () => {
    if (observed.unlinked === undefined) return;
    expect(observed.unlinked[REL.key] ?? null).toBeNull();
  });

  it('STX-05 (TR1265, TR1546) – el listado muestra las columnas del layout Table y respeta el orden por defecto', async () => {
    const ids: Record<number, string> = {};
    for (const n of [9, 10, 1]) ids[n] = await addRecord(`orden_${n}`, { position: n });
    await openLayoutEditor('Table');
    await saveLayout('list', ['position', 'title']);

    const panel = await openPanel();
    await panel.openTab('Configuration');
    await new TreeSelect(page, `${PANEL} [id="defaultSortColumn"]`).select('Position');
    await new TreeSelect(page, `${PANEL} [id="defaultSortDirection"]`).select('Descending');
    expect((await savePanel(panel)).properties).toEqual({ defaultSortColumn: 'position', defaultSortDirection: 'DESC' });
    expect(await entity(aId)).toMatchObject({ defaultSortColumn: 'position', defaultSortDirection: 'DESC' });

    await recordsA.goto();
    expect((await recordsA.columns()).filter(Boolean), 'solo las columnas del layout, en su orden').toEqual(['Position', 'Title']);
    const mine = (await recordsA.rows()).map((r) => r.id).filter((id) => Object.values(ids).includes(id));
    expect(mine, 'orden numérico descendente').toEqual([ids[10], ids[9], ids[1]]);
    expect(await recordsA.rowByColumn(ids[10])).toMatchObject({ Position: '10', Title: 'qa_e2e_stx_orden_10' });
  }, 180_000);

  it('STX-06 (TR1490–1492) – sin layout Read la vista usa el de Edit; con los dos, cada uno mantiene sus campos', async () => {
    const id = await addRecord('layout', { position: 3, note: 'nota' });
    const candidates = ['Position', 'Note', 'Code'];
    await openLayoutEditor('Edit');
    await saveLayout('edit', ['title', 'position']);
    expect(await layout('read'), 'Read se resuelve con el de Edit').toMatchObject({ resolvedFrom: 'edit' });
    expect(await viewLabels(id, candidates), 'la vista usa el layout de Edit').toEqual(['Position']);

    await openLayoutEditor('Read');
    expect(await page.evaluate<string>(`document.querySelector('${EDITOR}').innerText`)).toContain('This Read layout is using the Edit layout because no Read layout has been configured yet');
    await clearCanvas();
    await saveLayout('read', ['note', 'code']);
    expect((await layout('edit')).components.desktop.map((c) => c.name), 'el de Edit no cambia').toEqual(['title', 'position']);

    expect(await viewLabels(id, candidates), 'la vista usa el layout Read').toEqual(['Note', 'Code']);
    await navigate(page, `${recordsA.path}/${id}`);
    expect(await recordsA.formLabels(), 'el formulario usa el layout Edit').toEqual(['Title *', 'Position']);
  }, 180_000);

  it('STX-08 (TR0988) – Studio bloquea el borrado de una entidad con registros, y la entidad y sus datos siguen', async () => {
    const id = await addRecord('bloqueo', { note: 'intacta' });
    const panel = await openPanel();
    expect((await panel.openDelete()).title).toBe(`Delete entity (${A.label})`);
    await resetTracking(page);
    await panel.confirmDelete();
    const del = await waitForRequest(page, 'DELETE', new RegExp(`/api/v1/entities/\\?version=active&entities=${aId}$`), 60_000);
    expect(del.status, del.resp).toBe(400);
    expect(del.resp).toContain('can_not_delete_a_entity_with_records');
    expect(await entity(aId), 'la entidad sigue').toMatchObject({ objectName: A.name });
    expect(await readRecord(aId, id), 'el registro sigue').toMatchObject({ title: 'qa_e2e_stx_bloqueo', note: 'intacta' });

    await page.wait(1_500); // el toast llega justo después de la respuesta
    const toast = (await trackedToasts(page)).join(' | ');
    expect(toast, 'aparece un aviso').not.toBe('');
    observed.blockedToast = toast;
  }, 120_000);

  // BUG en qaregression (2026-12-28): la API devuelve `can_not_delete_a_entity_with_records`, pero la UI solo muestra "Error
  // deleting the entity.". TR0988 pide que el aviso diga que la entidad tiene registros. Cuando se corrija, este test
  // fallará: cambiar `it.fails` por `it`.
  it.fails('STX-08b (TR0988) – el aviso de borrado bloqueado explica que la entidad tiene registros (BUG: hoy es genérico)', () => {
    if (observed.blockedToast === undefined) return;
    expect(observed.blockedToast).toMatch(/record/i);
  });

  describe('Alta y borrado de relaciones', () => {
    const C = { name: `qa_e2e_stx_c_${stamp}`, label: `QA STX C ${stamp}` };
    const D = { name: `qa_e2e_stx_d_${stamp}`, label: `QA STX D ${stamp}` };
    let cId = '';
    let dId = '';

    interface ApiRelation {
      relationName: string;
      relationshipType: string;
      localName: string;
      foreignName: string;
      lEntity: string;
      rEntity: string;
      lKey: string;
      rKey: string;
    }
    const apiRelations = async (id: string) => {
      const r = await api<{ data: ApiRelation[] }>(page, 'GET', `/api/v1/entities/${id}/relationships?version=active`);
      expect(r.status, 'leer las relaciones').toBe(200);
      return r.json.data;
    };
    /** Relaciones del panel, también las de "Relations from other entities": Studio lista ahí las M:M propias. */
    const RELATION_ROWS = `[...document.querySelectorAll('${PANEL} [role=row]:not(.rdt_TableHeadRow)')].filter(r => !r.querySelector('input') && r.querySelectorAll('[role=cell]').length >= 4)`;
    const panelRelations = () => evalJson<string[][]>(page, `${RELATION_ROWS}.map(r => [...r.querySelectorAll('[role=cell]')].slice(0, 4).map(c => c.innerText.trim()))`);

    const addTitled = async (id: string, title: string): Promise<string> => {
      const r = await postRecord(id, { title: `qa_e2e_stx_${title}` });
      expect(r.status, `alta de ${title}: ${r.json?.message}`).toBe(201);
      return r.json.data[0].id;
    };
    const link = async (id: string, record: string, relation: string, targets: string[]) => {
      const body = { [relation]: targets.map((t) => ({ record: { id: t }, operation: 'add' })) };
      const r = await api<{ message: string }>(page, 'PATCH', `/api/v1/entities/${id}?version=active&filter%5Bid%5D=${record}`, body);
      expect(r.status, `vincular ${relation}: ${r.json?.message}`).toBe(200);
    };
    /** Datos del registro con sus relaciones. */
    const enriched = async (id: string, record: string): Promise<Data> => {
      const r = await api<{ data: { data: Data }[] }>(page, 'GET', `/api/v1/entities/${id}/${record}?version=active&enriched=true`);
      expect(r.status, `leer el registro ${record}`).toBe(200);
      return r.json.data[0].data;
    };
    /** Ids relacionados: la API devuelve un objeto si hay uno, una lista si hay varios y nada si no hay. */
    const relatedIds = (data: Data, relation: string) => [data[relation] ?? []].flat().map((x) => (x as { id: string }).id).sort();

    beforeAll(async () => {
      cId = await createEntity(C, [TITLE, field('note', 'Note')]);
      dId = await createEntity(D, [TITLE, field('note', 'Note')]);
    }, 600_000);

    const CREATED: { ui: string; input: RelationshipInput }[] = [
      { ui: 'One to One', input: { type: 'one-to-one', localKey: 'uno_id', localName: 'uno', label: 'QA Uno', relatedEntity: D.label, relatedKey: 'id', foreignName: 'uno_inv', foreignLabel: 'QA Uno Inv' } },
      { ui: 'One to Many', input: { type: 'one-to-many', localKey: 'id', localName: 'hijos', label: 'QA Hijos', relatedEntity: D.label, relatedKey: 'padre_id', foreignName: 'padre', foreignLabel: 'QA Padre' } },
      { ui: 'Many to Many', input: { type: 'many-to-many', localKey: 'id', localName: 'varios', label: 'QA Varios', relatedEntity: D.label, relatedKey: 'id', foreignName: 'varios_inv', foreignLabel: 'QA Varios Inv' } },
    ];

    it.each(CREATED)('STX-09 – crear una relación $input.type desde Studio la guarda en las dos entidades y permite vincular registros', async ({ ui, input }) => {
      const before = await apiRelations(cId);
      const panel = await openPanel(cId);
      const dialog = await panel.openAddRelation();
      await dialog.fill(input);
      expect(await dialog.values()).toEqual(input);
      await dialog.continue();
      expect(await apiRelations(cId), 'nada se guarda antes de Save').toEqual(before);
      const body = await savePanel(panel, cId);
      expect(body.relationships?.map((r) => [r.operation, r.data.relationshipType, r.data.localName])).toEqual([['add', input.type, input.localName]]);

      const expected = { relationshipType: input.type, lEntity: cId, rEntity: dId, lKey: input.localKey, rKey: input.relatedKey, localName: input.localName, foreignName: input.foreignName };
      for (const id of [cId, dId]) {
        const all = await apiRelations(id);
        expect(all, 'una relación más').toHaveLength(before.length + 1);
        expect(all.find((r) => r.localName === input.localName), `en ${id === cId ? 'C' : 'D'}`).toMatchObject(expected);
      }
      await openPanel(cId);
      expect(await panelRelations(), 'persiste en Studio').toContainEqual([input.localName, input.label, ui, D.label]);

      // La relación funciona: un vínculo se lee desde los dos lados.
      const [c, d] = [await addTitled(cId, `${input.localName}_c`), await addTitled(dId, `${input.localName}_d`)];
      if (input.type === 'one-to-many') {
        // El hijo guarda la clave. El padre se comprueba con el filtro, porque su lectura no trae los hijos (STX-09b).
        await link(dId, d, input.foreignName, [c]);
        expect(relatedIds(await enriched(dId, d), input.foreignName), 'el hijo apunta al padre').toEqual([c]);
        const filter = `limit=10&page=1&key=${input.foreignName}&operator=eq&value=${c}&condition=AND&open_parens=0&close_parens=0`;
        const children = await api<{ data: { id: string }[] }>(page, 'GET', `/api/v1/entities/${dId}?version=active&${filter}`);
        expect(children.json.data.map((x) => x.id), 'hijos del padre, por filtro').toEqual([d]);
        observed.parentChildren = { read: relatedIds(await enriched(cId, c), input.localName), expected: [d] };
      } else {
        await link(cId, c, input.localName, [d]);
        expect([relatedIds(await enriched(cId, c), input.localName), relatedIds(await enriched(dId, d), input.foreignName)]).toEqual([[d], [c]]);
      }
    }, 180_000);

    // BUG-18b (tests/APIs/BACKEND_BUGS_REPORT.md; 2026-12-30): con la relación definida como one-to-many, leer el padre con
    // `enriched=true` no devuelve sus hijos, aunque se vinculen desde el hijo. Cuando se corrija: cambiar `it.fails` por `it`.
    it.fails('STX-09b – en una relación one-to-many, leer el padre con enriched=true devuelve sus hijos (BUG-18b: hoy no los incluye)', () => {
      if (observed.parentChildren === undefined) return;
      expect(observed.parentChildren.read).toEqual(observed.parentChildren.expected);
    });

    it('STX-10 – borrar una relación la quita del esquema y de la UI, y los registros de los dos lados siguen intactos', async () => {
      const definition = (type: string, lKey: string, localName: string, label: string, extra: Data = {}) => ({
        operation: 'add',
        data: { relationName: `${cId}.${lKey}_${dId}.id${type === 'many-to-many' ? `_${localName}` : ''}`, relationshipType: type, label, lEntity: cId, lKey, localName, rEntity: dId, rKey: 'id', foreignName: `${localName}_inv`, foreignLabel: `${label} Inv`, ...extra },
      });
      const added = await putEntity(cId, {
        relationships: [
          definition('many-to-one', 'borrar_id', 'borrar', 'QA Borrar'),
          definition('many-to-many', 'id', 'conservar', 'QA Conservar', { joinEntity: `qa_e2e_stx_cd_${stamp}`, joinLKey: 'id', joinRKey: 'id' }),
        ],
      });
      expect(added.status, added.json?.message).toBe(200);
      const [c1, c2, d1] = [await addTitled(cId, 'borrar_c1'), await addTitled(cId, 'borrar_c2'), await addTitled(dId, 'borrar_d1')];
      for (const [id, record] of [[cId, c1], [cId, c2], [dId, d1]]) {
        const r = await api(page, 'PATCH', `/api/v1/entities/${id}?version=active&filter%5Bid%5D=${record}`, { note: `nota ${record}` });
        expect(r.status, 'nota').toBe(200);
      }
      for (const c of [c1, c2]) {
        await link(cId, c, 'borrar', [d1]);
        await link(cId, c, 'conservar', [d1]);
      }
      const both = [c1, c2].sort();
      const target = await enriched(dId, d1);
      expect([relatedIds(target, 'borrar_inv'), relatedIds(target, 'conservar_inv')], 'estado inicial').toEqual([both, both]);

      const recordsC = new EntityRecordsPage(page, cId, C.label);
      await navigate(page, `${recordsC.path}/create`);
      expect(await recordsC.formLabels(), 'control: el formulario muestra la relación').toContain('QA Borrar');

      const total = async (id: string) => (await api<{ pagination: { recordsTotal: number } }>(page, 'GET', `/api/v1/entities/${id}?version=active&page=1&limit=1`)).json.pagination.recordsTotal;
      const totals = [await total(cId), await total(dId)];
      const relations = await apiRelations(cId);
      const relationName = relations.find((r) => r.localName === 'borrar')!.relationName;
      const fields = (await entity(cId))!.fields;

      const panel = await openPanel(cId);
      expect(await panelRelations()).toContainEqual(['borrar', 'QA Borrar', 'Many to One', D.label]);
      const toggle = `${RELATION_ROWS}.find(r => r.querySelector('[role=cell]').innerText.trim() === 'borrar')?.querySelector('.dropdown-toggle')`;
      await clickUntil(page, toggle, `document.querySelector('${MENU_ITEM}')`, 'el menú de la relación');
      await clickElement(page, `[...document.querySelectorAll('${MENU_ITEM}')].find(e => e.innerText.trim() === 'Delete Relation')`, '"Delete Relation"');
      await waitUntil(page, `!${RELATION_ROWS}.some(r => r.querySelector('[role=cell]').innerText.trim() === 'borrar')`, 5_000);
      expect(await apiRelations(cId), 'nada se borra antes de Save').toEqual(relations);
      const body = await savePanel(panel, cId);
      expect(body.relationships).toEqual([{ operation: 'delete', target: relationName }]);

      // Esquema: solo desaparece esa relación, en las dos entidades.
      const names = (list: ApiRelation[]) => list.map((r) => r.localName).sort();
      for (const id of [cId, dId]) expect(names(await apiRelations(id))).toEqual(names(relations).filter((n) => n !== 'borrar'));
      expect((await entity(cId))!.fields, 'los atributos no cambian').toEqual(fields);

      // UI: Studio, formulario y listado.
      await openPanel(cId);
      const shown = (await panelRelations()).map((r) => r[0]);
      expect(shown).not.toContain('borrar');
      expect(shown, 'control: la otra relación sigue').toContain('conservar');
      await navigate(page, `${recordsC.path}/create`);
      const labels = await recordsC.formLabels();
      expect(labels).toContain('Note');
      expect(labels, 'el formulario ya no la muestra').not.toContain('QA Borrar');
      await recordsC.goto();
      expect(await recordsC.columns(), 'el listado ya no la muestra').not.toContain('QA Borrar');

      // Datos: mismos registros, con sus valores y el otro vínculo.
      expect([await total(cId), await total(dId)], 'no se borra ningún registro').toEqual(totals);
      for (const [id, record, title, other] of [
        [cId, c1, 'borrar_c1', [d1]],
        [cId, c2, 'borrar_c2', [d1]],
        [dId, d1, 'borrar_d1', both],
      ] as const) {
        const data = await enriched(id, record);
        expect(data, title).toMatchObject({ title: `qa_e2e_stx_${title}`, note: `nota ${record}` });
        expect(relatedIds(data, id === cId ? 'conservar' : 'conservar_inv'), `${title}: el otro vínculo sigue`).toEqual([...other]);
        expect(data).not.toHaveProperty(id === cId ? 'borrar' : 'borrar_inv');
      }
      // Los registros se pueden seguir editando.
      const edited = await api(page, 'PATCH', `/api/v1/entities/${cId}?version=active&filter%5Bid%5D=${c1}`, { note: 'editada' });
      expect(edited.status).toBe(200);
      expect(await readRecord(cId, c1)).toMatchObject({ title: 'qa_e2e_stx_borrar_c1', note: 'editada' });
    }, 240_000);
  });
});
