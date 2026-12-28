/**
 * DatAscend (QA Regression) – Entities › Data Management: cobertura ampliada de listados y formularios (Fase 6).
 *
 * Sin tags a propósito: según docs/TEST_SUITES_STRATEGY.md (§1), lo que no lleva tag solo corre en nightly / full.
 * El alta, la edición, el borrado y el aislamiento por dominio están en entities.spec.ts; aquí van la paginación, el
 * tamaño de página, el orden, los filtros combinados, los campos requeridos y los límites de la API de registros.
 *
 * Datos: registros temporales `qa_e2e_ext_<ts>_*` en la entidad de pruebas (`testEntities().record`) y un registro
 * temporal en `testEntities().richText` (Ticket M), que tiene atributos requeridos con lista de opciones. Todos los
 * listados se acotan con un filtro por el prefijo de la ejecución, así que no dependen de otros registros. No se
 * cambia el esquema ni se usan self-relations.
 *
 * Comportamiento verificado en QA Regression (2026-12-22):
 *  - El listado guarda su estado en la URL: `?filter=…&page=2&limit=15&sort_field=order&sort_direction=desc`.
 *  - "Rows per page" ofrece 10, 15, 20, 25, 30, 40 y 50. Al cambiarlo se conserva el número de página mientras exista
 *    con el tamaño nuevo; si deja de existir, se vuelve a la última página válida.
 *  - El primer clic en una cabecera ordena descendente y el segundo, ascendente.
 *  - Al vaciar un campo requerido aparece "<Campo> is required" y el botón de envío se deshabilita.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, credentials, startBrowser, waitUntil, type Browser, type Page } from '../support/datascend';
import { testEntities } from '../support/env';
import { TRACK_SCRIPT, resetTracking, trackedRequests, waitForRequest } from '../support/network';
import { EntityRecordsPage } from '../support/pages/EntityRecordsPage';
import { FILTER_SEL, FilterDrawer } from '../support/pages/FilterDrawer';
import { clickButton, clickElement } from '../support/pages/reportDom';
import { SettingsListPage } from '../support/pages/SettingsListPage';
import { TreeSelect } from '../support/pages/TreeSelect';
import { loggedInPage, loginWithRetry, navigate } from '../support/session';

const PREFIX = 'qa_e2e_ext_';
/** Los temporales de otras ejecuciones solo se borran pasado este tiempo, para no romper una que esté en curso. */
const STALE_MS = 60 * 60_000;
/** Atributo numérico de la entidad de pruebas. */
const NUMBER_FIELD = 'order';
const MAIN = '.main-content';

const { record: RECORD, richText: TICKET } = testEntities();

interface EntityField {
  name: string;
  label: string;
  required: boolean;
  options?: { label: string; value: string }[];
}
interface EntityDef {
  id: string;
  objectLabel: string;
  fields: EntityField[];
}
interface ApiRecord {
  id: string;
  data: Record<string, unknown>;
}
interface RecordsPage {
  data: ApiRecord[];
  pagination: { recordsTotal: number; currentPage: number; numPages: number; limit: number; hasPreviousPage: boolean; hasNextPage: boolean };
}

/** Cliente de API sin navegador, con un token propio y el dominio en el que viven los temporales. */
class RecordsApi {
  private constructor(
    private readonly token: string,
    readonly domain: string,
  ) {}

  /** Sin `domain` se usa el primer dominio activo de la cuenta que no sea un temporal de la suite. */
  static async login(domain?: string): Promise<RecordsApi> {
    const { email, password } = credentials();
    const token = await loginWithRetry(email, password);
    if (domain) return new RecordsApi(token, domain);
    const me = await new RecordsApi(token, '').call<{ data: { domains: { id: string; name: string; active?: boolean }[] } }>('GET', '/api/v1/users/me');
    const own = me.json.data.domains.find((d) => d.active !== false && !d.name.startsWith('qa_e2e_'));
    expect(own, 'la cuenta de QA tiene un dominio activo').toBeDefined();
    return new RecordsApi(token, own!.id);
  }

  async call<T = unknown>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T; text: string }> {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json', ...(this.domain ? { domain: this.domain } : {}) },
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

  list(entityId: string, query: string, titleField: string, like: string) {
    return this.call<RecordsPage>(
      'GET',
      `/api/v1/entities/${entityId}?version=active&${query}&key=${titleField}&operator=lk&value=${encodeURIComponent(like)}&condition=AND&open_parens=0&close_parens=0`,
    );
  }

  read(entityId: string, id: string) {
    return this.call<{ data: ApiRecord[] }>('GET', `/api/v1/entities/${entityId}/${id}?version=active`);
  }

  async create(entityId: string, data: Record<string, unknown>): Promise<string> {
    const r = await this.call<{ data: { id: string }[] }>('POST', `/api/v1/entities/${entityId}?version=active`, data);
    expect(r.status, `crear registro: ${r.text.slice(0, 200)}`).toBe(201);
    return r.json.data[0].id;
  }

  async entities(): Promise<EntityDef[]> {
    const r = await this.call<{ data: EntityDef[] }>('GET', '/api/v1/entities/?version=active');
    expect(r.status, 'GET /entities sin paginar').toBe(200);
    return r.json.data;
  }

  /** Borra los registros indicados y falla si alguno sigue existiendo. */
  async remove(entityId: string, ids: string[]): Promise<void> {
    const left: string[] = [];
    for (const id of ids) {
      await this.call('DELETE', `/api/v1/entities/${entityId}/${id}?version=active`).catch(() => undefined);
      if ((await this.read(entityId, id)).status !== 404) left.push(id);
    }
    expect(left, `temporales sin borrar en ${entityId}`).toEqual([]);
  }

  /** Borra los temporales de este spec que dejó una ejecución anterior interrumpida (prefijo y antigüedad). */
  async sweepStale(entityId: string, titleField: string): Promise<void> {
    const r = await this.list(entityId, 'limit=50&page=1', titleField, PREFIX);
    const stale = (r.json?.data ?? []).filter((rec) => {
      const ts = String(rec.data[titleField] ?? '').match(new RegExp(`^${PREFIX}(\\d{13})_`))?.[1];
      return ts !== undefined && Date.now() - Number(ts) > STALE_MS;
    });
    await this.remove(entityId, stale.map((rec) => rec.id));
  }
}

// ════════════════════════════════════════════════════════════════════════════════
// UI
// ════════════════════════════════════════════════════════════════════════════════

/**
 * La app avisa con `beforeunload` si se abandona un formulario con cambios, y eso aborta la navegación del test. Se
 * neutraliza solo en este spec (el aviso no se prueba aquí). Debe registrarse antes que el de la app.
 */
const NO_UNLOAD_PROMPT = `window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true);`;

describe('Entities ampliado · UI (registros temporales)', () => {
  /** 17 registros: dos páginas con tamaño 10 (10 + 7) y con 15 (15 + 2), y una sola con 20. */
  const TOTAL = 17;
  const run = `${PREFIX}${Date.now()}_ui`;
  let b: Browser;
  let page: Page;
  let http: RecordsApi;
  let recs: EntityRecordsPage;
  let list: SettingsListPage;
  let ticket: EntityDef;
  let labels: { title: string; status: string };
  /** Valores de "Status" de los registros pares e impares (opciones reales del atributo, si las tiene). */
  let statusOf: { even: string; odd: string };
  /** Id del registro según su número (1…TOTAL). */
  const byNumber = new Map<number, string>();
  const tickets: string[] = [];
  /** Query del listado filtrado por el prefijo de la ejecución: estado de partida de cada caso. */
  let filteredQuery = '';

  const idsOf = (numbers: number[]) => numbers.map((n) => byNumber.get(n)!);
  const range = (from: number, to: number) => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => (from <= to ? from + i : from - i));
  const titleOf = (n: number) => `${run}_${String(n).padStart(2, '0')}`;
  const queryParam = (name: string) => page.evaluate<string>(`new URLSearchParams(location.search).get('${name}') ?? ''`);

  /** Ejecuta `action` y espera a que termine el GET del listado que provoca (con `query` en su URL) y se pinte la tabla. */
  async function reloading(action: () => Promise<void>, ...query: string[]): Promise<void> {
    await resetTracking(page);
    await action();
    const lookahead = query.map((q) => `(?=.*[?&]${q}(&|$))`).join('');
    const req = await waitForRequest(page, 'GET', new RegExp(`^${lookahead}\\/api\\/v1\\/entities\\/${RECORD.id}\\?`));
    expect(req.status, `listado: ${req.url}`).toBe(200);
    await list.waitForLoaded();
  }

  const sortBy = (field: string) => clickElement(page, `document.querySelector('${MAIN} [data-sort-id="${field}"]')`, `la cabecera "${field}"`);

  /** Atributo requerido con lista de opciones de Ticket M ("Type"): se vacía deseleccionando su opción. */
  function requiredField() {
    const field = ticket.fields.find((f) => f.required && f.name !== 'id' && (f.options?.length ?? 0) > 0);
    if (!field) throw new Error(`"${ticket.objectLabel}" no tiene un atributo requerido con opciones`);
    const select = new TreeSelect(page, `${MAIN} [id="${field.name}"].p-treeselect`);
    const error = `document.querySelector('${MAIN} [data-testid="form-field-${field.name}"] .invalid-feedback')?.innerText.trim() ?? ''`;
    return {
      select,
      message: `${field.label} is required`,
      error: () => page.evaluate<string>(error),
      waitForValue: () =>
        waitUntil(page, `(() => { const l = document.querySelector('${select.labelSelector}'); return l && !l.classList.contains('p-placeholder'); })()`, 20_000),
      async clear(): Promise<void> {
        const empty = `document.querySelector('${select.labelSelector}')?.classList.contains('p-placeholder')`;
        // Si el formulario se repinta, el panel puede cerrarse entre `open()` y el clic: se reabre y se reintenta.
        for (let attempt = 1; ; attempt++) {
          try {
            const current = await select.label();
            await select.open();
            // PrimeReact deselecciona la opción activa al pulsarla.
            await page.find(`${TreeSelect.option(current)} .p-treenode-content`, { timeout: 5_000 }).click({ timeout: 5_000 });
            await waitUntil(page, empty, 5_000);
            break;
          } catch (e) {
            // El clic pudo registrarse con retraso: no repetirlo, volvería a seleccionar la opción.
            if (await page.evaluate<boolean>(`!!(${empty})`)) break;
            if (attempt >= 3) throw e;
            await select.close();
          }
        }
        if (await select.isOpen()) await select.close();
        await waitUntil(page, `(${error}) !== ''`, 5_000).catch(() => undefined);
      },
    };
  }

  const isSubmitEnabled = (text: 'Add' | 'Update') =>
    page.evaluate<boolean>(`[...document.querySelectorAll('${MAIN} button[type=submit]')].find(b => b.innerText.trim() === '${text}')?.disabled === false`);

  beforeAll(async () => {
    b = await startBrowser();
    page = await loggedInPage(b, { initScript: `${NO_UNLOAD_PROMPT}\n${TRACK_SCRIPT}` });
    const domain = await page.evaluate<string>(
      `(() => { let d = localStorage.getItem('selectedDomain'); try { const j = JSON.parse(d); d = j?.id ?? j?.value ?? j; } catch {} return d ?? ''; })()`,
    );
    expect(domain, 'dominio seleccionado tras el login').not.toBe('');
    http = await RecordsApi.login(domain);

    const entities = await http.entities();
    const entity = entities.find((e) => e.id === RECORD.id)!;
    ticket = entities.find((e) => e.id === TICKET.id)!;
    const field = (name: string) => {
      const found = entity.fields.find((f) => f.name === name);
      if (!found) throw new Error(`"${entity.objectLabel}" no tiene el atributo "${name}"`);
      return found;
    };
    field(NUMBER_FIELD);
    labels = { title: field(RECORD.textField).label, status: field(RECORD.statusField).label };
    const [even = 'even', odd = 'odd'] = (field(RECORD.statusField).options ?? []).map((o) => o.value);
    statusOf = { even, odd };
    recs = new EntityRecordsPage(page, entity.id, entity.objectLabel);
    list = new SettingsListPage(page, { path: recs.path, listApi: `/api/v1/entities/${entity.id}?` });

    await http.sweepStale(RECORD.id, RECORD.textField);
    await http.sweepStale(TICKET.id, TICKET.titleField);
    // Orden de alta distinto del numérico (7 es coprimo con 17), para que el orden por defecto no coincida con el pedido.
    for (let i = 0; i < TOTAL; i++) {
      const n = ((i * 7) % TOTAL) + 1;
      byNumber.set(n, await http.create(RECORD.id, { [RECORD.textField]: titleOf(n), [RECORD.statusField]: n % 2 ? statusOf.odd : statusOf.even, [NUMBER_FIELD]: n }));
    }

    await recs.goto();
    const drawer = new FilterDrawer(page);
    await drawer.addCondition({ field: labels.title, operator: 'Like', value: run, input: { name: RECORD.textField } });
    await reloading(() => drawer.apply(), 'operator=lk');
    filteredQuery = await page.evaluate<string>('location.search');
    expect(filteredQuery, 'el filtro queda en la URL').toContain('filter=');
  });

  afterAll(async () => {
    await b?.stop();
    // Cada entidad por separado: un fallo en una no impide limpiar la otra.
    const results = http ? await Promise.allSettled([http.remove(RECORD.id, [...byNumber.values()]), http.remove(TICKET.id, tickets)]) : [];
    for (const r of results) if (r.status === 'rejected') throw r.reason;
  });

  it('EXT-PAG-01 – Next / Last / Previous / First recorren el listado sin repetir ni perder registros', async () => {
    await list.goto(filteredQuery);
    expect(await list.pageSize()).toBe('10');
    expect(await list.paginationLabelEventually(`1-10 of ${TOTAL}`)).toBe(`1-10 of ${TOTAL}`);
    expect([await list.isPageButtonDisabled('prev'), await list.isPageButtonDisabled('next')], 'página 1: < deshabilitado, > habilitado').toEqual([true, false]);
    const first = await list.rowIds();
    expect(first).toHaveLength(10);

    await reloading(() => list.nextPage(), 'page=2', 'limit=10');
    expect(await list.paginationLabelEventually(`11-${TOTAL} of ${TOTAL}`)).toBe(`11-${TOTAL} of ${TOTAL}`);
    expect(await queryParam('page')).toBe('2');
    expect([await list.isPageButtonDisabled('prev'), await list.isPageButtonDisabled('next')], 'última página: < habilitado, > deshabilitado').toEqual([false, true]);
    const second = await list.rowIds();
    expect([...first, ...second].sort(), 'las dos páginas suman todos los registros, sin duplicados').toEqual([...byNumber.values()].sort());

    await reloading(() => list.prevPage(), 'page=1');
    expect(await list.rowIds(), '"<" vuelve a la misma primera página').toEqual(first);
    await reloading(() => page.find('.custom-pagination__btn[aria-label="Last Page"]').click(), 'page=2');
    expect(await list.rowIds(), '">>" lleva a la última página').toEqual(second);
    await reloading(() => page.find('.custom-pagination__btn[aria-label="First Page"]').click(), 'page=1');
    expect(await list.rowIds(), '"<<" lleva a la primera página').toEqual(first);
  });

  it('EXT-PAG-02 – cambiar "Rows per page" desde la página 2 ajusta filas, rango y botones, y nunca deja una página inexistente', async () => {
    await list.goto(filteredQuery);
    expect(await list.pageSizeOptions()).toEqual(['10', '15', '20', '25', '30', '40', '50']);
    await reloading(() => list.nextPage(), 'page=2');

    // Con 15 la página 2 sigue existiendo (16-17): se conserva.
    const choose = (size: string) => page.find(SettingsListPage.LIST_SEL.pagSelect).selectOption(size);
    await reloading(() => choose('15'), 'limit=15', 'page=2');
    expect(await list.paginationLabelEventually(`16-${TOTAL} of ${TOTAL}`)).toBe(`16-${TOTAL} of ${TOTAL}`);
    expect(await list.rowIds()).toHaveLength(TOTAL - 15);
    expect([await list.isPageButtonDisabled('prev'), await list.isPageButtonDisabled('next')]).toEqual([false, true]);

    // Con 20 solo hay una página: vuelve a la 1 en vez de quedar vacía.
    await reloading(() => choose('20'), 'limit=20', 'page=1');
    expect(await list.paginationLabelEventually(`1-${TOTAL} of ${TOTAL}`)).toBe(`1-${TOTAL} of ${TOTAL}`);
    expect((await list.rowIds()).sort()).toEqual([...byNumber.values()].sort());
    expect([await list.isPageButtonDisabled('prev'), await list.isPageButtonDisabled('next')], 'todo cabe en una página').toEqual([true, true]);
  });

  it('EXT-SORT-01 – ordenar por una columna numérica usa el valor (no el texto) y abarca todas las páginas', async () => {
    await list.goto(filteredQuery);
    await reloading(() => sortBy(NUMBER_FIELD), `sort_field=${NUMBER_FIELD}`, 'sort_direction=desc');
    // Como texto sería 9, 8, 7…, 17, 16…
    expect(await list.rowIds(), 'descendente, página 1').toEqual(idsOf(range(TOTAL, TOTAL - 9)));
    await reloading(() => list.nextPage(), 'page=2', 'sort_direction=desc');
    expect(await list.rowIds(), 'descendente, página 2').toEqual(idsOf(range(TOTAL - 10, 1)));

    await list.goto(filteredQuery);
    await reloading(() => sortBy(NUMBER_FIELD), 'sort_direction=desc');
    await reloading(() => sortBy(NUMBER_FIELD), `sort_field=${NUMBER_FIELD}`, 'sort_direction=asc');
    expect(await list.rowIds(), 'ascendente, página 1').toEqual(idsOf(range(1, 10)));
  });

  // TR1205 pide lo mismo también dentro de una pestaña de relación; aquí solo se cubre el listado principal.
  it('TR1205 – filtro, orden, tamaño y página se conservan al volver de la edición con "Cancel" y al recargar', async () => {
    await list.goto(filteredQuery);
    await reloading(() => sortBy(NUMBER_FIELD), 'sort_direction=desc');
    await reloading(() => list.setPageSize('15'), 'limit=15', 'page=1');
    await reloading(() => list.nextPage(), 'page=2', 'limit=15', 'sort_direction=desc');

    const expectState = async (when: string) => {
      expect(await list.paginationLabelEventually(`16-${TOTAL} of ${TOTAL}`), when).toBe(`16-${TOTAL} of ${TOTAL}`);
      expect(await list.pageSize(), when).toBe('15');
      expect(await list.rowIds(), when).toEqual(idsOf([2, 1]));
      expect([await queryParam('page'), await queryParam('limit'), await queryParam('sort_field'), await queryParam('sort_direction')], when).toEqual(['2', '15', NUMBER_FIELD, 'desc']);
      expect(await new FilterDrawer(page).getActiveFilters(), when).toContain(run);
    };
    await expectState('antes de salir del listado');

    await recs.openEdit(byNumber.get(2)!);
    await reloading(async () => {
      await clickButton(page, MAIN, 'Cancel');
      await waitUntil(page, `location.pathname === ${JSON.stringify(recs.path)}`, 15_000);
    });
    await expectState('tras "Cancel"');

    await list.goto(await page.evaluate<string>('location.search'));
    await expectState('tras recargar la URL');
  });

  // TR1326 (grupos de filtros) está previsto en @core; aquí se cubren las condiciones combinadas sin grupos.
  it('EXT-FILT-01 – dos condiciones con And / Or devuelven la intersección / la unión, y quitar un filtro amplía el listado', async () => {
    const drawer = new FilterDrawer(page);
    const second = `${FILTER_SEL.drawer} .filter-rules-list > :nth-child(2)`;
    const inSecond = (suffix: string) => new TreeSelect(page, `${second} [id$="${suffix}"]`, { dismissTarget: FILTER_SEL.title });

    /** Aplica `first` y una segunda condición "Equals to" unida con `connector`. */
    async function applyTwo(
      first: { operator: string; value: string },
      connector: 'And' | 'Or',
      other: { label: string; name: string; value: string },
    ): Promise<void> {
      await recs.goto();
      await drawer.addCondition({ field: labels.title, ...first, input: { name: RECORD.textField } });
      await clickElement(page, `document.querySelector('${FILTER_SEL.drawer} [id="filter.drawer.addCondition"]')`, '"Add condition"');
      await waitUntil(page, `document.querySelector('${second} [id$=".connector"]')`, 5_000);
      await inSecond('.connector').select(connector);
      await inSecond('.condition.field').select(other.label);
      const operator = inSecond('.condition.operator').labelSelector;
      await waitUntil(page, `/Equals to$/.test(document.querySelector('${operator}')?.innerText.trim() ?? '')`, 5_000);
      // Los atributos con opciones ("Status") se filtran con un <select>; el resto, con un campo de texto.
      const control = `${second} [id="filter.drawer.condition.value"] [name="${other.name}"]`;
      await waitUntil(page, `document.querySelector('${control}')`, 5_000);
      if (await page.evaluate<boolean>(`document.querySelector('${control}').tagName === 'SELECT'`)) await page.find(control).selectOption(other.value);
      else await page.find(control).fill(other.value);
      await reloading(() => drawer.apply(), `condition=${connector.toUpperCase()}`);
    }

    const evens = range(1, TOTAL).filter((n) => n % 2 === 0);
    await applyTwo({ operator: 'Like', value: run }, 'And', { label: labels.status, name: RECORD.statusField, value: statusOf.even });
    expect((await list.rowIds()).sort(), 'And: título de la ejecución y estado de los pares').toEqual(idsOf(evens).sort());
    expect(await list.paginationLabel()).toBe(`1-${evens.length} of ${evens.length}`);

    await reloading(() => drawer.removeActiveFilter(1));
    expect(await list.paginationLabelEventually(`1-10 of ${TOTAL}`), 'sin el filtro de estado vuelven todos').toBe(`1-10 of ${TOTAL}`);

    await applyTwo({ operator: 'Equals to', value: titleOf(3) }, 'Or', { label: labels.title, name: RECORD.textField, value: titleOf(14) });
    expect((await list.rowIds()).sort(), 'Or: cualquiera de los dos títulos').toEqual(idsOf([3, 14]).sort());
  });

  it('TR0839 – un campo requerido vacío muestra "<Campo> is required" y bloquea "Add" y "Update" hasta completarlo', async () => {
    const form = new EntityRecordsPage(page, ticket.id, ticket.objectLabel);
    const field = requiredField();

    /** Vacía el requerido, comprueba el bloqueo y lo restaura. */
    const expectBlocked = async (button: 'Add' | 'Update') => {
      const value = await field.select.label();
      expect([await isSubmitEnabled(button), await field.error()], `"${button}" con el formulario completo`).toEqual([true, '']);
      await field.clear();
      expect([await isSubmitEnabled(button), await field.error()], `"${button}" con el requerido vacío`).toEqual([false, field.message]);
      await field.select.select(value);
      await waitUntil(page, `![...document.querySelectorAll('${MAIN} button[type=submit]')].find(b => b.innerText.trim() === '${button}').disabled`, 5_000);
      expect(await field.error(), 'el error desaparece al completarlo').toBe('');
    };

    // Alta: el formulario no se envía.
    await navigate(page, `${form.path}/create`);
    await form.formLabels();
    await field.waitForValue();
    await form.fillText(TICKET.titleField, `${run}_req_add`);
    await resetTracking(page);
    await expectBlocked('Add');

    // Edición: se cambia antes el título porque "Update" también está deshabilitado sin cambios.
    const title = `${run}_req_edit`;
    const id = await http.create(TICKET.id, { [TICKET.titleField]: title });
    tickets.push(id);
    const before = (await http.read(TICKET.id, id)).json.data[0].data;
    await navigate(page, `${form.path}/${id}`);
    await form.formLabels();
    await field.waitForValue();
    await waitUntil(page, `document.querySelector('${MAIN} [name="${TICKET.titleField}"]')?.value === ${JSON.stringify(title)}`, 20_000);
    await form.fillText(TICKET.titleField, `${title}_changed`);
    await resetTracking(page);
    await expectBlocked('Update');

    const writes = (await trackedRequests(page)).filter((r) => r.method !== 'GET' && r.url.includes('/api/v1/entities/'));
    expect(writes, 'no se envía ninguna escritura').toEqual([]);
    expect((await http.read(TICKET.id, id)).json.data[0].data, 'el registro no cambia').toEqual(before);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// API
// ════════════════════════════════════════════════════════════════════════════════

describe('Entities ampliado · API de paginación', () => {
  const run = `${PREFIX}${Date.now()}_api`;
  /** Ids por número: byNumber[0] es el registro 1. Con 11, el orden numérico difiere del alfabético. */
  const byNumber: string[] = [];
  const TOTAL = 11;
  let http: RecordsApi;

  beforeAll(async () => {
    http = await RecordsApi.login();
    // Control: el listado de entidades sin paginar funciona, así que el `it.fails` de abajo solo mide la paginación.
    await http.entities();
    for (let n = 1; n <= TOTAL; n++) byNumber.push(await http.create(RECORD.id, { [RECORD.textField]: `${run}_${n}`, [NUMBER_FIELD]: n }));
  });

  afterAll(async () => {
    await http?.remove(RECORD.id, byNumber);
  });

  it('EXT-API-01 – registros: las páginas ordenadas y filtradas cubren el total; fuera de rango o con limit=0 da vacío y un parámetro inválido, 400', async () => {
    const seen: string[] = [];
    for (let p = 1; p <= 3; p++) {
      const r = await http.list(RECORD.id, `limit=4&page=${p}&sort_field=${NUMBER_FIELD}&sort_direction=desc`, RECORD.textField, run);
      expect(r.status).toBe(200);
      expect(r.json.pagination).toMatchObject({ recordsTotal: TOTAL, currentPage: p, numPages: 3, limit: 4, hasPreviousPage: p > 1, hasNextPage: p < 3 });
      seen.push(...r.json.data.map((rec) => rec.id));
    }
    expect(seen, 'orden numérico descendente continuo entre páginas').toEqual([...byNumber].reverse());

    const beyond = await http.list(RECORD.id, 'limit=4&page=99', RECORD.textField, run);
    expect([beyond.status, beyond.json.data, beyond.json.pagination.recordsTotal, beyond.json.pagination.hasNextPage]).toEqual([200, [], TOTAL, false]);

    // `limit=0` es válido (el backend exige un entero >= 0): devuelve el total sin registros.
    const countOnly = await http.list(RECORD.id, 'limit=0&page=1', RECORD.textField, run);
    expect(countOnly.status, `limit=0&page=1 → ${countOnly.text.slice(0, 200)}`).toBe(200);
    expect(countOnly.json.data).toEqual([]);
    expect(countOnly.json.pagination).toMatchObject({ recordsTotal: TOTAL, limit: 0 });

    for (const query of [
      'limit=-1&page=1',
      'limit=abc&page=1',
      'limit=4&page=0',
      'limit=4&page=1&sort_field=qa_e2e_nonexistent&sort_direction=asc',
      `limit=4&page=1&sort_field=${NUMBER_FIELD}&sort_direction=sideways`,
    ]) {
      const r = await http.list(RECORD.id, query, RECORD.textField, run);
      expect(r.status, `${query} → ${r.text.slice(0, 200)}`).toBe(400);
      expect(r.text, `${query}: sin SQL en el error`).not.toMatch(/\bselect\b.*\bfrom\b|"public"|"dasec"/i);
    }
  });

  // BUG-12, punto 3 (tests/APIs/BACKEND_BUGS_REPORT.md): el listado de entidades responde 500
  // `status_messages.internal_server_error` siempre que lleva `limit` y `page`, con cualquier valor; sin ellos responde
  // 200. Confirmado en qaregression y dev el 2026-12-22. No afecta al listado de registros (EXT-API-01). Cuando el
  // backend lo corrija este test fallará: cambiar `it.fails` por `it`.
  it.fails('EXT-API-02 – GET /entities/?version=active&limit=1&page=1 devuelve 200 con una entidad (BUG-12: hoy 500)', async () => {
    const r = await http.call<{ data: EntityDef[] }>('GET', '/api/v1/entities/?version=active&limit=1&page=1');
    expect(r.status).toBe(200);
    expect(r.json.data).toHaveLength(1);
  });
});
