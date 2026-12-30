/**
 * Page Object de las pestañas de relación del formulario de un registro (alta o edición, "multi editor"). El resto del
 * formulario (atributos, selectores M:1 y 1:1, "Add" y "Update") está en EntityRecordsPage.
 *
 * Verificado en QA Regression con Vibium (2026-12-30):
 *  - Solo hay una tarjeta `.multi-editor-card` en el DOM: la del formulario activo. Crear o editar un registro relacionado
 *    la sustituye por la suya, y la cabecera pasa a mostrar la ruta ("Edit - A (a1) | Edit - B (b1)").
 *  - Las relaciones 1:M y M:M son pestañas (`.nav-link`) con un contador de vínculos guardados: "Tags" + "2".
 *  - Dentro de la pestaña: buscador de registros existentes (`[data-testid="search"]`, que no ofrece los ya vinculados),
 *    botón "+" para crear uno nuevo y la tabla. Nada se envía hasta guardar el formulario principal; los cambios
 *    pendientes se ven en el color de la fila: verde (To be added), azul (To be created) y rojo (To be removed).
 *  - "Cancel" con cambios pendientes abre un `window.confirm` nativo. Vibium descarta los diálogos si nadie los atiende, y
 *    entonces el formulario sigue abierto: hay que registrar `page.onDialog`.
 */
import { evalJson, waitUntil, waitUntilClickable, type Page } from '../datascend';
import { buttonByText, clickButton, clickElement, clickUntil } from './reportDom';
import { TreeSelect } from './TreeSelect';

const CARD = '.multi-editor-card';
const MENU = '[data-testid="button-menu.menu"]';
const SEARCH = `${CARD} [data-testid="search"]`;
const NEW_BUTTON = `${CARD} .card-header button.btn-primary`;
/** Ruta de la cabecera: un elemento por formulario abierto. */
const PATH = '.multi-editor-wrapper .card:first-child .text-truncate[title]';

export const DISCARD_PROMPT = 'Are you sure you want to close this editor? Unsaved changes will be lost.';

export type RowState = 'saved' | 'added' | 'created' | 'removed';

export interface RelatedRow {
  id: string;
  state: RowState;
}

export class RecordRelationsPage {
  constructor(private readonly page: Page) {}

  /** Expresión JS de la pestaña con ese nombre, sin contar su contador. */
  private tab(name: string): string {
    return `[...document.querySelectorAll('${CARD} .nav-link')].find(t => t.innerText.replace(/\\s*\\d+$/, '').trim() === ${JSON.stringify(name)})`;
  }

  /** Espera a que no queden peticiones pendientes durante 500 ms (requiere TRACK_SCRIPT en la página). */
  async settle(timeout = 15_000): Promise<void> {
    await this.page.evaluate('window.__relCount = -1');
    await waitUntil(
      this.page,
      `(() => {
        const reqs = window.__reqs ?? [];
        const idle = reqs.every(r => r.status !== 0);
        if (!idle || window.__relCount !== reqs.length) { window.__relCount = idle ? reqs.length : -1; window.__relSince = Date.now(); }
        return idle && Date.now() - window.__relSince >= 500;
      })()`,
      timeout,
    );
  }

  /** Abre la pestaña y espera a que cargue su tabla. */
  async open(name: string): Promise<void> {
    const tab = this.tab(name);
    await waitUntil(this.page, tab, 20_000);
    await this.settle();
    await clickUntil(this.page, tab, `(${tab})?.classList.contains('active') && document.querySelector('${CARD} .da-table')`, `la pestaña "${name}"`);
    await this.settle();
  }

  /** Vínculos guardados según el contador de la pestaña (sin contador, 0). */
  async counter(name: string): Promise<number> {
    await waitUntil(this.page, this.tab(name), 20_000);
    await this.settle();
    return this.page.evaluate<number>(`Number((${this.tab(name)}).innerText.match(/(\\d+)$/)?.[1] ?? 0)`);
  }

  /** Filas de la pestaña abierta, ordenadas por id para poder compararlas. */
  async rows(): Promise<RelatedRow[]> {
    return evalJson<RelatedRow[]>(
      this.page,
      `[...document.querySelectorAll('${CARD} [role=row][id^="row-"]')].map(r => ({
        id: r.id.replace(/^row-/, ''),
        state: r.classList.contains('bg-success') ? 'added' : r.classList.contains('bg-info') ? 'created' : r.classList.contains('bg-danger') ? 'removed' : 'saved',
      })).sort((x, y) => x.id < y.id ? -1 : 1)`,
    );
  }

  private rowWith(text: string): string {
    return `[...document.querySelectorAll('${CARD} [role=row][id^="row-"]')].find(r => [...r.querySelectorAll('[role=cell]')].some(c => c.innerText.trim() === ${JSON.stringify(text)}))`;
  }

  /** Elige un registro existente en el buscador y espera a que aparezca en la tabla. */
  async addExisting(title: string): Promise<void> {
    const row = this.rowWith(title);
    const option = `${TreeSelect.option(title)} .p-treenode-content`;
    const search = new TreeSelect(this.page, SEARCH);
    for (let attempt = 1; ; attempt++) {
      try {
        await search.search(title);
        await waitUntil(this.page, `document.querySelector('${option}')`, 8_000);
        await this.page.find(option).click({ timeout: 5_000 });
        await waitUntil(this.page, row, 5_000);
        break;
      } catch (e) {
        // El clic pudo registrarse con retraso: entonces la fila ya está.
        if (await this.page.evaluate<boolean>(`!!(${row})`)) break;
        if (attempt >= 3) throw e;
        await search.close();
      }
    }
    await search.close();
  }

  /** ¿La pestaña abierta tiene el botón "+" para crear un registro relacionado? */
  async canCreate(): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('${NEW_BUTTON}') && !document.querySelector('${NEW_BUTTON}').disabled`);
  }

  /** ¿La pestaña abierta tiene el buscador de registros existentes? */
  async canSearch(): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('${SEARCH}')`);
  }

  /** "+": abre el formulario anidado del registro nuevo. */
  async startCreate(): Promise<void> {
    const depth = (await this.breadcrumb()).length;
    // La ruta distingue el formulario nuevo de otro anidado que aún se esté cerrando (sigue en el DOM durante la animación).
    const open = `document.querySelectorAll('${PATH}').length === ${depth + 1} && document.querySelector('${CARD} [name="title"]')?.value === ''`;
    // Por selector y no con `clickElement`: al volver de otro formulario el botón se vuelve a pintar y pierde la marca.
    await waitUntilClickable(this.page, NEW_BUTTON);
    await this.page.find(NEW_BUTTON).click({ timeout: 10_000 });
    await waitUntil(this.page, open, 10_000);
    await this.settle();
  }

  /** Crea un registro relacionado temporal: no se envía hasta guardar el formulario principal. */
  async createRelated(title: string): Promise<void> {
    const depth = (await this.breadcrumb()).length;
    await this.startCreate();
    await this.page.find(`${CARD} [name="title"]`).fill(title);
    await waitUntil(this.page, `(${buttonByText(CARD, 'Add')})?.disabled === false`, 5_000);
    await clickButton(this.page, CARD, 'Add');
    const back = `document.querySelectorAll('${PATH}').length === ${depth} && document.querySelectorAll('${CARD}').length === 1 && !document.querySelector('${CARD} [name="title"]')`;
    await waitUntil(this.page, `${back} && ${this.rowWith(title)}`, 10_000);
    await this.settle();
  }

  // ── Menú ⋮ de una fila relacionada ─────────────────────────────────────────────

  private menuItem(action: string): string {
    return `[...document.querySelectorAll('${MENU} [role=menuitem]')].find(m => m.innerText.trim() === ${JSON.stringify(action)})`;
  }

  async openMenu(recordId: string): Promise<void> {
    const trigger = `document.querySelector('${CARD} [id="row-${recordId}"] [data-testid="button-menu"]')`;
    await waitUntil(this.page, trigger, 15_000);
    await clickUntil(this.page, trigger, `document.querySelector('${MENU} [role=menuitem]')`, `el menú ⋮ de ${recordId}`);
  }

  /** ¿La opción del menú abierto se ve deshabilitada, o no está? */
  async isActionDisabled(action: string): Promise<boolean> {
    return this.page.evaluate<boolean>(
      `(() => { const m = ${this.menuItem(action)};
        return !m || m.dataset.pDisabled === 'true' || m.getAttribute('aria-disabled') === 'true' || m.classList.contains('p-disabled'); })()`,
    );
  }

  /** Pulsa una opción del menú ya abierto. */
  async clickAction(action: string): Promise<void> {
    await clickElement(this.page, `(${this.menuItem(action)})?.querySelector('a, button') ?? ${this.menuItem(action)}`, `"${action}" del menú`);
  }

  /** "Remove": la fila queda en rojo hasta guardar. */
  async remove(recordId: string): Promise<void> {
    await this.openMenu(recordId);
    await this.clickAction('Remove');
    await waitUntil(this.page, `document.querySelector('${CARD} [id="row-${recordId}"]')?.classList.contains('bg-danger')`, 5_000);
  }

  // ── Formularios anidados ───────────────────────────────────────────────────────

  /** Ruta de la cabecera, un elemento por formulario abierto. */
  async breadcrumb(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${PATH}')].map(e => e.title)`);
  }

  /** Edita un registro relacionado y espera a su formulario. */
  async editRelated(recordId: string, title: string): Promise<void> {
    await this.openMenu(recordId);
    await this.clickAction('Edit');
    await waitUntil(this.page, `document.querySelector('${CARD} [name="title"]')?.value === ${JSON.stringify(title)}`, 15_000);
  }

  async cancel(): Promise<void> {
    await clickButton(this.page, CARD, 'Cancel');
  }
}
