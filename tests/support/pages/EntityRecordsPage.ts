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
 *
 * Edición y borrado (verificado sobre Sprint M, 2026-12-18):
 *  - Menú ⋮ de la fila (`[data-testid="button-menu"]`): View, Edit (`a[href=…/<recordId>]`), Revisions History y
 *    Delete (botón rojo).
 *  - Edición (`/dashboard/entity/<entityId>/<recordId>`): mismo formulario que el alta, botón "Update" (deshabilitado
 *    hasta que hay un cambio). Envía `PATCH /api/v1/entities/<entityId>?version=active&filter[id]=<recordId>` con todos
 *    los atributos del formulario → 200, toast "The record has been successfully updated." y vuelve al listado.
 *  - Borrado: modal "Confirm Deletion" / "Are you sure you want to delete this record?" con "Delete" y "Cancel". Al
 *    confirmar, "Delete" se deshabilita, se envía un único `DELETE /api/v1/entities/<entityId>?filter[id]=<recordId>`
 *    → 200, el modal se cierra, toast "Record deleted successfully." y la fila desaparece.
 */
import { evalJson, waitUntil, type Page } from '../datascend';
import { navigate } from '../session';
import { ConfirmModal, MODAL_SEL } from './ConfirmModal';
import { clickElement, selectByLabel } from './reportDom';
import { TreeSelect } from './TreeSelect';

const MAIN = '.main-content';

export const RECORDS_TEXT = {
  created: 'The record has been successfully created.',
  updated: 'The record has been successfully updated.',
  deleted: 'Record deleted successfully.',
  deleteTitle: 'Confirm Deletion',
  deleteBody: 'Are you sure you want to delete this record?',
} as const;

export type RowAction = 'View' | 'Edit' | 'Revisions History' | 'Delete';

const ROW_MENU = '[data-testid="button-menu.menu"]';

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

  async hasRow(recordId: string): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('${MAIN} [id="row-${recordId}"]')`);
  }

  // ── Menú ⋮ de la fila ──────────────────────────────────────────────────────────

  /** Abre el menú ⋮ de la fila y devuelve sus opciones. */
  async openRowMenu(recordId: string): Promise<string[]> {
    const trigger = `${MAIN} [id="row-${recordId}"] [data-testid="button-menu"]`;
    await waitUntil(this.page, `document.querySelector('${trigger}')`, 15_000);
    await clickElement(this.page, `document.querySelector('${trigger}')`, `el menú ⋮ del registro ${recordId}`);
    await waitUntil(this.page, `document.querySelector('${ROW_MENU} [role=menuitem]')`, 5_000);
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${ROW_MENU} [role=menuitem]')].map(m => m.innerText.trim())`);
  }

  /** Pulsa una opción del menú ⋮ de la fila (lo abre antes). */
  async clickRowAction(recordId: string, action: RowAction): Promise<void> {
    const items = await this.openRowMenu(recordId);
    if (!items.includes(action)) throw new Error(`El menú del registro no tiene "${action}". Opciones: ${items.join(', ')}`);
    await clickElement(
      this.page,
      `(() => { const m = [...document.querySelectorAll('${ROW_MENU} [role=menuitem]')].find(m => m.innerText.trim() === ${JSON.stringify(action)}); return m.querySelector('a, button') ?? m; })()`,
      `la opción "${action}" del menú`,
    );
  }

  // ── Edición ────────────────────────────────────────────────────────────────────

  /** "Edit" desde el menú ⋮: espera al formulario de edición con los valores cargados. */
  async openEdit(recordId: string): Promise<void> {
    await this.clickRowAction(recordId, 'Edit');
    await waitUntil(
      this.page,
      `location.pathname === ${JSON.stringify(`${this.path}/${recordId}`)} && ${this.submitButton('Update')}`,
      20_000,
    );
    await this.page.wait(1000);
  }

  /** Valor actual de un control del formulario (`name=<atributo>`). */
  async fieldValue(attr: string): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${MAIN} [name="${attr}"]')?.value ?? ''`);
  }

  async isUpdateEnabled(): Promise<boolean> {
    return this.page.evaluate<boolean>(`!(${this.submitButton('Update')})?.disabled`);
  }

  /** "Update": envía la edición y espera a volver al listado. */
  async update(): Promise<void> {
    await clickElement(this.page, this.submitButton('Update'), 'el botón "Update" del formulario');
    await waitUntil(this.page, `location.pathname === ${JSON.stringify(this.path)}`, 20_000);
  }

  private submitButton(text: string): string {
    return `[...document.querySelectorAll('${MAIN} button[type=submit]')].find(b => b.innerText.trim() === ${JSON.stringify(text)})`;
  }

  // ── Borrado ────────────────────────────────────────────────────────────────────

  /** "Delete" desde el menú ⋮: espera al modal de confirmación y devuelve su contenido. */
  async openDeleteModal(recordId: string): Promise<{ title: string; body: string; buttons: string[] }> {
    await this.clickRowAction(recordId, 'Delete');
    const modal = new ConfirmModal(this.page);
    await modal.waitForVisible({ ready: MODAL_SEL.danger });
    return evalJson(
      this.page,
      `({ title: document.querySelector('${MODAL_SEL.title}').innerText.trim(), body: document.querySelector('${MODAL_SEL.body}').innerText.trim(),
          buttons: [...document.querySelectorAll('${MODAL_SEL.footer} button')].map(b => b.innerText.trim()) })`,
    );
  }

  /**
   * Confirma el borrado y devuelve los estados `disabled` por los que pasó el botón "Delete" del modal (lo registra un
   * MutationObserver puesto antes del clic). Espera a que el modal se cierre.
   */
  async confirmDelete(): Promise<boolean[]> {
    await this.page.evaluate(`(() => { const d = document.querySelector('${MODAL_SEL.danger}'); window.__qaDeleteStates = [d.disabled];
      new MutationObserver(() => window.__qaDeleteStates.push(d.disabled)).observe(d, { attributes: true, attributeFilter: ['disabled', 'class'] }); })()`);
    await new ConfirmModal(this.page).press('danger');
    await new ConfirmModal(this.page).waitForClosed(20_000);
    return evalJson<boolean[]>(this.page, 'window.__qaDeleteStates ?? []');
  }

  // ── Alta ───────────────────────────────────────────────────────────────────────

  async clickAdd(): Promise<void> {
    await clickElement(this.page, this.addButton, `"Add ${this.entityLabel}"`);
    // El botón aparece antes que los campos (se pintan cuando llega la definición de la entidad).
    await waitUntil(
      this.page,
      `location.pathname === ${JSON.stringify(`${this.path}/create`)} && document.querySelector('${MAIN} button[type=submit]') && document.querySelector('${MAIN} form label[for^="field-"]')`,
      20_000,
    );
    await this.page.wait(500);
  }

  /** Etiquetas del formulario de alta (con "*" en los obligatorios). */
  async formLabels(): Promise<string[]> {
    // Tras abrir el alta el formulario puede volver a pintarse (llega la definición de la entidad): esperar a que haya
    // etiquetas antes de leerlas.
    await waitUntil(this.page, `document.querySelectorAll('${MAIN} form label[for^="field-"]').length > 0`, 15_000);
    await this.page.wait(300);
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

  /**
   * Texto de la vista del registro (título, "Basic Information" con sus valores…). El título (atributo "listAs") se
   * pinta en la cabecera algo después que "Basic Information": con `expected` se espera también a ese texto.
   */
  async viewText(expected?: string): Promise<string> {
    await waitUntil(this.page, `/Basic Information/.test(document.querySelector('${MAIN}')?.innerText ?? '')`, 15_000);
    if (expected) await waitUntil(this.page, `(document.querySelector('${MAIN}')?.innerText ?? '').includes(${JSON.stringify(expected)})`, 15_000);
    return this.page.evaluate<string>(`document.querySelector('${MAIN}').innerText`);
  }
}
