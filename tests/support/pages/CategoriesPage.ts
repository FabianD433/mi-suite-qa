/**
 * Page Objects de Settings › Categories:
 *  - CategoriesPage: listado `/settings/categories` (columnas Name / Visible / Menus / Roles with access, búsqueda
 *    por nombre con el drawer de filtros, menú ⋮ con Edit / Delete y borrado con confirmación). Extiende
 *    SettingsListPage.
 *  - CategoryWizard: creación (`/settings/categories/create`) y edición (`/settings/categories/edit/{id}`), un
 *    asistente de tres pestañas: Basic Information (Name, Visible) → Menus (filas con Name, Resource (TreeSelect)
 *    y Visible; "Add Menu" / "Delete") → Roles (tabla de roles con un switch por fila). Next / Previous recorren las
 *    pestañas y "Save" solo existe en la última.
 *
 * Selectores y flujos verificados en QA Regression con Vibium (2026-12-15), con los flujos de
 * `pages/categories/CategoriesPage.ts` de `automation-datascend` (Playwright) como referencia:
 *  - Menus y Roles están deshabilitadas hasta pulsar Next; "Next" está deshabilitado con Name vacío o con el nombre
 *    de algún menú vacío (el campo muestra "Required").
 *  - "Add Menu" añade una fila (id `row-<n>` en la creación; en la edición las filas no siguen ese patrón) con el primer recurso ya elegido (su nombre también rellena el Name del
 *    menú). Elegir un Resource sobrescribe el Name del menú con el del recurso: primero el Resource, luego el Name.
 *  - El TreeSelect Resource agrupa los recursos en nodos padre ("Internal", "Reports"…) colapsados; el filtro del
 *    panel los expande (TreeSelect.select lo usa cuando la opción no está renderizada). Los reportes (consultas
 *    personalizadas) solo aparecen al escribir en el filtro (`GET /api/v1/queries?key=name&operator=lk&value=<texto>`) y su
 *    grupo "Reports" queda colapsado: hay que desplegarlo (2026-12-18). Cada reporte se muestra como "<nombre> - <descripción>"
 *    (solo el nombre si no tiene descripción). Un menú de reporte se guarda con
 *    `resourceType: "Report"`.
 *  - Save (creación): `POST /api/v1/category-menus` `{ name, visible, roleIds }` → 201; por cada menú
 *    `POST /api/v1/menus/` y `POST /api/v1/menus/{menuId}/category-menus`. Toast "Category saved successfully" y
 *    vuelta al listado.
 *  - La pestaña Roles carga `GET /api/v1/roles/` sin `limit` y la API devuelve 10 roles: sin paginación, con más de 10
 *    roles en el entorno los de id más alto no aparecen y no se pueden asignar (2026-12-18).
 *  - Save (edición): `PUT /api/v1/category-menus/{id}` `{ name, visible }` y `PUT /api/v1/menus/{menuId}/` por
 *    menú; los roles activados se envían con `POST /api/v1/category-menus/roles/{id}` `{ roleIds }` y los desactivados
 *    con `DELETE` a la misma ruta y el mismo cuerpo (solo la diferencia con lo guardado); los menús quitados con "Delete" (modal "Delete menu") se borran con `DELETE /api/v1/menus/{menuId}`.
 *  - Borrar (menú ⋮ › Delete → modal "Delete category?" → Delete): `DELETE /api/v1/category-menus/{id}`, toast
 *    "Category deleted successfully". Los menús que tuviera la categoría NO se borran (`GET /api/v1/menus/{id}`
 *    sigue respondiendo 200).
 */
import { evalJson, waitUntil, waitUntilClickable, type Page } from '../datascend';
import { ConfirmModal } from './ConfirmModal';
import { FilterDrawer } from './FilterDrawer';
import { LIST_SEL, SettingsListPage } from './SettingsListPage';
import { TreeSelect } from './TreeSelect';

const CONTENT = LIST_SEL.content;
const FORM = `${CONTENT} form`;
const PANE = `${FORM} .tab-pane.active`;

/** Pestañas del asistente (`data-rr-ui-event-key`). */
export type CategoryStep = 'basic' | 'menus' | 'roles';
const STEP_KEY: Record<CategoryStep, string> = { basic: '0', menus: '1', roles: '2' };

export const CATEGORIES_SEL = {
  nameLink: (id: string) => `${LIST_SEL.cellOf(id, '1')} a`,
  menuEdit: `${LIST_SEL.menu} [role=menuitem][aria-label="Edit"] a`,
  menuDelete: `${LIST_SEL.menu} [role=menuitem][aria-label="Delete"] button`,
} as const;

export const CATEGORY_WIZARD_SEL = {
  form: FORM,
  tabs: `${FORM} [role=tab], ${CONTENT} [role=tab]`,
  tab: (step: CategoryStep) => `${CONTENT} [role=tab][data-rr-ui-event-key="${STEP_KEY[step]}"]`,
  activeTab: `${CONTENT} [role=tab].active`,
  pane: PANE,
  name: `${FORM} input[name="name"]`,
  visible: `${FORM} input[name="visible"]`,
  nameFeedback: `${FORM} input[name="name"] ~ .invalid-feedback`,
  /** Filas de la tabla de la pestaña activa (menús o roles). */
  row: `${PANE} .rdt_TableRow`,
  menuName: (i: number) => `${FORM} input[name="menus[${i}].menuName"]`,
  menuVisible: (i: number) => `${FORM} input[name="menus[${i}].visible"]`,
  /** Fila de menú por posición (en la creación su id es `row-<n>`, en la edición no: se usa el orden). */
  menuRow: (i: number) => `${PANE} .rdt_TableBody > .rdt_TableRow:nth-child(${i + 1})`,
  menuResource: (i: number) => `${PANE} .rdt_TableBody > .rdt_TableRow:nth-child(${i + 1}) .p-treeselect`,
  menuDelete: (i: number) => `${PANE} .rdt_TableBody > .rdt_TableRow:nth-child(${i + 1}) button.btn-outline-danger`,
  roleSwitch: (roleId: string) => `${PANE} [id="row-${roleId}"] input[type="checkbox"]`,
  paneFeedback: `${PANE} .invalid-feedback`,
  paneSizeSelect: `${PANE} .custom-pagination__select`,
} as const;

/** Textos de la UI (en). */
export const CATEGORY_TEXT = {
  title: 'Categories',
  addCategory: 'Add Category',
  columns: ['Name', 'Visible', 'Menus', 'Roles with access'],
  tabs: ['Basic Information', 'Menus', 'Roles'],
  rowMenu: ['Edit', 'Delete'],
  saved: 'Category saved successfully',
  deleted: 'Category deleted successfully',
  deleteTitle: 'Delete category?',
  deleteBody: (name: string) => `Are you sure you want to delete the category with the name: ${name}?`,
  deleteMenuTitle: 'Delete menu',
  required: 'Required',
} as const;

export interface CategoryRow {
  id: string;
  name: string;
  visible: boolean;
  /** Insignias de la columna Menus (los primeros nombres y, si hay más, "+N"). */
  menus: string[];
  roles: string[];
}

export interface CategoryMenuRow {
  name: string;
  resource: string;
  visible: boolean;
}

export interface NewCategoryMenu {
  /** Nodo padre del recurso en el TreeSelect cuando el filtro lo deja colapsado (p. ej. "Reports"). */
  group?: string;
  /**
   * Texto a escribir en el filtro, si no es la propia etiqueta. Los reportes se muestran como "<nombre> - <descripción>"
   * pero el servidor solo los busca por nombre.
   */
  filterText?: string;
  /** Recurso del TreeSelect (`aria-label` de la opción, p. ej. "Comments M"). */
  resource: string;
  /** Name del menú (si se omite, se queda el del recurso). */
  name?: string;
}

/**
 * Marca con `data-qa-btn` el botón visible del formulario con ese texto exacto y devuelve su selector (los botones del
 * asistente no tienen id ni testid).
 */
async function markButton(page: Page, text: string, scope: string = CONTENT): Promise<string> {
  const found = await page.evaluate<boolean>(`(() => {
    document.querySelectorAll('[data-qa-btn]').forEach(e => e.removeAttribute('data-qa-btn'));
    const b = [...document.querySelectorAll('${scope} button')].find(b => b.innerText.trim() === ${JSON.stringify(text)} && b.getClientRects().length > 0);
    if (!b) return false;
    b.setAttribute('data-qa-btn', '1');
    return true;
  })()`);
  if (!found) throw new Error(`No se encontró el botón "${text}"`);
  return '[data-qa-btn="1"]';
}

// ── Listado ──────────────────────────────────────────────────────────────────────

export class CategoriesPage extends SettingsListPage {
  static readonly SEL = CATEGORIES_SEL;
  static readonly PATH = '/settings/categories';

  constructor(page: Page) {
    super(page, { path: CategoriesPage.PATH, listApi: '/api/v1/category-menus/paginated?' });
  }

  /**
   * Filas visibles con nombre, visibilidad e insignias de menús y roles. La columna "Visible" era un checkbox; desde
   * 2026-12-17 (QA Regression) es texto "Yes"/"No" ("Sí"/"No" en español): se usa el checkbox si existe y, si no, el texto.
   */
  async rows(): Promise<CategoryRow[]> {
    return evalJson<CategoryRow[]>(
      this.page,
      `[...document.querySelectorAll('${LIST_SEL.row}')].map(r => {
        const cell = r.querySelector('[id^="cell-2-"]');
        const box = cell?.querySelector('input[type="checkbox"]');
        return {
          id: r.id.replace(/^row-/, ''),
          name: r.querySelector('[id^="cell-1-"]')?.innerText.trim() ?? '',
          visible: box ? box.checked : /^(yes|sí|si)$/i.test(cell?.innerText.trim() ?? ''),
          menus: [...r.querySelectorAll('[id^="cell-3-"] .badge')].map(b => b.innerText.trim()),
          roles: [...r.querySelectorAll('[id^="cell-4-"] .badge')].map(b => b.innerText.trim()),
        };
      })`,
    );
  }

  /**
   * Busca por nombre con el drawer de filtros (campo "Name", operador "Equals to" por defecto) y espera a que el
   * listado filtrado termine de cargar.
   */
  async searchByName(name: string): Promise<void> {
    const drawer = new FilterDrawer(this.page);
    await drawer.addCondition({ field: 'Name', value: name, input: { name: 'name' } });
    await drawer.apply();
    await waitUntil(this.page, `${this.noPendingList} && document.querySelector('[id="filter.activeFilters"]')`, 20_000);
    await this.page.wait(500);
  }

  /** Texto de los filtros activos sobre la tabla. */
  async activeFilters(): Promise<string> {
    return new FilterDrawer(this.page).getActiveFilters();
  }

  /** Pulsa "Add Category" y espera al asistente de creación. */
  async clickAddCategory(): Promise<CategoryWizard> {
    await this.clickAdd();
    const wizard = new CategoryWizard(this.page);
    await wizard.waitForCreate();
    return wizard;
  }

  /** Abre la edición haciendo clic en el nombre de la categoría (navegación SPA). */
  async openEdit(categoryId: string): Promise<CategoryWizard> {
    await this.clickRowLink(categoryId);
    const wizard = new CategoryWizard(this.page);
    await wizard.waitForEdit(categoryId);
    return wizard;
  }

  /** Menú ⋮ › Delete: abre el modal "Delete category?" y lo devuelve (sin confirmar). */
  async openDeleteModal(categoryId: string): Promise<ConfirmModal> {
    const open = await this.page.evaluate<boolean>(`!!document.querySelector('${CATEGORIES_SEL.menuDelete}')`);
    if (!open) await this.openRowMenu(categoryId);
    await waitUntilClickable(this.page, CATEGORIES_SEL.menuDelete);
    await this.page.find(CATEGORIES_SEL.menuDelete).click();
    const modal = new ConfirmModal(this.page);
    await modal.waitForVisible({ ready: '.modal.show .modal-footer .btn-danger' });
    return modal;
  }
}

// ── Asistente de creación / edición ──────────────────────────────────────────────

export class CategoryWizard {
  static readonly SEL = CATEGORY_WIZARD_SEL;

  constructor(private readonly page: Page) {}

  async waitForCreate(): Promise<void> {
    await waitUntil(this.page, `location.pathname === '${CategoriesPage.PATH}/create' && document.querySelector('${CATEGORY_WIZARD_SEL.name}')`, 20_000);
    await this.page.wait(500);
  }

  /** Espera a la edición con el nombre ya precargado. */
  async waitForEdit(categoryId: string): Promise<void> {
    await waitUntil(
      this.page,
      `location.pathname === '${CategoriesPage.PATH}/edit/${categoryId}' && document.querySelector('${CATEGORY_WIZARD_SEL.name}')?.value`,
      20_000,
    );
    await this.page.wait(500);
  }

  // ── Pestañas y navegación ──────────────────────────────────────────────────────

  /** Pestañas con su estado: `Nombre`, `Nombre*` (activa) o `Nombre (disabled)`. */
  async tabs(): Promise<string[]> {
    return evalJson<string[]>(
      this.page,
      `[...document.querySelectorAll('${CONTENT} [role=tab]')].map(t => t.innerText.trim() +
        (t.classList.contains('active') ? '*' : '') + (t.disabled || t.getAttribute('aria-disabled') === 'true' ? ' (disabled)' : ''))`,
    );
  }

  async activeTab(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${CATEGORY_WIZARD_SEL.activeTab}')?.innerText.trim() ?? ''`);
  }

  /** Botones visibles del formulario (sin los de las filas), con "(disabled)" si lo están. */
  async navButtons(): Promise<string[]> {
    return evalJson<string[]>(
      this.page,
      `[...document.querySelectorAll('${FORM} button')].filter(b => b.getClientRects().length > 0 && !b.closest('.rdt_TableRow') && !b.closest('.tab-pane'))
        .map(b => b.innerText.trim() + (b.disabled ? ' (disabled)' : ''))`,
    );
  }

  async isButtonEnabled(text: string): Promise<boolean> {
    return this.page.evaluate<boolean>(
      `[...document.querySelectorAll('${FORM} button')].some(b => b.innerText.trim() === ${JSON.stringify(text)} && b.getClientRects().length > 0 && !b.disabled)`,
    );
  }

  private async pressNav(text: 'Next' | 'Previous', target: CategoryStep): Promise<void> {
    const sel = await markButton(this.page, text, FORM);
    await waitUntil(this.page, `document.querySelector('${sel}')?.disabled === false`).catch(() => {
      throw new Error(`"${text}" está deshabilitado`);
    });
    await waitUntilClickable(this.page, sel);
    await this.page.find(sel).click();
    await waitUntil(this.page, `document.querySelector('${CATEGORY_WIZARD_SEL.tab(target)}')?.classList.contains('active')`);
    await this.page.wait(300);
  }

  /** Pulsa "Next" y espera a la pestaña siguiente (y, en Roles, a su tabla). */
  async next(): Promise<void> {
    const current = await this.activeTab();
    const target: CategoryStep = current === 'Basic Information' ? 'menus' : 'roles';
    await this.pressNav('Next', target);
    if (target === 'roles') await waitUntil(this.page, `document.querySelector('${CATEGORY_WIZARD_SEL.row}')`, 20_000);
  }

  /** Pulsa "Previous" y espera a la pestaña anterior. */
  async previous(): Promise<void> {
    const current = await this.activeTab();
    await this.pressNav('Previous', current === 'Roles' ? 'menus' : 'basic');
  }

  /** Pulsa "Save" (solo existe en la pestaña Roles). No espera al resultado. */
  async save(): Promise<void> {
    const sel = await markButton(this.page, 'Save', FORM);
    await waitUntilClickable(this.page, sel);
    await this.page.find(sel).click();
  }

  /** Pulsa "Cancel". No espera a la navegación. */
  async cancel(): Promise<void> {
    const sel = await markButton(this.page, 'Cancel', FORM);
    await this.page.find(sel).click();
  }

  // ── Basic Information ──────────────────────────────────────────────────────────

  async name(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${CATEGORY_WIZARD_SEL.name}')?.value ?? ''`);
  }

  async isVisibleChecked(): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('${CATEGORY_WIZARD_SEL.visible}')?.checked`);
  }

  /** Activa o desactiva "Visible" de Basic Information (no hace nada si ya está así). */
  async setVisible(value: boolean): Promise<void> {
    if ((await this.isVisibleChecked()) === value) return;
    await waitUntilClickable(this.page, CATEGORY_WIZARD_SEL.visible);
    await this.page.find(CATEGORY_WIZARD_SEL.visible).click();
    await waitUntil(this.page, `document.querySelector('${CATEGORY_WIZARD_SEL.visible}')?.checked === ${value}`);
  }

  async fillName(name: string): Promise<void> {
    await this.page.find(CATEGORY_WIZARD_SEL.name).fill(name);
    await waitUntil(this.page, `document.querySelector('${CATEGORY_WIZARD_SEL.name}')?.value === ${JSON.stringify(name)}`);
  }

  /** Borra el nombre (deja el campo vacío). */
  async clearName(): Promise<void> {
    await this.page.find(CATEGORY_WIZARD_SEL.name).clear();
    await waitUntil(this.page, `document.querySelector('${CATEGORY_WIZARD_SEL.name}')?.value === ''`);
  }

  // ── Menus ──────────────────────────────────────────────────────────────────────

  async menuCount(): Promise<number> {
    return this.page.evaluate<number>(`document.querySelectorAll('${PANE} input[name$=".menuName"]').length`);
  }

  /** Menús de la pestaña Menus (Name, Resource mostrado y Visible), en el orden de la tabla. */
  async menus(): Promise<CategoryMenuRow[]> {
    return evalJson<CategoryMenuRow[]>(
      this.page,
      `[...document.querySelectorAll('${CATEGORY_WIZARD_SEL.row}')].filter(r => r.querySelector('input[name$=".menuName"]')).map(r => ({
        name: r.querySelector('input[name$=".menuName"]').value,
        resource: r.querySelector('.p-treeselect-label')?.innerText.trim() ?? '',
        visible: !!r.querySelector('input[name$=".visible"]')?.checked,
      }))`,
    );
  }

  /** TreeSelect "Resource" del menú `index`. */
  resourcePicker(index: number): TreeSelect {
    return new TreeSelect(this.page, CATEGORY_WIZARD_SEL.menuResource(index));
  }

  /**
   * "Add Menu": añade una fila, elige su Resource con el TreeSelect (buscándolo con el filtro del panel) y, si se
   * indica, escribe su Name (después del Resource, que lo sobrescribe). Devuelve el índice de la fila.
   */
  async addMenu(menu: NewCategoryMenu): Promise<number> {
    const index = await this.menuCount();
    const sel = await markButton(this.page, 'Add Menu', PANE);
    await waitUntilClickable(this.page, sel);
    await this.page.find(sel).click();
    await waitUntil(this.page, `document.querySelector('${CATEGORY_WIZARD_SEL.menuName(index)}')`);
    await this.resourcePicker(index).select(menu.resource, { group: menu.group, filterText: menu.filterText });
    if (menu.name !== undefined) await this.setMenuName(index, menu.name);
    return index;
  }

  async setMenuName(index: number, name: string): Promise<void> {
    await this.page.find(CATEGORY_WIZARD_SEL.menuName(index)).fill(name);
    await waitUntil(this.page, `document.querySelector('${CATEGORY_WIZARD_SEL.menuName(index)}')?.value === ${JSON.stringify(name)}`);
  }

  /** Mensajes de validación visibles en la pestaña activa. */
  async paneErrors(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${CATEGORY_WIZARD_SEL.paneFeedback}')].map(e => e.innerText.trim()).filter(Boolean)`);
  }

  /**
   * "Delete" de la fila de menú `index`: abre el modal "Delete menu" y lo confirma. Devuelve el título del modal.
   * La fila desaparece al momento; el borrado del menú en la API ocurre al guardar.
   */
  async deleteMenu(index: number): Promise<string> {
    const before = await this.menuCount();
    await waitUntilClickable(this.page, CATEGORY_WIZARD_SEL.menuDelete(index));
    await this.page.find(CATEGORY_WIZARD_SEL.menuDelete(index)).click();
    const modal = new ConfirmModal(this.page);
    await modal.waitForVisible();
    const title = await modal.title();
    // Los botones de este modal no usan .btn-danger: se pulsa "Delete" por su texto.
    const confirm = await markButton(this.page, 'Delete', '.modal.show .modal-footer');
    await waitUntilClickable(this.page, confirm);
    await this.page.find(confirm).click();
    await modal.waitForClosed();
    await waitUntil(this.page, `document.querySelectorAll('${PANE} input[name$=".menuName"]').length === ${before - 1}`);
    await this.page.wait(300);
    return title;
  }

  // ── Roles ──────────────────────────────────────────────────────────────────────

  /** Muestra el mayor número de roles por página en la pestaña Roles (si tiene "Rows per page"). */
  async showMaxRoles(): Promise<void> {
    const options = await evalJson<string[]>(this.page, `[...document.querySelectorAll('${CATEGORY_WIZARD_SEL.paneSizeSelect} option')].map(o => o.value)`);
    if (options.length === 0) return;
    const max = options.reduce((a, c) => (Number(c) > Number(a) ? c : a));
    if ((await this.page.evaluate<string>(`document.querySelector('${CATEGORY_WIZARD_SEL.paneSizeSelect}')?.value ?? ''`)) === max) return;
    await this.page.find(CATEGORY_WIZARD_SEL.paneSizeSelect).selectOption(max);
    await waitUntil(this.page, `document.querySelector('${CATEGORY_WIZARD_SEL.paneSizeSelect}')?.value === '${max}'`);
    await this.page.wait(500);
  }

  /** ¿El rol tiene el switch activado? null si su fila no está visible. */
  async isRoleChecked(roleId: string): Promise<boolean | null> {
    return this.page.evaluate<boolean | null>(`document.querySelector('${CATEGORY_WIZARD_SEL.roleSwitch(roleId)}')?.checked ?? null`);
  }

  /** Activa o desactiva el switch del rol (no hace nada si ya está así). Se guarda con "Save". */
  async setRole(roleId: string, value: boolean): Promise<void> {
    await this.showMaxRoles();
    const sel = CATEGORY_WIZARD_SEL.roleSwitch(roleId);
    await waitUntil(this.page, `document.querySelector('${sel}')`, 10_000).catch(() => {
      // La pestaña carga `GET /api/v1/roles/` sin `limit` (la API devuelve 10) y no pagina: solo muestra 10 roles.
      throw new Error(`El rol ${roleId} no aparece en la pestaña Roles (solo lista los 10 primeros roles por id; ¿hay más de 10 roles?)`);
    });
    if ((await this.isRoleChecked(roleId)) === value) return;
    await waitUntilClickable(this.page, sel);
    await this.page.find(sel).click();
    await waitUntil(this.page, `document.querySelector('${sel}')?.checked === ${value}`);
  }

  /** Ids de los roles con el switch activado (en la página visible de la tabla). */
  async checkedRoleIds(): Promise<string[]> {
    return evalJson<string[]>(
      this.page,
      `[...document.querySelectorAll('${CATEGORY_WIZARD_SEL.row}')].filter(r => r.querySelector('input[type="checkbox"]')?.checked).map(r => r.id.replace(/^row-/, ''))`,
    );
  }
}
