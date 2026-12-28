/**
 * DatAscend (QA Regression) – Settings › Reports: cobertura ampliada (Fase 9). Duplicado, orden y paginación, descarga CSV
 * con filtro y orden, grupos AND/OR y fechas exactas, join entre dos entidades distintas, nombres de columna con
 * agrupación, fechas dinámicas y Home Report de un rol. El alta por UI, las variables, el tema y el borrado están en reports.spec.ts; los
 * operadores sueltos, los permisos y las self-relations, en tests/APIs/reports-critical.spec.ts.
 *
 * Solo lleva `@reports`: corre en nightly y no en el push a `main`. No usa self-relations ni cambia el esquema.
 *
 * Datos temporales, con prefijo `qa_e2e_rpx_<ts>`: 15 registros en Sprint M (3 solo para RPX-07) y 2 en "Sprint metrics report" (relación M:1
 * `sprint` → Sprint M), reportes, un rol y un usuario. `afterAll` los borra, junto con los CSV descargados, y comprueba
 * que no quede nada. Orden: usuario, rol, reportes (no se puede borrar uno que sea Home Report de un rol) y registros.
 *
 * Comportamiento verificado en QA Regression (2026-12-28):
 *  - Un campo de salida "group" agrupa, pero su valor no viene en las filas: para verlo se añade también como "direct".
 *  - El nombre por defecto de una columna agregada es "Sum.Order"; el Column Header del widget lo sustituye.
 *  - El CSV pide todas las filas con el filtro y el orden de la vista (`/queries/{id}/export?…&sorting=…`).
 *
 *  - Las fechas dinámicas de una variable se resuelven en el navegador, con su zona horaria (ver el TODO de RPX-07).
 */
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evalJson, startBrowser, waitUntil, type Browser, type Page } from '../support/datascend';
import { activeTargetEnv, testEntities } from '../support/env';
import { TRACK_SCRIPT, resetTracking, trackedRequests, waitForRequest, waitForToast } from '../support/network';
import { ReportBuilderPage } from '../support/pages/ReportBuilderPage';
import { ReportSectionDialog } from '../support/pages/ReportSectionDialog';
import { ReportViewPage } from '../support/pages/ReportViewPage';
import { ReportsListPage } from '../support/pages/ReportsListPage';
import { clickButton, clickElement, markElement, selectByValue } from '../support/pages/reportDom';
import { TreeSelect } from '../support/pages/TreeSelect';
import { api, loggedInPage, navigate } from '../support/session';
import { deleteOrInactivateUser } from '../support/userFixtures';

/** Las entidades solo están verificadas en QA Regression. */
const ENABLED = activeTargetEnv() === 'qaregression';
const PREFIX = 'qa_e2e_rpx_';
const stamp = Date.now();
const RUN = `${PREFIX}${stamp}`;
/** Los restos de otra ejecución solo se borran pasado este tiempo, para no romper una que esté en curso. */
const STALE_MS = 60 * 60_000;
const DESCRIPTION = 'QA E2E reports extended';

const SPRINT = testEntities().record.id;
const METRICS = '13fc6998-2275-4502-b5ea-f0b1e9daa066';
const S = { title: `${SPRINT}.title`, order: `${SPRINT}.order`, progress: `${SPRINT}.progress`, status: `${SPRINT}.status`, start: `${SPRINT}.start_date` };
const M = { name: `${METRICS}.project_progress`, sprint: 'sprint' };

/** Registros de Sprint M, en un orden de alta distinto del numérico y del alfabético. */
const SPRINTS = [
  { order: 10, progress: 1.5, status: 'Backlog', start_date: '2031-03-31' },
  { order: 9, progress: 10.25, status: 'In progress', start_date: '2031-03-31' },
  { order: 100, progress: 9.75, status: 'Backlog', start_date: '2031-03-31' },
  { order: 1, progress: 2.05, status: 'In progress', start_date: '2031-03-31' },
  { order: 2, progress: 2.5, status: 'Backlog', start_date: '2031-03-31' },
  { order: 11, progress: 20.1, status: 'In progress', start_date: '2031-03-31' },
  { order: 3, progress: 0.5, status: 'Backlog', start_date: '2031-04-01' },
  { order: 20, progress: 100.5, status: 'In progress', start_date: '2031-04-01' },
  { order: 30, progress: 11.11, status: 'Backlog', start_date: '2031-04-01' },
  { order: 12, progress: 3.3, status: 'In progress', start_date: '2031-04-01' },
  { order: 21, progress: 30.2, status: 'Backlog', start_date: '2031-04-01' },
  { order: 99, progress: 4.4, status: 'In progress', start_date: '2031-04-01' },
];
const titleOf = (order: number) => `${RUN}_${order}`;
const ascending = (list: number[]) => [...list].sort((a, b) => a - b);
const ORDERS = ascending(SPRINTS.map((s) => s.order));

/** Zona horaria guardada en el perfil de la cuenta de QA. */
const PROFILE_TIME_ZONE = 'America/Costa_Rica';

/** Evita que el aviso de cambios sin guardar aborte la navegación del caso siguiente si uno falla a medias. */
const NO_UNLOAD_PROMPT = `window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true);`;
const INIT_SCRIPT = `${NO_UNLOAD_PROMPT}\n${TRACK_SCRIPT}`;

type Row = Record<string, unknown>;
interface Rule {
  id: string;
  field: string;
  operator: string;
  value: unknown;
  valueSource: 'value' | 'variable';
}
interface Group {
  id: string;
  combinator: 'and' | 'or';
  rules: (Rule | Group)[];
}
interface Section {
  id: string;
  name: string;
  metadata: Row & { widget: { columns: { columnLabel?: string; sourceField: string }[] } };
  jsonData: { entity: string; joins: Row[]; match: Group; output: { field: string; returnAs: string }[] };
}
interface Report {
  id: string;
  name: string;
  metadata: Row;
  queries: Section[];
  variables: Row[];
}

let b: Browser;
let page: Page;
let domain = '';
const downloads: string[] = [];
/**
 * Lo que ve RPX-02 tras el segundo clic y comprueba RPX-02b. Un `it.fails` pasa con cualquier error, así que solo contiene
 * la aserción del defecto; si falta el dato (RPX-02 falló antes o no se ejecutó), termina sin error y Vitest lo marca en rojo.
 */
let afterSecondClick: number[] | undefined;

// ── Constructor de reportes por API ─────────────────────────────────────────────

let seq = 0;
const rule = (field: string, operator: string, value: unknown, valueSource: Rule['valueSource'] = 'value'): Rule => ({ id: `r${++seq}`, field, operator, value, valueSource });
const group = (combinator: Group['combinator'], ...rules: Group['rules']): Group => ({ id: `g${++seq}`, combinator, rules });
const out = (field: string, returnAs = 'direct') => ({ field, returnAs });
const mine = () => rule(S.title, 'contains', RUN);
const mineMetrics = () => rule(M.name, 'contains', RUN);

function table(name: string, match: Group, output: ReturnType<typeof out>[], opts: { entity?: string; joins?: Row[] } = {}): Section {
  const entity = opts.entity ?? SPRINT;
  return {
    id: String(++seq),
    name,
    metadata: { type: 'table', width: 12, widget: { columns: [], idField: `${entity}.direct.id` } as Section['metadata']['widget'] },
    jsonData: { entity, joins: opts.joins ?? [], match, output, defaultSortDirection: 'ASC' } as Section['jsonData'],
  };
}
const metricsJoin = (type: 'LEFT' | 'INNER') => ({ type, entity: SPRINT, field: 'id', entity2: METRICS, field2: M.sprint });

async function createReport(suffix: string, queries: Section[], variables: Row[] = []): Promise<Report> {
  const r = await api<{ message: string; data: Report | Report[] }>(page, 'POST', '/api/v1/queries', {
    name: `${RUN} ${suffix}`,
    metadata: { live: false, description: DESCRIPTION, hideHeader: false },
    queries,
    variables,
  });
  expect(r.status, `crear el reporte ${suffix}: ${JSON.stringify(r.json).slice(0, 300)}`).toBe(201);
  return Array.isArray(r.json.data) ? r.json.data[0] : r.json.data;
}

async function readReport(id: string): Promise<Report> {
  const r = await api<{ data: Report }>(page, 'GET', `/api/v1/queries/${id}`);
  expect(r.status, `leer el reporte ${id}`).toBe(200);
  return r.json.data;
}

async function execute(id: string, extra = ''): Promise<Row[]> {
  const r = await api<{ data: { rows: Row[] }[] }>(page, 'GET', `/api/v1/queries/${id}/execute?limit=100&page=1&sorting=&sort_direction=&subQuery=0${extra}`);
  expect(r.status, `ejecutar ${id}: ${JSON.stringify(r.json).slice(0, 300)}`).toBe(200);
  return r.json.data[0].rows;
}
const orders = (rows: Row[]) => rows.map((r) => Number(r[`${SPRINT}.direct.order`]));

// ── Datos y limpieza ────────────────────────────────────────────────────────────

/** De esta ejecución, o de otra que ya caducó. */
function isTemp(value: unknown): boolean {
  const ts = Number(String(value).match(/^qa_e2e_rpx_(\d{13})/)?.[1] ?? NaN);
  return ts === stamp || Date.now() - ts > STALE_MS;
}

async function list<T extends Row>(path: string): Promise<T[]> {
  const r = await api<{ data: T[] }>(page, 'GET', path);
  expect(r.status, `GET ${path}`).toBe(200);
  return r.json.data;
}
const recordsPath = (entity: string, key: string) =>
  `/api/v1/entities/${entity}?version=active&limit=500&page=1&key=${key}&operator=lk&value=${PREFIX}&condition=AND&open_parens=0&close_parens=0`;

async function leftovers() {
  type Rec = { id: string; data: Row };
  return {
    users: (await list<{ id: string; email: string }>('/api/v1/users/?page=1&limit=500')).filter((u) => isTemp(u.email)),
    roles: (await list<{ id: string; item: string }>('/api/v1/roles/?page=1&limit=500')).filter((r) => isTemp(r.item)),
    reports: (await list<{ id: string; name: string }>('/api/v1/queries?page=1&limit=500')).filter((q) => isTemp(q.name)),
    metrics: (await list<Rec>(recordsPath(METRICS, 'project_progress'))).filter((r) => isTemp(r.data.project_progress)),
    sprints: (await list<Rec>(recordsPath(SPRINT, 'title'))).filter((r) => isTemp(r.data.title)),
  };
}

async function cleanup(): Promise<void> {
  const temp = await leftovers();
  const token = await page.evaluate<string>(`localStorage.getItem('token')`);
  const kept: string[] = [];
  for (const u of temp.users) {
    const r = await deleteOrInactivateUser(u.id, { token });
    // BUG-13: si el borrado físico se cuelga, el usuario queda inactivo.
    if (r.outcome === 'inactivated' || r.outcome === 'already-inactive') {
      kept.push(u.id);
      console.warn(`[reports-extended] ${u.email} quedó inactivo, no borrado (BUG-13): ${r.detail}`);
    }
  }
  for (const r of temp.roles) await api(page, 'DELETE', `/api/v1/roles/${r.id}`);
  for (const q of temp.reports) await api(page, 'DELETE', `/api/v1/queries/${q.id}`);
  for (const r of temp.metrics) await api(page, 'DELETE', `/api/v1/entities/${METRICS}/${r.id}?version=active`);
  for (const r of temp.sprints) await api(page, 'DELETE', `/api/v1/entities/${SPRINT}/${r.id}?version=active`);

  const after = await leftovers();
  after.users = after.users.filter((u) => !kept.includes(u.id));
  expect(after, 'datos temporales sin borrar').toEqual({ users: [], roles: [], reports: [], metrics: [], sprints: [] });
}

// ── Vista ───────────────────────────────────────────────────────────────────────

const card = (title: string) => `[...document.querySelectorAll('.da-report-table-card')].find(c => c.querySelector('.card-header h4')?.innerText.trim() === ${JSON.stringify(title)})`;
const EXECUTED = `(window.__reqs ?? []).some(r => /\\/execute\\?/.test(r.url))`;
const IDLE = `!(window.__reqs ?? []).some(r => r.status === 0)`;

/** Ejecuta `action` y espera a que terminen las consultas que lance. Devuelve sus URL (vacío si no lanza ninguna). */
async function runAndSettle(action: () => Promise<void>): Promise<string[]> {
  await resetTracking(page);
  await action();
  await waitUntil(page, EXECUTED, 4_000).catch(() => undefined);
  await waitUntil(page, IDLE, 20_000);
  await page.wait(500); // render de la tabla
  return (await trackedRequests(page)).filter((r) => r.url.includes('/execute?')).map((r) => r.url);
}

const clickHeader = (title: string, column: string) =>
  runAndSettle(() =>
    clickElement(page, `[...((${card(title)})?.querySelectorAll('[role=columnheader]') ?? [])].find(h => h.innerText.replace(/[▲▼]/g, '').trim() === ${JSON.stringify(column)})`, `la cabecera ${column}`),
  );
const goToNextPage = (title: string) => runAndSettle(() => clickElement(page, `(${card(title)})?.querySelector('[aria-label="Next Page"]')`, '"Next Page"'));

/** Valores numéricos de una columna de la página visible. */
async function numbers(view: ReportViewPage, title: string, column: string): Promise<number[]> {
  const i = (await view.tableHeaders(title)).indexOf(column);
  expect(i, `columna ${column}`).toBeGreaterThanOrEqual(0);
  return (await view.tableRows(title)).map((r) => Number(r[i]));
}

/** Pulsa "Download as CSV" de la tabla y devuelve el nombre y las líneas del archivo. */
async function downloadCsv(title: string): Promise<{ name: string; lines: string[] }> {
  const download = await page.capture.download(() => clickElement(page, `(${card(title)})?.querySelector('[data-testid="export-csv-button"]')`, '"Download as CSV"'), { timeout: 20_000 });
  const name = download.suggestedFilename();
  // Vibium no avisa del final de una descarga `blob:`: se espera al archivo en su carpeta temporal.
  for (let i = 0; i < 40; i++) {
    const path = readdirSync(tmpdir())
      .filter((d) => d.startsWith('vibium-downloads-'))
      .map((d) => joinPath(tmpdir(), d, name))
      .find((f) => existsSync(f));
    if (path) {
      if (!downloads.includes(path)) downloads.push(path);
      const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').trim();
      if (text) return { name, lines: text.split(/\r?\n/) };
    }
    await page.wait(250);
  }
  throw new Error(`No se encontró el archivo descargado "${name}"`);
}

// ── Editor ──────────────────────────────────────────────────────────────────────

const DIALOG = ReportSectionDialog.SEL.root;

/** Fila de join del panel: tipo, entidad 1, campo 1, entidad 2 y campo 2. */
const joinRow = () =>
  evalJson<string[]>(
    page,
    `(() => { const row = document.querySelector('${DIALOG} .report-join-card');
      return [row?.querySelector('select[name="Join type"]')?.value ?? '', ...[...(row?.querySelectorAll('.p-treeselect-label') ?? [])].map(l => l.innerText.trim())]; })()`,
  );

/** "Dynamic Value" del modal de variable (segundo TreeSelect; el primero es Type). */
async function selectDynamicValue(option: string): Promise<void> {
  const modal = '.report-variables-modal';
  await waitUntil(page, `document.querySelectorAll('${modal} .p-treeselect').length === 2`, 5_000);
  await page.evaluate(`document.querySelectorAll('${modal} .p-treeselect')[1].setAttribute('data-qa-dynamic', '1')`);
  await new TreeSelect(page, `${modal} [data-qa-dynamic]`, { dismissTarget: `${modal} .modal-title` }).select(option);
}

/** "Add Column": cabecera y origen de datos (react-select: se recorre con el teclado hasta la opción). */
async function addColumn(index: number, header: string, source: string): Promise<void> {
  const root = `${DIALOG} [id="root_columns_${index}_sourceField"]`;
  await clickButton(page, DIALOG, 'Add Column');
  await waitUntil(page, `document.querySelector('${root}')`, 5_000);
  await page.find(`${DIALOG} [id="root_columns_${index}_columnLabel"]`).fill(header);
  const selected = `document.querySelector('${root} .react-select__single-value')?.innerText.trim() === ${JSON.stringify(source)}`;
  if (!(await page.evaluate<boolean>(selected))) {
    await page.evaluate(`(() => { const i = document.querySelector('${root} input.react-select__input'); i.scrollIntoView({ block: 'center' }); i.focus(); })()`);
    const focused = `document.querySelector('[class*=react-select__option--is-focused]')?.innerText.trim() ?? ''`;
    for (let i = 0; i < 12 && (await page.evaluate<string>(focused)) !== source; i++) {
      await page.keyboard.press('ArrowDown');
      await page.wait(200);
    }
    await page.keyboard.press('Enter');
  }
  await waitUntil(page, selected, 5_000);
}

// ────────────────────────────────────────────────────────────────────────────────

describe.skipIf(!ENABLED)('Settings › Reports ampliado @reports', () => {
  beforeAll(async () => {
    b = await startBrowser();
    page = await loggedInPage(b, { initScript: INIT_SCRIPT });
    await cleanup();
    let related = '';
    for (const s of SPRINTS) {
      const r = await api<{ data: { id: string }[] }>(page, 'POST', `/api/v1/entities/${SPRINT}?version=active`, { title: titleOf(s.order), ...s });
      expect(r.status, `alta del sprint ${s.order}`).toBe(201);
      if (s.order === 9) related = r.json.data[0].id;
    }
    // `_m1` apunta al sprint 9; `_m2` no tiene sprint.
    for (const [suffix, link] of [['m1', [{ record: { id: related }, operation: 'add' }]], ['m2', undefined]] as const) {
      const r = await api<{ data: { record: { domain: string } } }>(page, 'POST', '/api/v1/entities/records/tree', {
        entity: METRICS,
        record: { project_progress: `${RUN}_${suffix}`, ...(link ? { [M.sprint]: link } : {}) },
        children: [],
      });
      expect(r.status, `alta de ${suffix}`).toBe(201);
      domain = r.json.data.record.domain;
    }
  }, 240_000);

  afterAll(async () => {
    if (!b) return;
    try {
      if (page) await cleanup();
    } finally {
      for (const f of downloads) rmSync(f, { force: true });
      await b.stop();
    }
    expect(downloads.filter((f) => existsSync(f)), 'CSV sin borrar').toEqual([]);
  }, 240_000);

  it('RPX-01 (TR1162) – duplicar un reporte copia secciones, reglas y variables, y editar la copia no cambia el original', async () => {
    const created = await createReport(
      'Original',
      [
        table('Filtrada', group('and', mine(), rule(S.status, '=', '{{qa_status}}', 'variable')), [out(S.title), out(S.order)]),
        table('Con join', group('and', mineMetrics()), [out(M.name), out(S.title)], { entity: METRICS, joins: [metricsJoin('LEFT')] }),
      ],
      [{ name: 'qa_status', label: 'QA Status', type: 'string', defaultValue: 'Backlog' }],
    );
    const original = await readReport(created.id);

    const listPage = new ReportsListPage(page);
    await listPage.goto();
    await listPage.searchByName(original.name);
    await listPage.openRowMenu(original.id);
    await listPage.chooseMenu('Duplicate');
    const NAME = '.modal.show input[name="name"]';
    await waitUntil(page, `document.querySelector('${NAME}')?.value`, 10_000);
    expect(await page.evaluate<string>(`document.querySelector('${NAME}').value`), 'nombre propuesto').toBe(`${original.name} - Copy`);
    await page.wait(400); // animación del modal
    await resetTracking(page);
    await clickButton(page, '.modal.show', 'Duplicate');
    const post = await waitForRequest(page, 'POST', new RegExp(`/api/v1/queries/${original.id}/duplicate$`));
    expect(post.status, post.resp).toBe(201);
    await waitForToast(page, 'Report duplicated successfully');

    const builder = new ReportBuilderPage(page);
    await waitUntil(page, `/\\/settings\\/reports\\/[0-9a-f-]{36}\\/edit$/.test(location.pathname)`, 15_000);
    const copyId = (await builder.idFromUrl())!;
    expect(copyId, 'la copia tiene su propio id').not.toBe(original.id);
    const copy = await readReport(copyId);
    const content = ({ metadata, queries, variables }: Report) => ({ metadata, variables, queries: queries.map(({ id: _id, ...q }) => q) });
    expect(copy.name).toBe(`${original.name} - Copy`);
    expect(content(copy), 'misma configuración').toEqual(content(original));
    expect(await execute(copyId, '&variables%5Bqa_status%5D=Backlog'), 'mismos datos').toEqual(await execute(original.id, '&variables%5Bqa_status%5D=Backlog'));

    await builder.gotoEdit(copyId);
    await page.find(await markElement(page, `document.querySelector('.report-section input[name="name"]')`, 'el nombre de la sección')).fill('Editada');
    await page.wait(700); // el formulario recoge el cambio tras un re-render
    expect((await builder.save('PUT')).status).toBe(200);
    expect((await readReport(copyId)).queries.map((q) => q.name)).toEqual(['Editada', 'Con join']);
    expect(await readReport(original.id), 'el original no cambia').toEqual(original);
  });

  it('RPX-02 (TR1023) – la tabla ordena por número, no como texto, y la paginación no repite ni pierde filas', async () => {
    const report = await createReport('Orden', [table('Todos', group('and', mine()), [out(S.title), out(S.order), out(S.progress)])]);
    const view = new ReportViewPage(page);
    await view.goto(report.id);

    expect(await clickHeader('Todos', 'Order')).toEqual([expect.stringContaining('sort_direction=asc')]);
    const first = await numbers(view, 'Todos', 'Order');
    expect(first, 'página 1, ascendente').toEqual(ORDERS.slice(0, 10));
    await goToNextPage('Todos');
    const second = await numbers(view, 'Todos', 'Order');
    expect(second, 'página 2').toEqual(ORDERS.slice(10));

    await runAndSettle(() => selectByValue(page, '.da-report-table-card select[aria-label="Rows per page"]', '20'));
    await view.waitForTableRows('Todos', SPRINTS.length);
    const shown = (await view.tableRows('Todos')).map(([title, order, progress]) => [title, Number(order), Number(progress)]);
    const stored = (await execute(report.id)).map((r) => [r[`${SPRINT}.direct.title`], Number(r[`${SPRINT}.direct.order`]), Number(r[`${SPRINT}.direct.progress`])]);
    expect(shown, 'lo que se ve coincide con la API').toEqual(stored.sort((x, y) => Number(x[1]) - Number(y[1])));

    await clickHeader('Todos', 'Progress');
    expect(await numbers(view, 'Todos', 'Progress'), 'decimales, ascendente').toEqual(ascending(SPRINTS.map((s) => s.progress)));
    await clickHeader('Todos', 'Progress');
    afterSecondClick = await numbers(view, 'Todos', 'Progress');
    expect(ascending(afterSecondClick), 'siguen todas las filas').toEqual(ascending(SPRINTS.map((s) => s.progress)));
  });

  // BUG en qaregression (2026-12-28): en la tabla de un reporte, el primer clic en una cabecera ordena en ascendente, el
  // segundo no hace nada (no lanza ninguna consulta) y recién el tercero ordena en descendente. TR1023 pide que baste el
  // segundo. Causa probable: el id de la columna (`data-column-id`) lleva un UUID que se regenera tras el primer orden.
  // Cuando se corrija, este test fallará: cambiar `it.fails` por `it`.
  it.fails('RPX-02b (TR1023) – el segundo clic en la cabecera ordena en descendente (BUG: hoy hace falta un tercero)', () => {
    if (afterSecondClick === undefined) return;
    expect(afterSecondClick).toEqual(ascending(SPRINTS.map((s) => s.progress)).reverse());
  });

  it('RPX-03 (TR1574, TR1575) – el CSV trae todas las filas filtradas, en el orden de la vista, y solo de su tabla', async () => {
    const report = await createReport(
      'CSV',
      [
        table('Detalle', group('and', mine(), rule(S.order, '>', '{{qa_min}}', 'variable')), [out(S.title), out(S.order)]),
        table('Otra', group('and', mineMetrics()), [out(M.name)], { entity: METRICS }),
      ],
      [{ name: 'qa_min', label: 'QA Min', type: 'number', defaultValue: 0 }],
    );
    const view = new ReportViewPage(page);
    await view.goto(report.id);
    await view.setFilter('qa_min', '1');
    await runAndSettle(() => view.applyFilters());
    // RPX-02b comprueba cuántos clics hacen falta; aquí solo importa llegar al orden descendente.
    for (let i = 0; i < 4 && !(await clickHeader('Detalle', 'Order')).some((u) => u.includes('sort_direction=desc')); i++);

    const expected = ORDERS.filter((n) => n > 1).reverse();
    const visible = await numbers(view, 'Detalle', 'Order');
    expect(visible, 'la vista muestra solo la primera página').toEqual(expected.slice(0, 10));
    const csv = await downloadCsv('Detalle');
    expect(csv.name).toMatch(new RegExp(`^${RUN}_CSV_Detalle_\\d{4}-\\d{2}-\\d{2}\\.csv$`));
    expect(csv.lines[0]).toBe('Title,Order');
    expect(csv.lines.slice(1), 'todas las filas filtradas, en el orden de la vista').toEqual(expected.map((n) => `${titleOf(n)},${n}`));
  });

  it('RPX-04 (TR1021, TR1107) – los grupos AND/OR anidados y la fecha exacta devuelven justo las filas esperadas', async () => {
    const output = [out(S.title), out(S.order), out(S.start)];
    const nested = await createReport('Grupos', [
      table('G', group('and', mine(), group('or', rule(S.order, '<=', 2), group('and', rule(S.status, '=', 'Backlog'), rule(S.order, '>=', 30)))), output),
    ]);
    expect(ascending(orders(await execute(nested.id))), 'order <= 2 OR (Backlog AND order >= 30)').toEqual([1, 2, 30, 100]);
    const swapped = await createReport('Grupos invertidos', [
      table('G', group('and', mine(), group('or', rule(S.order, '<=', 2), rule(S.status, '=', 'Backlog')), rule(S.order, '<', 20)), output),
    ]);
    expect(ascending(orders(await execute(swapped.id))), '(order <= 2 OR Backlog) AND order < 20').toEqual([1, 2, 3, 10]);

    const view = new ReportViewPage(page);
    for (const [date, label] of [['2031-03-31', '3/31/2031'], ['2031-04-01', '4/1/2031']]) {
      const expected = ascending(SPRINTS.filter((s) => s.start_date === date).map((s) => s.order));
      const report = await createReport(`Fecha ${date}`, [table('F', group('and', mine(), rule(S.start, '=', date)), output)]);
      const rows = await execute(report.id);
      expect(ascending(orders(rows)), `fecha = ${date}`).toEqual(expected);
      expect(new Set(rows.map((r) => r[`${SPRINT}.direct.startDate`])), 'la API devuelve el día guardado').toEqual(new Set([date]));
      await view.goto(report.id);
      await view.waitForTableRows('F', expected.length);
      expect(new Set((await view.tableRows('F')).map((r) => r[2])), 'la vista no desplaza el día').toEqual(new Set([label]));
    }
  });

  it('RPX-05 (TR1225, TR1131) – join entre dos entidades: LEFT conserva las filas sin relación, INNER las quita, y el editor lo mantiene', async () => {
    const report = await createReport('Join', [
      table('J', group('and', mineMetrics()), [out(M.name), out(S.title), out(S.order)], { entity: METRICS, joins: [metricsJoin('LEFT')] }),
    ]);
    const LEFT = [[`${RUN}_m1`, titleOf(9), '9'], [`${RUN}_m2`, '', '']];
    const view = new ReportViewPage(page);
    const sorted = async () => (await view.tableRows('J')).sort((x, y) => x[0].localeCompare(y[0]));
    await view.goto(report.id);
    expect(await view.tableHeaders('J'), 'columnas de las dos entidades').toEqual(['Project progress', 'Title', 'Order']);
    expect(await sorted(), 'LEFT').toEqual(LEFT);

    const saved = (await readReport(report.id)).queries[0].jsonData;
    const builder = new ReportBuilderPage(page);
    await builder.gotoEdit(report.id);
    const dialog = await builder.openSectionConfig(0);
    await waitUntil(page, `document.querySelectorAll('${DIALOG} .report-join-card .p-treeselect-label').length === 4`, 10_000);
    expect(await joinRow(), 'el editor muestra el join guardado').toEqual(['LEFT', 'Sprint M', 'id', 'Sprint metrics report', 'sprint']);
    expect(await dialog.fields()).toEqual([
      { field: 'Sprint metrics report.Project progress', relationship: 'Direct' },
      { field: 'Sprint M.Title', relationship: 'Direct' },
      { field: 'Sprint M.Order', relationship: 'Direct' },
    ]);
    await selectByValue(page, `${DIALOG} .report-join-card select[name="Join type"]`, 'INNER');
    await dialog.close();
    expect((await builder.save('PUT')).status).toBe(200);
    expect((await readReport(report.id)).queries[0].jsonData, 'solo cambia el tipo de join').toEqual({ ...saved, joins: [{ ...saved.joins[0], type: 'INNER' }] });

    await view.goto(report.id);
    expect(await sorted(), 'INNER').toEqual(LEFT.slice(0, 1));
  });

  // Observación (qaregression, 2026-12-28), por comentar con desarrollo: si un campo sale solo como "Group", el editor deja
  // elegirlo como columna, pero sus celdas salen vacías. Por eso aquí Status se añade también como "Direct".
  it('RPX-06 (TR1229, TR1230) – las columnas agregadas se llaman "Sum.Order" salvo que el widget defina su cabecera', async () => {
    const report = await createReport('Agrupado', [table('G', group('and', mine()), [out(S.status), out(S.status, 'group'), out(S.order, 'sum'), out(S.order, 'max')])]);
    const of = (status: string) => SPRINTS.filter((s) => s.status === status).map((s) => s.order);
    const statuses = ['Backlog', 'In progress'];
    const sum = (l: number[]) => l.reduce((x, y) => x + y, 0);
    // La celda de Status antepone un icono al valor.
    const rows = async (view: ReportViewPage) =>
      (await view.tableRows('G')).map(([status, ...n]) => [statuses.find((s) => status.endsWith(s)) ?? status, ...n.map(Number)]).sort((x, y) => String(x[0]).localeCompare(String(y[0])));

    const view = new ReportViewPage(page);
    await view.goto(report.id);
    expect(await view.tableHeaders('G'), 'nombres por defecto').toEqual(['Status', 'Sum.Order', 'Max.Order']);
    expect(await rows(view), 'totales por grupo').toEqual(statuses.map((s) => [s, sum(of(s)), Math.max(...of(s))]));

    const builder = new ReportBuilderPage(page);
    await builder.gotoEdit(report.id);
    const dialog = await builder.openSectionConfig(0);
    await addColumn(0, 'Estado QA', 'Sprint M.Direct.status');
    await addColumn(1, 'Total QA', 'Sprint M.SUM.order');
    await dialog.close();
    expect((await builder.save('PUT')).status).toBe(200);
    expect((await readReport(report.id)).queries[0].metadata.widget.columns.map((c) => [c.columnLabel, c.sourceField])).toEqual([
      ['Estado QA', `${SPRINT}.direct.status`],
      ['Total QA', `${SPRINT}.sum.order`],
    ]);
    await view.goto(report.id);
    expect(await view.tableHeaders('G'), 'mandan las cabeceras del widget').toEqual(['Estado QA', 'Total QA']);
    expect(await rows(view), 'mismos totales').toEqual(statuses.map((s) => [s, sum(of(s))]));
  });

  // TODO: la app calcula "Today" con la zona horaria del navegador, no con la del servidor (UTC) como pide TR1320, ni con la
  // del perfil: con el navegador en UTC+14 dio el día siguiente. Pendiente de confirmar con desarrollo cuál es la correcta.
  // Mientras tanto se prueba con el navegador en la zona del perfil, sin dar por buena ninguna. Va después de los casos que
  // cuentan los 12 registros, porque añade 3 más.
  it('RPX-07 (TR1319–1321) – "Today" y el primer y último día del mes se resuelven en la vista y filtran el reporte', async () => {
    await page.clock.setTimezone(PROFILE_TIME_ZONE);
    try {
      const [year, month, day] = new Intl.DateTimeFormat('en-CA', { timeZone: PROFILE_TIME_ZONE }).format(new Date()).split('-');
      const lastDay = String(new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate());
      // Menores de 1000: la vista pone separador de miles.
      const cases = [
        { option: 'Today', day, order: 901 },
        { option: 'First day of month', day: '01', order: 902 },
        { option: 'Last day of month', day: lastDay, order: 903 },
      ];
      for (const c of cases) {
        const r = await api(page, 'POST', `/api/v1/entities/${SPRINT}?version=active`, { title: titleOf(c.order), order: c.order, start_date: `${year}-${month}-${c.day}` });
        expect(r.status, `alta del registro de ${c.option}`).toBe(201);
      }
      const report = await createReport('Fechas', [table('D', group('and', mine(), rule(S.start, '=', '{{qa_day}}', 'variable')), [out(S.title), out(S.order)])], [
        { name: 'qa_day', label: 'QA Day', type: 'date', defaultValue: '2031-04-01' },
      ]);
      const builder = new ReportBuilderPage(page);
      const view = new ReportViewPage(page);
      for (const c of cases) {
        await builder.gotoEdit(report.id);
        expect(await page.evaluate<string>(`Intl.DateTimeFormat().resolvedOptions().timeZone`), 'zona del navegador').toBe(PROFILE_TIME_ZONE);
        const dialog = await builder.openEditVariable('QA Day');
        await selectDynamicValue(c.option);
        await dialog.submit();
        expect((await builder.save('PUT')).status).toBe(200);
        await builder.gotoEdit(report.id);
        expect((await builder.variables()).map((v) => v.value), 'el valor dinámico persiste').toEqual([c.option]);

        // Dos valores pueden caer en el mismo día (p. ej. el 1 del mes).
        const expected = cases.filter((x) => x.day === c.day).map((x) => x.order);
        await view.goto(report.id);
        await view.waitForTableRows('D', expected.length);
        expect(await view.filters(), `filtro con ${c.option}`).toEqual([{ label: 'QA Day', name: 'qa_day', value: `${month}/${c.day}/${year}` }]);
        const sent = (await trackedRequests(page)).filter((x) => x.url.includes('/execute?')).map((x) => new URL(x.url, 'http://x').searchParams.get('variables[qa_day]'));
        expect(new Set(sent), `fecha enviada con ${c.option}`).toEqual(new Set([`${year}-${month}-${c.day}`]));
        expect(ascending(await numbers(view, 'D', 'Order')), `filas con ${c.option}`).toEqual(expected);
      }
    } finally {
      await page.clock.setTimezone('');
    }
  });

  it('RPX-08 (TR0929, TR0954) – el Home Report asignado a un rol se ve con datos en el dashboard de su usuario, también al recargar', async () => {
    const report = await createReport('Home', [table('Inicio', group('and', mine(), rule(S.order, '<=', 3)), [out(S.title), out(S.order)])]);
    const role = await api<{ data: { id: string }[] }>(page, 'POST', '/api/v1/roles/', { item: `${RUN} Home`, description: DESCRIPTION, dashboardCustomQuery: '' });
    expect(role.status, 'crear el rol').toBe(201);
    const roleId = role.json.data[0].id;

    await navigate(page, `/settings/roles/${roleId}`);
    await waitUntil(page, `document.querySelector('#dashboardCustomQuery') && document.querySelector('input[name="item"]')?.value`, 20_000);
    await new TreeSelect(page, '[id="dashboardCustomQuery"]').select(`${report.name} - ${DESCRIPTION}`, { filter: false });
    await resetTracking(page);
    await clickButton(page, '.main-content', 'Update');
    await waitForToast(page, 'The role has been successfully updated.');
    const saved = await api<{ data: { dashboardCustomQuery: string } }>(page, 'GET', `/api/v1/roles/${roleId}`);
    expect(saved.json.data.dashboardCustomQuery, 'Home Report guardado').toBe(report.id);

    const [actions, objects] = [await list<{ id: string; item: string }>('/api/v1/roles/actions'), await list<{ id: string; item: string }>('/api/v1/roles/objects')];
    const idOf = (items: { id: string; item: string }[], item: string) => items.find((x) => x.item === item)?.id;
    const grants = [['custom_queries', 'Get'], ['sprint_m', 'Get'], ['entity', 'Get'], ['user', 'Get Own'], ['user', 'Update Own'], ['notification', 'Get Own']];
    const permissions = grants.map(([object, action]) => ({ actionId: idOf(actions, action), objectId: idOf(objects, object), active: true, allowed: true }));
    expect((await api(page, 'POST', `/api/v1/data-studio/${roleId}/permission`, { permissions })).status, 'permisos del rol').toBe(200);

    const email = `${RUN}_home@yopmail.com`;
    const password = `Qa!${Math.random().toString(36).slice(2, 10)}A9`;
    const user = await api<{ data: { id: string } | { id: string }[] }>(page, 'POST', '/api/v1/users/', { firstName: 'QA', lastName: 'Reports home', email, password, active: true });
    expect(user.status, 'crear el usuario').toBe(201);
    const userId = [user.json.data].flat()[0].id;
    expect((await api(page, 'POST', `/api/v1/domains/${domain}/users/${userId}`, {})).status, 'asignar el dominio').toBe(200);
    expect((await api(page, 'PUT', `/api/v1/roles/${roleId}/users/${userId}`, {})).status, 'asignar el rol').toBe(200);

    const home = await loggedInPage(b, { initScript: INIT_SCRIPT, email, password });
    const view = new ReportViewPage(home);
    for (const moment of ['al entrar', 'al recargar']) {
      if (moment === 'al recargar') await navigate(home, '/dashboard');
      await waitUntil(home, `location.pathname === '/dashboard/${report.id}'`, 20_000);
      await view.waitForLoaded();
      await view.waitForTableRows('Inicio', 3);
      expect(await home.evaluate<string>(`document.querySelector('.main-content').innerText`), `título ${moment}`).toContain(report.name);
      expect((await view.tableRows('Inicio')).map((r) => r[0]).sort(), `datos ${moment}`).toEqual([1, 2, 3].map(titleOf).sort());
      expect((await trackedRequests(home)).filter((r) => r.url.includes('/queries') && r.status !== 200), `peticiones fallidas ${moment}`).toEqual([]);
    }
  });
});
