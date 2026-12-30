/**
 * Page Object de los filtros guardados de un listado: menú "Saved Filters" y modal de "Save Filter" del drawer.
 *
 * Verificado en QA Regression con Vibium (2026-12-30):
 *  - El menú separa "MY FILTERS" ("Shared by you") y "GLOBAL FILTERS" ("By <usuario>"). Solo los propios llevan lápiz y
 *    papelera. Elegir uno lo aplica (`?savedFilterId=…&filter=…`) y marca su casilla.
 *  - "Save Filter" (en el drawer) abre "Save Current Filter". Si el filtro aplicado es de otro usuario, abre "Save as New
 *    Filter" con el nombre "<Nombre> (Copy)" y el botón "Save as new", que crea una copia (`POST /api/v1/saved-filters`).
 *  - El rol necesita permisos sobre `saved_filters`.
 */
import { evalJson, waitUntil, type Page } from '../datascend';
import { FILTER_SEL } from './FilterDrawer';
import { clickButton, clickElement, clickUntil } from './reportDom';

const MODAL = '.modal.show';
const NAME = `${MODAL} .save-filter-input`;
const ITEM = '.dropdown-menu.show .dropdown-item';
/** El otro desplegable de la barra es "Show Columns"; este puede cambiar de texto con un filtro aplicado. */
const TOGGLE = `[...document.querySelectorAll('.main-content .toolbar-btn.dropdown-toggle')].find(b => !/Show Columns/.test(b.title + b.innerText))`;

export interface SavedFilterRow {
  name: string;
  by: string;
  checked: boolean;
  canEdit: boolean;
  canDelete: boolean;
}

export class SavedFiltersMenu {
  constructor(private readonly page: Page) {}

  /** Abre el menú y devuelve sus filtros. */
  async open(): Promise<SavedFilterRow[]> {
    await clickUntil(this.page, TOGGLE, `document.querySelector('${ITEM}, .dropdown-menu.show .dropdown-item-text')`, '"Saved Filters"');
    return evalJson<SavedFilterRow[]>(
      this.page,
      `[...document.querySelectorAll('${ITEM}')].map(e => { const [name, by] = [...e.querySelectorAll('.flex-grow-1 span')].map(s => s.innerText.trim());
        return { name, by, checked: e.querySelector('input[type=checkbox]').checked, canEdit: !!e.querySelector('.saved-filter-btn-edit'), canDelete: !!e.querySelector('.saved-filter-btn-delete') }; })`,
    );
  }

  async close(): Promise<void> {
    await clickUntil(this.page, TOGGLE, `!document.querySelector('.dropdown-menu.show')`, '"Saved Filters"');
  }

  /** Aplica un filtro del menú abierto. */
  async select(name: string): Promise<void> {
    await clickElement(this.page, `[...document.querySelectorAll('${ITEM}')].find(e => e.querySelector('.flex-grow-1 span')?.innerText.trim() === ${JSON.stringify(name)})`, `el filtro "${name}"`);
    await waitUntil(this.page, `new URLSearchParams(location.search).get('savedFilterId')`, 10_000);
    if (await this.page.evaluate<boolean>(`!!document.querySelector('.dropdown-menu.show')`)) await this.close();
  }

  /** "Save Filter" del drawer: devuelve el título del modal y el nombre propuesto. */
  async openSave(): Promise<{ title: string; name: string }> {
    await clickButton(this.page, FILTER_SEL.drawer, 'Save Filter');
    await waitUntil(this.page, `document.querySelector('${NAME}')`, 10_000);
    await this.page.wait(500); // transición del modal
    return evalJson(this.page, `({ title: document.querySelector('${MODAL} .modal-title').innerText.trim(), name: document.querySelector('${NAME}').value })`);
  }

  /** Confirma el modal. Sin `name` se deja el propuesto. */
  async confirmSave(button: 'Save' | 'Save as new', opts: { name?: string; share?: boolean } = {}): Promise<void> {
    if (opts.name) await this.page.find(NAME).fill(opts.name);
    if (opts.share) await clickElement(this.page, `document.querySelector('#save-filter-shared')`, '"Share with everyone"');
    await clickButton(this.page, MODAL, button);
    await waitUntil(this.page, `!document.querySelector('${MODAL}')`, 15_000);
  }
}
