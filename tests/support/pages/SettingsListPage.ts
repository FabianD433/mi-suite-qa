/**
 * Base de los listados de Settings (`/settings/users`, `/settings/roles`, `/settings/domains`…): todos usan la
 * misma tabla `react-data-table-component` (`.rdt_TableRow` con `id="row-<uuid>"`), el mismo menú contextual ⋮
 * por fila (`[data-testid="button-menu"]`, menú PrimeReact `[data-testid="button-menu.menu"]`) y el mismo pie de
 * paginación (`.custom-pagination`: "Rows per page", rango "1-10 of 12" y botones First/Previous/Next/Last).
 *
 * Extraído de UsersListPage (que ahora la extiende sin cambiar su API pública). Los Page Objects concretos
 * aportan la ruta, la URL de la petición de listado y lo propio de su pantalla (columnas, formulario, acciones).
 *
 * Esperas de red: si la página registra sus peticiones en `window.__reqs` (`{ method, url, status }`, status 0
 * mientras está pendiente; ver tests/support/network.ts), la carga exige además que no quede ninguna petición
 * GET de listado pendiente (`listApi`). Sin ese registro se omite ese criterio.
 */
import { evalJson, pollEvaluate, waitForOverlaysClosed, waitUntil, waitUntilClickable, type Page } from '../datascend';
import { navigate } from '../session';

const SUBHEADER = '[data-testid="layout.main.subheader"]';
const MENU = '[data-testid="button-menu.menu"]';
const PAG_LABEL = '.custom-pagination__section:last-child .custom-pagination__label';

export const LIST_SEL = {
  subheader: SUBHEADER,
  subheaderTitle: `${SUBHEADER} h1`,
  /** Botón principal del subheader ("Add User", "Add Role", "Add Domain"…). */
  addButton: '[data-testid="layout.main.subheader.actions"] button.btn-primary',
  content: '[data-testid="layout.main.content"]',
  row: '.rdt_TableRow',
  headerCol: '.rdt_TableCol',
  /** Botón ⋮ de una fila y menú que despliega. */
  rowMenuBtn: '[data-testid="button-menu"]',
  menu: MENU,
  menuItem: `${MENU} [role=menuitem]`,
  pagSelect: '.custom-pagination__select',
  pagLabel: PAG_LABEL,
  prev: '.custom-pagination__btn[aria-label="Previous Page"]',
  next: '.custom-pagination__btn[aria-label="Next Page"]',
  rowOf: (id: string) => `[id="row-${id}"]`,
  /** Celda de la columna `column` (p. ej. '1', 'first_name') de la fila. */
  cellOf: (id: string, column: string) => `[id="cell-${column}-${id}"]`,
} as const;

export interface SettingsListOptions {
  /** Ruta del listado, p. ej. '/settings/domains'. */
  path: string;
  /** Fragmento de la URL del GET de listado (p. ej. '/api/v1/domains/?'), para esperar a que termine. */
  listApi: string;
  /** Exigir el pie de paginación para dar el listado por cargado. Por defecto `true`. */
  requirePagination?: boolean;
  /** Pausa tras la carga para que la tabla termine de re-renderizar (ms). Por defecto 500. */
  settleMs?: number;
}

/**
 * Texto del indicador de paginación ("1-10 of 12"). Al cambiar de página el indicador puede no existir
 * un instante: se devuelve '' en vez de fallar con `Cannot read properties of null`.
 */
const PAG_LABEL_TEXT = `document.querySelector('${PAG_LABEL}')?.innerText?.trim() ?? ''`;

export class SettingsListPage {
  static readonly LIST_SEL = LIST_SEL;

  constructor(
    protected readonly page: Page,
    protected readonly list: SettingsListOptions,
  ) {}

  /** Ninguna petición GET del listado pendiente (si la página las registra). */
  protected get noPendingList(): string {
    return `!(window.__reqs ?? []).some(r => r.method === 'GET' && r.url.includes(${JSON.stringify(this.list.listApi)}) && r.status === 0)`;
  }

  /** Carga el listado por URL (con `query` opcional, p. ej. '?page=2') y espera a la tabla. */
  async goto(query = ''): Promise<void> {
    await navigate(this.page, `${this.list.path}${query}`);
    await this.waitForLoaded();
  }

  /** Espera a que la tabla termine de cargar (filas y, si aplica, paginación; sin listado pendiente). */
  async waitForLoaded(): Promise<void> {
    const pagination = this.list.requirePagination ?? true;
    await waitUntil(
      this.page,
      `${pagination ? `document.querySelector('${PAG_LABEL}') && ` : ''}document.querySelector('${LIST_SEL.row}')`,
      20_000,
    );
    await waitUntil(this.page, this.noPendingList);
    await this.page.wait(this.list.settleMs ?? 500);
  }

  /** Primera línea del subheader (título de la pantalla). */
  async title(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${LIST_SEL.subheader}')?.innerText.split('\\n')[0].trim() ?? ''`);
  }

  /** Texto del botón principal del subheader ("Add …"). */
  async addButtonText(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${LIST_SEL.addButton}')?.innerText.trim() ?? ''`);
  }

  /** Pulsa el botón principal del subheader ("Add …"). No espera al formulario. */
  async clickAdd(): Promise<void> {
    await waitUntilClickable(this.page, LIST_SEL.addButton);
    await this.page.find(LIST_SEL.addButton).click();
  }

  // ── Tabla ──────────────────────────────────────────────────────────────────────

  /** Títulos de las columnas (sin los indicadores de orden ▲▼). */
  async columnHeaders(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${LIST_SEL.headerCol}')].map(c => c.innerText.replace(/[▲▼]/g, '').trim())`);
  }

  /** Ids (uuid) de las filas visibles, en orden. */
  async rowIds(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${LIST_SEL.row}')].map(r => r.id.replace(/^row-/, ''))`);
  }

  /** Texto de la celda `column` de la fila ('' si no existe). */
  async cellText(id: string, column: string): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${LIST_SEL.cellOf(id, column)}')?.innerText.trim() ?? ''`);
  }

  async hasRow(id: string): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('${LIST_SEL.rowOf(id)}')`);
  }

  async waitForRow(id: string, timeout?: number): Promise<void> {
    await waitUntil(this.page, `document.querySelector('${LIST_SEL.rowOf(id)}')`, timeout);
  }

  async waitForRowGone(id: string, timeout?: number): Promise<void> {
    await waitUntil(this.page, `!document.querySelector('${LIST_SEL.rowOf(id)}')`, timeout);
  }

  /**
   * Pulsa el enlace de la celda `column` de la fila (normalmente el nombre, que abre la edición por navegación
   * SPA, como el usuario). No espera al formulario.
   */
  async clickRowLink(id: string, column = '1'): Promise<void> {
    const link = `${LIST_SEL.cellOf(id, column)} a`;
    await waitUntil(this.page, `document.querySelector('${link}')`, 20_000);
    await waitUntilClickable(this.page, link);
    await this.page.find(link).click();
  }

  // ── Menú ⋮ ─────────────────────────────────────────────────────────────────────

  /** Abre el menú ⋮ de la fila y devuelve el texto de sus opciones. */
  async openRowMenu(id: string): Promise<string[]> {
    const btn = `${LIST_SEL.rowOf(id)} ${LIST_SEL.rowMenuBtn}`;
    // Un drawer/modal que aún se está cerrando tapa la columna de acciones (receivesEvents → obscured).
    await waitForOverlaysClosed(this.page);
    await waitUntilClickable(this.page, btn);
    await this.page.find(btn).click();
    await waitUntil(this.page, `document.querySelector('${LIST_SEL.menuItem}')`);
    return this.menuItems();
  }

  /** Texto de las opciones del menú ⋮ abierto. */
  async menuItems(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${LIST_SEL.menuItem}')].map(e => e.innerText.trim())`);
  }

  async closeRowMenu(): Promise<void> {
    await this.page.keyboard.press('Escape');
    await waitUntil(this.page, `!document.querySelector('${MENU}')`).catch(async () => {
      await this.page.find(LIST_SEL.content).click();
      await waitUntil(this.page, `!document.querySelector('${MENU}')`);
    });
  }

  // ── Paginación ─────────────────────────────────────────────────────────────────

  /** Opciones de "Rows per page". */
  async pageSizeOptions(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${LIST_SEL.pagSelect} option')].map(o => o.value)`);
  }

  /** Tamaño de página seleccionado en "Rows per page" ('' si no hay paginación). */
  async pageSize(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${LIST_SEL.pagSelect}')?.value ?? ''`);
  }

  /**
   * Elige un tamaño de página en "Rows per page" y espera a que la tabla se recargue (selector con el valor,
   * indicador de rango que empieza en 1 y sin listado pendiente). No hace nada si ya es ese tamaño.
   */
  async setPageSize(size: string): Promise<void> {
    if ((await this.pageSize()) === size) return;
    await this.page.find(LIST_SEL.pagSelect).selectOption(size);
    await waitUntil(
      this.page,
      `document.querySelector('${LIST_SEL.pagSelect}')?.value === ${JSON.stringify(size)} && (${PAG_LABEL_TEXT}).startsWith('1-') && ${this.noPendingList}`,
      20_000,
    );
    await this.page.wait(this.list.settleMs ?? 500);
  }

  /** Elige el mayor tamaño de "Rows per page" (para tener todas las filas en una página cuando caben). */
  async showMaxRows(): Promise<void> {
    const options = await this.pageSizeOptions();
    if (options.length === 0) return;
    const max = options.reduce((a, b) => (Number(b) > Number(a) ? b : a));
    await this.setPageSize(max);
  }

  /** Texto del indicador de paginación ('' si aún no está renderizado). */
  async paginationLabel(): Promise<string> {
    return this.page.evaluate<string>(PAG_LABEL_TEXT);
  }

  /**
   * Espera a que el indicador cumpla `expected` (texto exacto o RegExp); si vence, devuelve el último
   * valor leído para que el `expect` muestre el real.
   */
  async paginationLabelEventually(expected: string | RegExp, timeout = 10_000): Promise<string> {
    const done = (v: string) => (typeof expected === 'string' ? v === expected : expected.test(v));
    return pollEvaluate<string>(this.page, PAG_LABEL_TEXT, done, timeout);
  }

  async nextPage(): Promise<void> {
    await this.page.find(LIST_SEL.next).click();
  }

  async prevPage(): Promise<void> {
    await this.page.find(LIST_SEL.prev).click();
  }

  /** ¿Está deshabilitado "<" / ">"? Espera a que la paginación se renderice antes de leerlo. */
  async isPageButtonDisabled(which: 'prev' | 'next'): Promise<boolean> {
    const sel = LIST_SEL[which];
    await waitUntil(this.page, `document.querySelector('${sel}') !== null`);
    return this.page.evaluate<boolean>(`document.querySelector('${sel}')?.disabled === true`);
  }

  /**
   * Espera a que termine un cambio de página: indicador con el rango que empieza en `from`, primera fila
   * igual a `firstRowId` y sin petición de listado pendiente.
   */
  async waitForPageChange(from: number, firstRowId: string): Promise<void> {
    await waitUntil(
      this.page,
      `(${PAG_LABEL_TEXT}).startsWith('${from}-') &&
       document.querySelector('${LIST_SEL.row}')?.id === ${JSON.stringify(`row-${firstRowId}`)} &&
       ${this.noPendingList}`,
      20_000,
    );
  }
}
