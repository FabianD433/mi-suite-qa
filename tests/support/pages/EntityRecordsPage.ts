/**
 * Page Object genérico de los registros de una entidad en la app (`/dashboard/entity/<entityId>`): listado, alta
 * (`…/create`) y vista (`…/view/<recordId>`). Es el equivalente de `pages/testCases/TestCasesPage.ts` de
 * `automation-datascend`, pero sin atarlo a la entidad compartida "Test Case": recibe el id y la etiqueta de la
 * entidad.
 *
 * Verificado en QA Regression con Vibium (2026-12-16) sobre una entidad temporal creada en Studio:
 *  - Listado: botón "Add <Label>" (es un `a.btn[href$="/create"]`, no un `<button>`; tarda unos segundos en
 *    aparecer tras la carga), tabla react-data-table con una columna por atributo y filas `[role=row]#row-<recordId>`.
 *  - Alta: un control por atributo con `name=<atributo>` (`input` para texto y números, `select` Yes / No para
 *    booleanos, calendario PrimeReact para fechas) y un TreeSelect por relación (`#<localName>`) que busca en el
 *    servidor al escribir en su filtro. "Add" envía `POST /api/v1/entities/records/tree`
 *    `{ entity, record: { …, <localName>: [{ record: { id }, operation: "add" }] }, children: [] }` → 201, toast
 *    "The record has been successfully created." y redirige a la vista del registro.
 */
import { evalJson, waitUntil, type Page } from '../datascend';
import { navigate } from '../session';
import { clickElement, selectByLabel } from './reportDom';
import { TreeSelect } from './TreeSelect';

const MAIN = '.main-content';

export const RECORDS_TEXT = {
  created: 'The record has been successfully created.',
} as const;

export interface RecordRow {
  id: string;
  cells: string[];
}

export class EntityRecordsPage {
  constructor(
    private readonly page: Page,
    readonly entityId: string,
    readonly entityLabel: string,
  ) {}

  get path(): string {
    return `/dashboard/entity/${this.entityId}`;
  }

  /** Expresión JS del botón "Add <Label>". */
  private get addButton(): string {
    return `[...document.querySelectorAll('${MAIN} a.btn, ${MAIN} button')].find(b => b.innerText.trim() === ${JSON.stringify(`Add ${this.entityLabel}`)})`;
  }

  async goto(): Promise<void> {
    await navigate(this.page, this.path);
    await this.waitForLoaded();
  }

  /** Listado cargado: cabeceras de la tabla o "No data found", y el botón Add. */
  async waitForLoaded(timeout = 30_000): Promise<void> {
    await waitUntil(
      this.page,
      `location.pathname === ${JSON.stringify(this.path)} && (document.querySelector('${MAIN} [role=columnheader]') || /No data found/.test(document.querySelector('${MAIN}')?.innerText ?? '')) && !!(${this.addButton})`,
      timeout,
    );
    await this.page.wait(500);
  }

  async hasAddButton(): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!(${this.addButton})`);
  }

  /** Cabeceras visibles de la tabla (sin los indicadores de orden). */
  async columns(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${MAIN} [role=columnheader]')].map(h => h.innerText.replace(/[▲▼]/g, '').trim())`);
  }

  async rows(): Promise<RecordRow[]> {
    return evalJson<RecordRow[]>(
      this.page,
      `[...document.querySelectorAll('${MAIN} [role=row][id^="row-"]')].map(r => ({ id: r.id.replace(/^row-/, ''), cells: [...r.querySelectorAll('[role=cell]')].map(c => c.innerText.trim()) }))`,
    );
  }

  /** Celdas de la fila del registro, por nombre de columna. */
  async rowByColumn(recordId: string): Promise<Record<string, string> | undefined> {
    const [cols, rows] = [await this.columns(), await this.rows()];
    const row = rows.find((r) => r.id === recordId);
    return row && Object.fromEntries(cols.map((c, i) => [c, row.cells[i] ?? '']));
  }

  // ── Alta ───────────────────────────────────────────────────────────────────────

  async clickAdd(): Promise<void> {
    await clickElement(this.page, this.addButton, `"Add ${this.entityLabel}"`);
    await waitUntil(this.page, `location.pathname === ${JSON.stringify(`${this.path}/create`)} && document.querySelector('${MAIN} button[type=submit]')`, 20_000);
    await this.page.wait(500);
  }

  /** Etiquetas del formulario de alta (con "*" en los obligatorios). */
  async formLabels(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${MAIN} form label[for^="field-"]')].map(l => l.innerText.trim())`);
  }

  async fillText(attr: string, value: string): Promise<void> {
    const sel = `${MAIN} [name="${attr}"]`;
    await this.page.find(sel).fill(value);
    await waitUntil(this.page, `document.querySelector('${sel}')?.value === ${JSON.stringify(value)}`, 3_000);
  }

  /** Select de un booleano (opciones "Yes" / "No"). */
  async selectOption(attr: string, label: string): Promise<void> {
    await selectByLabel(this.page, `${MAIN} select[name="${attr}"]`, label);
  }

  /** Elige el registro relacionado en el TreeSelect de la relación (`#<localName>`), buscándolo por su texto. */
  async pickRelated(localName: string, label: string): Promise<void> {
    await new TreeSelect(this.page, `${MAIN} #${localName}.p-treeselect`).select(label, { filterText: label });
  }

  async relatedLabel(localName: string): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${MAIN} #${localName} .p-treeselect-label')?.innerText.trim() ?? ''`);
  }

  /** "Add": envía el alta y espera a la vista del registro nuevo. Devuelve su id. */
  async submit(): Promise<string> {
    const btn = `[...document.querySelectorAll('${MAIN} button[type=submit]')].find(b => b.innerText.trim() === 'Add')`;
    await clickElement(this.page, btn, 'el botón "Add" del formulario');
    const view = new RegExp(`^${this.path}/view/([0-9a-f-]{36})$`);
    await waitUntil(this.page, `${view}.test(location.pathname)`, 20_000);
    return (await this.page.evaluate<string>('location.pathname')).match(view)![1];
  }

  /** Texto de la vista del registro (título, "Basic Information" con sus valores…). */
  async viewText(): Promise<string> {
    await waitUntil(this.page, `/Basic Information/.test(document.querySelector('${MAIN}')?.innerText ?? '')`, 15_000);
    return this.page.evaluate<string>(`document.querySelector('${MAIN}').innerText`);
  }
}
