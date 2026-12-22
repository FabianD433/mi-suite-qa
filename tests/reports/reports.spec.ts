/**
 * DatAscend (QA Regression) – Settings › Reports (Report Builder): listado, creación con variables y secciones de
 * todos los tipos, validación de nombre de variable duplicado, vista de ejecución con filtros, edición del Color Theme y
 * borrado desde el menú ⋮.
 * Migrado de `automation-datascend` (Playwright: tests/reports/report.spec.ts, pages/reports/ReportsPage.ts,
 * data/reports.ts) a la arquitectura de esta suite (Vitest + Vibium, `loggedInPage`, idioma `en` garantizado por
 * tests/support/e2e-setup.ts).
 *
 * Aislamiento: NO se usa la entidad compartida "Test Case" de automation-datascend. El reporte `qa_e2e_report_<ts>` se
 * construye sobre la entidad estable `testEntities().record` (Sprint M en QA Regression), con dos registros temporales
 * propios `qa_e2e_rep_<ts>_1|2` creados por API: las variables por defecto filtran la tabla para que solo devuelva el
 * segundo, así el resultado no depende de los datos que haya en la entidad.
 *
 * Limpieza (`afterAll`, por API, aunque algún caso falle): borra el reporte y cualquier `qa_e2e_report_*` que haya
 * dejado una ejecución abortada, y los registros temporales (los registrados y cualquier `qa_e2e_rep_*` de la entidad);
 * verifica 404 en cada uno. Nunca toca nada sin prefijo.
 *
 * Casos del Test Run de QA Touch "Regression Test - DatAscend V 1.6.0":
 *  - TR1196: cambiar una variable en la tarjeta "Filters" de la vista y pulsar "Apply Filters" relanza el reporte con
 *    ese valor y la tabla muestra el nuevo resultado (las variables y la regla se configuran al crear el reporte).
 *  - TR1112: Icon + Color Theme de una sección (el Counter) se guardan y la vista los muestra. Las opciones del Icon
 *    no tienen texto: se compara el SVG elegido con el de la vista.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startBrowser, waitUntil, type Browser, type Page } from '../support/datascend';
import { activeTargetEnv, testEntities } from '../support/env';
import { TRACK_SCRIPT, resetTracking, trackedRequests, trackedToasts, waitForRequest, waitForToast } from '../support/network';
import { BUILDER_TEXT, ReportBuilderPage, SECTION_TYPE_LABEL, type SectionType } from '../support/pages/ReportBuilderPage';
import { ConfirmModal } from '../support/pages/ConfirmModal';
import { REPORTS_TEXT, ReportsListPage } from '../support/pages/ReportsListPage';
import { COLOR_THEMES, type ReportSectionDialog } from '../support/pages/ReportSectionDialog';
import { VARIABLE_TEXT, type ReportVariableInput } from '../support/pages/ReportVariableDialog';
import { ReportViewPage } from '../support/pages/ReportViewPage';
import { api, loggedInPage } from '../support/session';

const REPORT_PREFIX = 'qa_e2e_report_';
const RECORD_PREFIX = 'qa_e2e_rep_';

/**
 * Entidad del reporte por ambiente: etiqueta en el builder y campos usados por las reglas. Solo está verificada en
 * QA Regression; en otros ambientes la suite se omite hasta comprobar sus campos.
 */
const FIXTURES = {
  qaregression: {
    entity: 'Sprint M',
    keys: { order: 'order', startDate: 'start_date' },
  },
} as const;
const fixture = FIXTURES[activeTargetEnv() as keyof typeof FIXTURES];
const ENTITY = testEntities().record;

/** Regla del constructor; entre reglas el backend guarda el combinador ("and") como cadena. */
interface ApiRule {
  field: string;
  operator: string;
  value: unknown;
  valueSource: string;
}

interface ApiReport {
  id: string;
  name: string;
  metadata: { description?: string };
  queries: {
    id: string;
    name: string;
    metadata: { type: SectionType; width: number; widget?: Record<string, unknown> };
    jsonData?: { entity?: string; match?: { rules: (ApiRule | string)[] }; output?: { field: string; returnAs: string }[] };
  }[];
  variables: Record<string, unknown>[];
}

let b: Browser;
let page: Page;
const stamp = Date.now();
const reportName = `${REPORT_PREFIX}${stamp}`;
const recordTitle = (i: number) => `${RECORD_PREFIX}${stamp}_${i}`;
let reportId = '';
/** Reportes y registros temporales (se borran aunque algún caso falle). */
const tempReports = new Set<string>();
const tempRecords = new Set<string>();

const field = (label: string) => `${fixture?.entity}.${label}`;

/** Variables del reporte: sus valores por defecto dejan en la tabla solo el registro `_2`. */
const VARIABLES: ReportVariableInput[] = [
  { name: 'qa_str', label: 'QA String', type: 'String', defaultValue: `${RECORD_PREFIX}${stamp}` },
  { name: 'qa_num', label: 'QA Number', type: 'Number', defaultValue: '987651' },
  { name: 'qa_bool', label: 'QA Boolean', type: 'Boolean', defaultValue: 'false' },
  { name: 'qa_date', label: 'QA Date', type: 'Date', defaultValue: '01/15/2031' },
];

const SECTIONS = {
  table: { name: 'QA Table', type: 'table', width: 12 },
  counter: { name: 'QA Counter', type: 'counter', width: 4 },
  bar: { name: 'QA Bar', type: 'bar', width: 4 },
  pie: { name: 'QA Pie', type: 'pie', width: 4 },
  cards: { name: 'QA Cards', type: 'editableCard', width: 6 },
  embedded: { name: 'QA Embedded', type: 'iframe', width: 6 },
} as const satisfies Record<string, { name: string; type: SectionType; width: number }>;
const EMBED_URL = 'https://example.com/';
/** Controles del Pie Chart cuando hay un campo de salida Group (verificado en QA Regression). */
const CHART_PIE_LABELS = ['Label (Category)', 'Value'];

beforeAll(async () => {
  if (!fixture) return;
  b = await startBrowser();
  page = await adminPage();
  await cleanup(page);
  for (const i of [1, 2]) await createRecord(page, i);
});

afterAll(async () => {
  if (!b) return;
  try {
    const p = await adminPage();
    await cleanup(p);
  } finally {
    await b.stop();
  }
});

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
      console.warn(`[reports] login fallido (intento ${attempt}/3): ${(e as Error).message}`);
    }
  }
}

/** Registro temporal de la entidad: `_1` (order 987651) y `_2` (order 987652), ambos con fecha 2031-01-15. */
async function createRecord(p: Page, i: number): Promise<void> {
  const r = await api<{ data: { id: string }[] }>(p, 'POST', `/api/v1/entities/${ENTITY.id}?version=active`, {
    [ENTITY.textField]: recordTitle(i),
    [ENTITY.statusField]: 'qa_e2e',
    [fixture!.keys.order]: 987650 + i,
    [fixture!.keys.startDate]: '2031-01-15',
  });
  const id = r.json?.data?.[0]?.id;
  if (id) tempRecords.add(id);
  expect(r.status, `creación del registro temporal ${recordTitle(i)}`).toBe(201);
}

async function apiReport(p: Page, id: string): Promise<{ status: number; report?: ApiReport }> {
  const r = await api<{ data: ApiReport }>(p, 'GET', `/api/v1/queries/${id}`);
  return { status: r.status, report: r.status === 200 ? r.json.data : undefined };
}

/** Todos los reportes (todas las páginas). */
async function apiReports(p: Page): Promise<{ id: string; name: string }[]> {
  const out: { id: string; name: string }[] = [];
  for (let pageNo = 1; pageNo <= 50; pageNo++) {
    const r = await api<{ data: { id: string; name: string }[] }>(p, 'GET', `/api/v1/queries?page=${pageNo}&limit=100`);
    if (r.status !== 200) throw new Error(`GET /api/v1/queries → ${r.status}`);
    out.push(...r.json.data);
    if (r.json.data.length < 100) break;
  }
  return out;
}

/** Borra un recurso por API (200/204, o 404 si ya no existía) y verifica que después responde 404. */
async function deleteAndVerify(p: Page, path: string, getPath: string, what: string): Promise<void> {
  const del = await api(p, 'DELETE', path);
  if (![200, 204, 404].includes(del.status)) throw new Error(`No se pudo borrar ${what}: HTTP ${del.status}`);
  const after = await api(p, 'GET', getPath);
  if (after.status !== 404) throw new Error(`${what} sigue existiendo tras borrarlo: GET → ${after.status}`);
}

/** Borra los reportes `qa_e2e_report_*` y los registros temporales, verificando 404. Nunca toca nada sin prefijo. */
async function cleanup(p: Page): Promise<void> {
  const errors: string[] = [];
  const attempt = async (fn: () => Promise<void>) => fn().catch((e: Error) => errors.push(e.message));

  const ids = new Set(tempReports);
  for (const r of await apiReports(p)) if (r.name.startsWith(REPORT_PREFIX)) ids.add(r.id);
  for (const id of ids) {
    const { status, report } = await apiReport(p, id);
    if (report && !report.name.startsWith(REPORT_PREFIX)) {
      errors.push(`Se intentó borrar un reporte que no es temporal: ${report.name}`);
      continue;
    }
    if (status !== 404) await attempt(() => deleteAndVerify(p, `/api/v1/queries/${id}`, `/api/v1/queries/${id}`, `el reporte ${report?.name ?? id}`));
    tempReports.delete(id);
  }
  // Registros de ejecuciones abortadas (p. ej. si el navegador murió y el afterAll no pudo abrir sesión).
  const records = await api<{ data: { id: string; data: Record<string, unknown> }[] }>(p, 'GET', `/api/v1/entities/${ENTITY.id}?version=active&page=1&limit=500`);
  if (records.status !== 200) errors.push(`No se pudo listar ${fixture?.entity ?? ENTITY.id}: HTTP ${records.status}`);
  for (const r of records.json?.data ?? []) if (String(r.data?.[ENTITY.textField] ?? '').startsWith(RECORD_PREFIX)) tempRecords.add(r.id);
  for (const id of tempRecords) {
    const path = `/api/v1/entities/${ENTITY.id}/${id}?version=active`;
    const r = await api<{ data: { data: Record<string, unknown> }[] | { data: Record<string, unknown> } }>(p, 'GET', path);
    const rec = Array.isArray(r.json?.data) ? r.json.data[0] : r.json?.data;
    const title = String(rec?.data?.[ENTITY.textField] ?? '');
    if (r.status === 200 && !title.startsWith(RECORD_PREFIX)) {
      errors.push(`Se intentó borrar un registro que no es temporal: ${title || id}`);
      continue;
    }
    if (r.status !== 404) await attempt(() => deleteAndVerify(p, path, path, `el registro ${title || id}`));
    tempRecords.delete(id);
  }
  if (errors.length) throw new Error(`Limpieza de Reports incompleta:\n${errors.join('\n')}`);
}

/** Entidad + campos de salida de una sección (diálogo ya abierto). */
async function configureQuery(dialog: ReportSectionDialog, fields: { field: string; relationship: 'Direct' | 'Group' | 'Count' }[]): Promise<void> {
  await dialog.selectEntity(fixture!.entity);
  for (const f of fields) await dialog.addField({ field: field(f.field), relationship: f.relationship });
}

/** Elige la primera opción no vacía de un select de la "Component configuration". */
async function pickFirstOption(dialog: ReportSectionDialog, selector: string, what: string): Promise<string> {
  const options = await dialog.componentOptions(selector);
  expect(options.length, `${what}: opciones disponibles`).toBeGreaterThan(0);
  await dialog.selectComponentOption(selector, options[0]);
  return options[0];
}

// ────────────────────────────────────────────────────────────────────────────────
// Casos
// ────────────────────────────────────────────────────────────────────────────────

describe.skipIf(!fixture)('Settings › Reports (Report Builder) @core @reports-critical', () => {
  it('muestra el listado con título, "Add report", columnas y menú ⋮ (View / Edit / Duplicate / Delete)', async () => {
    const list = new ReportsListPage(page);
    await list.goto();
    expect(await list.title()).toBe(REPORTS_TEXT.title);
    expect(await list.addButtonText()).toBe(REPORTS_TEXT.addButton);
    expect((await list.columnHeaders()).filter(Boolean)).toEqual(['Name', 'Description']);
    const ids = await list.rowIds();
    expect(ids.length).toBeGreaterThan(0);
    expect(await list.openRowMenu(ids[0])).toEqual(['View', 'Edit', 'Duplicate', 'Delete']);
    await list.closeRowMenu();
  });

  it('crea el reporte con 4 variables (String, Number, Boolean, Date) y secciones de los 6 tipos', async () => {
    const list = new ReportsListPage(page);
    await list.goto();
    await list.clickAdd();
    const builder = new ReportBuilderPage(page);
    await builder.waitForLoaded();
    expect(await page.evaluate<string>('location.pathname')).toBe('/settings/reports/create');
    expect(await builder.isSaveEnabled(), 'Save deshabilitado con el formulario vacío').toBe(false);

    await builder.setName(reportName);
    await builder.setDescription('QA E2E report (Report Builder suite)');

    for (const v of VARIABLES) await builder.addVariable(v);
    expect(await builder.variables()).toEqual([
      { label: 'QA String', placeholder: 'qa_str:string', value: VARIABLES[0].defaultValue },
      { label: 'QA Number', placeholder: 'qa_num:number', value: '987651' },
      { label: 'QA Boolean', placeholder: 'qa_bool:boolean', value: 'No' },
      { label: 'QA Date', placeholder: 'qa_date:date', value: '1/15/2031' },
    ]);

    // Table: filtrada por las 4 variables.
    let dialog = await builder.openSectionConfig(await builder.addSection(SECTIONS.table));
    expect(await dialog.title()).toBe('Section configuration');
    const tableBasics = { name: SECTIONS.table.name, view: 'Table', size: '12' };
    expect(await dialog.basics(tableBasics)).toEqual(tableBasics);
    await configureQuery(dialog, [
      { field: 'Title', relationship: 'Direct' },
      { field: 'Order', relationship: 'Direct' },
    ]);
    await dialog.setRule(0, { field: field('deleted'), operator: '=', valueSource: 'variable', value: 'QA Boolean' });
    await dialog.setRule(1, { field: field('Title'), operator: 'contains', valueSource: 'variable', value: 'QA String' });
    await dialog.setRule(2, { field: field('Order'), operator: '>', valueSource: 'variable', value: 'QA Number' });
    await dialog.setRule(3, { field: field('Start Date'), operator: '>=', valueSource: 'variable', value: 'QA Date' });
    expect(await dialog.rules()).toEqual([
      { field: field('deleted'), operator: '=', valueSource: 'variable', value: 'QA Boolean' },
      { field: field('Title'), operator: 'contains', valueSource: 'variable', value: 'QA String' },
      { field: field('Order'), operator: '>', valueSource: 'variable', value: 'QA Number' },
      { field: field('Start Date'), operator: '>=', valueSource: 'variable', value: 'QA Date' },
    ]);
    expect(await dialog.fields()).toEqual([
      { field: field('Title'), relationship: 'Direct' },
      { field: field('Order'), relationship: 'Direct' },
    ]);
    expect(await dialog.selectedColorTheme(), 'Color Theme por defecto').toBe('teal');
    await dialog.close();

    // Counter.
    dialog = await builder.openSectionConfig(await builder.addSection(SECTIONS.counter));
    await configureQuery(dialog, [{ field: 'Title', relationship: 'Count' }]);
    await pickFirstOption(dialog, '.report-section-offcanvas.show #root_field', 'Counter › Field');
    await dialog.close();

    // Bar / Pie: agrupados por Status.
    for (const s of [SECTIONS.bar, SECTIONS.pie]) {
      dialog = await builder.openSectionConfig(await builder.addSection(s));
      await configureQuery(dialog, [
        { field: 'Status', relationship: 'Group' },
        { field: 'Title', relationship: 'Count' },
      ]);
      // Con un campo "Group" el gráfico pide categoría y valor (no "Field to Aggregate").
      const tree = await dialog.componentTreeFields();
      expect(tree.map((t) => t.label), `${s.name}: controles del gráfico`).toEqual(s.type === 'bar' ? ['X Axis (Category)', 'Y Axis (Value)'] : CHART_PIE_LABELS);
      await dialog.selectComponentTree(tree[0].id, `${fixture!.entity}.Direct.${ENTITY.statusField}`, ENTITY.statusField);
      await dialog.selectComponentTree(tree[1].id, `${fixture!.entity}.Count.${ENTITY.textField}`, ENTITY.textField);
      expect((await dialog.componentTreeFields()).map((t) => t.value)).toEqual([`${fixture!.entity}.Direct.${ENTITY.statusField}`, `${fixture!.entity}.Count.${ENTITY.textField}`]);
      await dialog.close();
    }

    // Editable Card.
    dialog = await builder.openSectionConfig(await builder.addSection(SECTIONS.cards));
    await configureQuery(dialog, [{ field: 'Title', relationship: 'Direct' }]);
    await dialog.setRule(1, { field: field('Title'), operator: 'contains', valueSource: 'variable', value: 'QA String' });
    await pickFirstOption(dialog, '.report-section-offcanvas.show #root_idField', 'Editable Card › Identifier Field');
    await dialog.close();

    // Embedded Page.
    dialog = await builder.openSectionConfig(await builder.addSection(SECTIONS.embedded));
    await dialog.setUrl(EMBED_URL);
    expect(await dialog.url()).toBe(EMBED_URL);
    await dialog.close();

    expect(await builder.sections()).toEqual(Object.values(SECTIONS).map((s) => ({ name: s.name, view: SECTION_TYPE_LABEL[s.type], size: String(s.width) })));

    // La configuración de cada sección sigue ahí al reabrir su panel (si un valor no llegó al estado del formulario,
    // Save queda deshabilitado sin ningún campo marcado como inválido).
    const reopen = async <T>(index: number, read: (d: ReportSectionDialog) => Promise<T>): Promise<T> => {
      const d = await builder.openSectionConfig(index);
      try {
        return await read(d);
      } finally {
        await d.close();
      }
    };
    const OC = '.report-section-offcanvas.show';
    expect(await reopen(1, (d) => d.componentSelectLabel(`${OC} #root_field`)), 'Counter › Field').not.toBe('');
    for (const i of [2, 3]) {
      expect((await reopen(i, (d) => d.componentTreeFields())).map((t) => t.value), `ejes de la sección ${i}`).toEqual([
        `${fixture!.entity}.Direct.${ENTITY.statusField}`,
        `${fixture!.entity}.Count.${ENTITY.textField}`,
      ]);
    }
    expect(await reopen(4, (d) => d.componentSelectLabel(`${OC} #root_idField`)), 'Editable Card › Identifier Field').not.toBe('');
    expect(await reopen(5, (d) => d.url()), 'Embedded Page › URL').toBe(EMBED_URL);

    const req = await builder.save('POST');
    // La respuesta registrada se trunca: el id se toma del listado por nombre (y se registra antes de cualquier expect).
    reportId = (await apiReports(page)).find((r) => r.name === reportName)?.id ?? '';
    if (reportId) tempReports.add(reportId);
    expect(req.status, `POST /api/v1/queries: ${req.resp}`).toBe(201);
    expect(reportId, 'reporte creado visible en GET /api/v1/queries').not.toBe('');
    await waitForToast(page, BUILDER_TEXT.saved);
    await waitUntil(page, `location.pathname === '/settings/reports/${reportId}/edit'`, 15_000);

    const { status, report } = await apiReport(page, reportId);
    expect(status).toBe(200);
    expect(report!.name).toBe(reportName);
    expect(report!.queries.map((q) => [q.name, q.metadata.type, q.metadata.width])).toEqual(Object.values(SECTIONS).map((s) => [s.name, s.type, s.width]));
    const table = report!.queries[0];
    expect(table.jsonData?.entity).toBe(ENTITY.id);
    const savedRules = table.jsonData?.match?.rules ?? [];
    expect(savedRules.filter((r) => typeof r === 'string'), 'combinadores entre reglas').toEqual(['and', 'and', 'and']);
    expect((savedRules.filter((r) => typeof r !== 'string') as ApiRule[]).map((r) => [r.field, r.operator, r.valueSource, r.value])).toEqual([
      [`${ENTITY.id}.deleted`, '=', 'variable', '{{qa_bool}}'],
      [`${ENTITY.id}.${ENTITY.textField}`, 'contains', 'variable', '{{qa_str}}'],
      [`${ENTITY.id}.${fixture!.keys.order}`, '>', 'variable', '{{qa_num}}'],
      [`${ENTITY.id}.${fixture!.keys.startDate}`, '>=', 'variable', '{{qa_date}}'],
    ]);
    expect(report!.variables).toEqual([
      { name: 'qa_str', label: 'QA String', type: 'string', defaultValue: VARIABLES[0].defaultValue },
      { name: 'qa_num', label: 'QA Number', type: 'number', defaultValue: 987651 },
      { name: 'qa_bool', label: 'QA Boolean', type: 'boolean', defaultValue: false },
      { name: 'qa_date', label: 'QA Date', type: 'date', defaultValue: '2031-01-15' },
    ]);
    expect((report!.queries[5].metadata.widget ?? {}).url).toBe(EMBED_URL);
  }, 300_000);

  it('no permite una variable con un nombre ya usado en el reporte (".invalid-feedback", Continue deshabilitado)', async () => {
    expect(reportId, 'requiere el reporte creado').not.toBe('');
    const builder = new ReportBuilderPage(page);
    await builder.gotoEdit(reportId);
    expect((await builder.variables()).map((v) => v.label)).toEqual(VARIABLES.map((v) => v.label));

    const dialog = await builder.openAddVariable();
    expect(await dialog.title()).toBe('Add Variable');
    await dialog.fillName('qa_str');
    await dialog.fillLabel('QA Duplicate');
    expect(await dialog.nameErrorEventually()).toBe(VARIABLE_TEXT.duplicateName);
    expect(await dialog.isContinueEnabled()).toBe(false);
    await dialog.close();
    expect(await builder.variables(), 'no se añadió ninguna variable').toHaveLength(VARIABLES.length);
  });

  it('la vista ejecuta el reporte: 6 secciones, la tabla filtrada por las variables y el iframe, sin errores', async () => {
    expect(reportId, 'requiere el reporte creado').not.toBe('');
    const list = new ReportsListPage(page);
    await list.goto();
    await list.findRow(reportId);
    expect(await list.nameOf(reportId)).toBe(reportName);
    await resetTracking(page);
    await list.openView(reportId);
    const view = new ReportViewPage(page);
    await view.waitForLoaded(Object.keys(SECTIONS).length);
    expect(await page.evaluate<string>('location.pathname')).toBe(`/settings/reports/${reportId}`);

    expect(await view.sections()).toEqual([
      { title: SECTIONS.table.name, kind: 'table' },
      { title: SECTIONS.counter.name, kind: 'counter' },
      { title: SECTIONS.bar.name, kind: 'chart' },
      { title: SECTIONS.pie.name, kind: 'chart' },
      { title: SECTIONS.cards.name, kind: 'editableCard' },
      { title: SECTIONS.embedded.name, kind: 'iframe' },
    ]);
    expect(await view.filters(), 'tarjeta Filters con los valores por defecto').toEqual([
      { label: 'QA String', name: 'qa_str', value: VARIABLES[0].defaultValue },
      { label: 'QA Number', name: 'qa_num', value: '987651' },
      { label: 'QA Boolean', name: 'qa_bool', value: 'No' },
      { label: 'QA Date', name: 'qa_date', value: '01/15/2031' },
    ]);
    // Variables por defecto: deleted = No, Title contiene qa_e2e_rep_<ts>, Order > 987651, Start Date ≥ 1/15/2031.
    await view.waitForTableRows(SECTIONS.table.name, 1);
    expect(await view.tableHeaders(SECTIONS.table.name)).toEqual(['Title', 'Order']);
    // La vista formatea los números con separador de miles.
    expect(await view.tableRows(SECTIONS.table.name)).toEqual([[recordTitle(2), '987,652']]);
    expect(Number(await view.counterValue(SECTIONS.counter.name)), 'Counter: registros de la entidad').toBeGreaterThanOrEqual(2);
    expect(await view.hasChart(SECTIONS.bar.name), 'Bar Chart pintado').toBe(true);
    expect(await view.hasChart(SECTIONS.pie.name), 'Pie Chart pintado').toBe(true);
    expect(await view.iframeSrc(SECTIONS.embedded.name)).toBe(EMBED_URL);

    const failed = (await trackedRequests(page)).filter((r) => r.status >= 400 || r.status === -1);
    expect(failed, 'peticiones fallidas al ejecutar el reporte').toEqual([]);
    expect((await trackedToasts(page)).filter((t) => /error|fail/i.test(t)), 'toasts de error').toEqual([]);
  });

  it('TR1196 – en la vista, cambiar "QA Number" y "Apply Filters" relanza el reporte con la variable y la tabla muestra el nuevo resultado', async () => {
    expect(reportId, 'requiere el reporte creado').not.toBe('');
    const view = new ReportViewPage(page);
    await view.goto(reportId);
    await view.waitForLoaded(Object.keys(SECTIONS).length);
    await view.waitForTableRows(SECTIONS.table.name, 1);
    expect(await view.tableRows(SECTIONS.table.name), 'valor por defecto: Order > 987651').toEqual([[recordTitle(2), '987,652']]);

    await view.setFilter('qa_num', '987650');
    await page.wait(1000);
    expect(await view.tableRows(SECTIONS.table.name), 'sin "Apply Filters" no cambia').toEqual([[recordTitle(2), '987,652']]);
    await resetTracking(page);
    await view.applyFilters();
    const exec = await waitForRequest(page, 'GET', new RegExp(`/api/v1/queries/${reportId}/execute\?.*variables%5Bqa_num%5D=987650`));
    expect(exec.status).toBe(200);
    await view.waitForTableRows(SECTIONS.table.name, 2);
    expect(await view.tableRows(SECTIONS.table.name), 'Order > 987650: ambos registros').toEqual([
      [recordTitle(1), '987,651'],
      [recordTitle(2), '987,652'],
    ]);
    expect((await view.filters()).find((f) => f.name === 'qa_num')?.value).toBe('987650');
    expect((await trackedRequests(page)).filter((r) => r.status >= 400), 'sin peticiones fallidas').toEqual([]);
  });

  it('edita el Color Theme de la tabla, guarda con PUT y persiste tras recargar', async () => {
    expect(reportId, 'requiere el reporte creado').not.toBe('');
    const builder = new ReportBuilderPage(page);
    await builder.gotoEdit(reportId);
    let dialog = await builder.openSectionConfig(0);
    expect(await dialog.selectedColorTheme()).toBe('teal');
    await dialog.selectColorTheme('purple');
    const swatches = await dialog.colorSwatches();
    expect(swatches.filter((s) => s.selected).map((s) => s.color), 'una sola muestra seleccionada').toEqual([COLOR_THEMES.purple]);
    await dialog.close();

    const req = await builder.save('PUT');
    expect(req.url).toBe(`/api/v1/queries/${reportId}`);
    expect(req.status, `PUT: ${req.resp}`).toBe(200);
    await waitForToast(page, BUILDER_TEXT.saved);

    const { report } = await apiReport(page, reportId);
    expect(report!.queries[0].metadata.widget?.colorTheme).toBe('purple');

    // La aserción que automation-datascend dejó comentada: tras recargar, el tema elegido sigue seleccionado.
    await page.reload();
    await builder.waitForLoaded();
    dialog = await builder.openSectionConfig(0);
    expect(await dialog.selectedColorTheme()).toBe('purple');
    await dialog.close();
  });

  it('TR1112 – Icon y Color Theme del Counter: se guardan con PUT y la vista muestra ese icono con los colores del tema', async () => {
    expect(reportId, 'requiere el reporte creado').not.toBe('');
    const COUNTER = 1;
    const builder = new ReportBuilderPage(page);
    await builder.gotoEdit(reportId);
    let dialog = await builder.openSectionConfig(COUNTER);
    expect(await dialog.selectedIcon(), 'sin icono por defecto').toBe('');
    expect(await dialog.openIconMenu(), 'opciones del dropdown Icon').toBeGreaterThan(2);
    await page.keyboard.press('Escape');
    const icon = await dialog.selectIcon(2);
    expect(icon, 'el icono elegido tiene trazos').not.toBe('');
    await dialog.selectColorTheme('orange');
    await dialog.close();

    const req = await builder.save('PUT');
    expect(req.status, `PUT: ${req.resp}`).toBe(200);
    await waitForToast(page, BUILDER_TEXT.saved);
    const widget = (await apiReport(page, reportId)).report!.queries[COUNTER].metadata.widget ?? {};
    expect(widget).toMatchObject({ icon: expect.stringMatching(/^\S+$/), colorTheme: 'orange' });

    await page.reload();
    await builder.waitForLoaded();
    dialog = await builder.openSectionConfig(COUNTER);
    expect(await dialog.selectedIcon(), 'el icono persiste en el builder').toBe(icon);
    expect(await dialog.selectedColorTheme()).toBe('orange');
    await dialog.close();

    const list = new ReportsListPage(page);
    await list.goto();
    await list.findRow(reportId);
    await list.openView(reportId);
    const view = new ReportViewPage(page);
    await view.waitForLoaded(Object.keys(SECTIONS).length);
    const style = await view.widgetStyle(SECTIONS.counter.name);
    expect(style.icon, 'la vista muestra el icono elegido').toBe(icon);
    expect(style.color, 'texto con el color del tema').toBe(COLOR_THEMES.orange);
    expect(style.background, 'fondo del tema (no blanco)').not.toMatch(/rgb\(255, 255, 255\)/);
  });

  it('busca el reporte por nombre y lo borra desde el menú ⋮: modal, DELETE, toast, desaparece del listado y la API responde 404', async () => {
    expect(reportId, 'requiere el reporte creado').not.toBe('');
    const list = new ReportsListPage(page);
    await list.goto();
    await list.searchByName(reportName);
    await list.waitForRow(reportId, 20_000);
    expect(await list.rowIds(), 'el filtro por nombre deja solo el reporte temporal').toEqual([reportId]);
    expect(await list.descriptionOf(reportId)).toBe('QA E2E report (Report Builder suite)');
    await resetTracking(page);
    const modal = await list.deleteFromMenu(reportId);
    expect(await modal.title()).toBe(REPORTS_TEXT.deleteTitle);
    expect(await modal.body()).toBe(REPORTS_TEXT.deleteBody(reportName));
    await modal.confirm();
    const del = await waitForRequest(page, 'DELETE', new RegExp(`/api/v1/queries/${reportId}$`));
    expect(del.status).toBe(200);
    await waitForToast(page, REPORTS_TEXT.deleted);
    await new ConfirmModal(page).waitForClosed();
    await list.waitForRowGone(reportId, 20_000);
    expect((await apiReport(page, reportId)).status).toBe(404);
    tempReports.delete(reportId);
  });
});
