/**
 * Page Object del listado Settings › Users (`/settings/users`): tabla, menú contextual ⋮ de cada
 * fila, paginación y el modal de borrado/inactivación de usuarios.
 *
 * Extraído de tests/users/users.spec.ts (`U.*`, `goToUsers`, `waitForList`, `renderedRows`,
 * `openRowMenu`, `closeRowMenu`, `waitForRowState`, `openDeleteModal`, `pickReassignUser`, helpers de
 * paginación). El drawer de filtros es FilterDrawer y el formulario de usuario, UserFormPage.
 *
 * La tabla, el menú ⋮ y la paginación comunes a los listados de Settings los hereda de SettingsListPage
 * (`goto`, `waitForLoaded`, `title`, `columnHeaders`, `hasRow`, `waitForRowGone`, `openRowMenu`,
 * `closeRowMenu` y los helpers de paginación); aquí queda lo propio de Users.
 *
 * Esperas de red: si la página registra sus peticiones en `window.__reqs` (`{ method, url, status }`,
 * status 0 mientras está pendiente; ver TRACK en users.spec.ts), las esperas de carga exigen además
 * que no quede ninguna petición de listado de usuarios pendiente. Sin ese registro se omite ese
 * criterio.
 */
import { evalJson, waitUntil, type Page } from '../datascend';
import { AppShell, type Language } from './AppShell';
import { ConfirmModal, MODAL_SEL } from './ConfirmModal';
import { LIST_SEL, SettingsListPage } from './SettingsListPage';
import { UserFormPage } from './UserFormPage';
import { TreeSelect } from './TreeSelect';

const MENU = LIST_SEL.menu;

export const USERS_SEL = {
  subheader: LIST_SEL.subheader,
  addUser: LIST_SEL.addButton,
  content: LIST_SEL.content,
  row: LIST_SEL.row,
  headerCol: LIST_SEL.headerCol,
  /** Botón ⋮ de una fila y menú que despliega. */
  rowMenuBtn: LIST_SEL.rowMenuBtn,
  menu: MENU,
  menuItem: LIST_SEL.menuItem,
  // Ítems del menú ⋮ por tipo (independiente del idioma)
  menuEdit: `${MENU} [role=menuitem] a[href*="/settings/users/edit/"]`,
  menuDelete: `${MENU} [role=menuitem] button.btn-outline-danger`,
  menuActivate: `${MENU} [role=menuitem] button.btn-outline-success`,
  pagSelect: LIST_SEL.pagSelect,
  pagLabel: LIST_SEL.pagLabel,
  prev: LIST_SEL.prev,
  next: LIST_SEL.next,
  sidebarLink: '[data-testid="sidebar"] a.nav-link.active[href="/settings/users"]',
  /** Fila de un usuario y el enlace de su nombre (abre la edición). */
  rowOf: LIST_SEL.rowOf,
  nameLink: (id: string) => `[id="row-${id}"] [id^="cell-first_name-"] a`,
} as const;

export interface UserRow {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  inactive: boolean;
}

/** Fragmento de la URL del GET de listado de usuarios. */
const USERS_LIST_API = '/api/v1/users/?';
/** Ninguna petición GET del listado de usuarios pendiente (si la página las registra). */
const NO_PENDING_LIST = `!(window.__reqs ?? []).some(r => r.method === 'GET' && r.url.includes('${USERS_LIST_API}') && r.status === 0)`;

export class UsersListPage extends SettingsListPage {
  static readonly SEL = USERS_SEL;
  static readonly PATH = '/settings/users';

  constructor(page: Page) {
    super(page, { path: UsersListPage.PATH, listApi: USERS_LIST_API });
  }

  /** Espera a que el título del subheader empiece por `title` (p. ej. tras cambiar de idioma). */
  async waitForTitle(title: string, timeout?: number): Promise<void> {
    await waitUntil(this.page, `document.querySelector('${USERS_SEL.subheader}')?.innerText?.trim().startsWith(${JSON.stringify(title)})`, timeout);
  }

  /**
   * Cambia el idioma desde la cabecera y espera a que el listado esté traducido (se guarda en el
   * perfil del usuario: restaurar BASELINE al terminar).
   */
  async switchLanguage(lang: Language): Promise<void> {
    const title = lang === 'es' ? 'Usuarios' : 'Users';
    await new AppShell(this.page).switchLanguage(lang, {
      until: `document.querySelector('${USERS_SEL.subheader}')?.innerText.trim().startsWith('${title}')`,
    });
    await this.page.wait(500);
  }

  /** Pulsa "Add User" y espera al formulario de creación. */
  async clickAddUser(): Promise<UserFormPage> {
    await this.page.find(USERS_SEL.addUser).click();
    const form = new UserFormPage(this.page);
    await form.waitForCreate();
    return form;
  }

  // ── Tabla ──────────────────────────────────────────────────────────────────────

  /**
   * Filas visibles. Con `expectedCount`, espera a que la tabla tenga exactamente ese número de filas
   * (tras cambiar de página se re-renderiza y puede mostrar un estado intermedio).
   */
  async rows(expectedCount?: number): Promise<UserRow[]> {
    if (expectedCount !== undefined) {
      await waitUntil(this.page, `document.querySelectorAll('${USERS_SEL.row}').length === ${expectedCount}`);
    }
    return evalJson<UserRow[]>(
      this.page,
      `[...document.querySelectorAll('${USERS_SEL.row}')].map(r => ({
        id: r.id.replace(/^row-/, ''),
        firstName: r.querySelector('[id^="cell-first_name-"]')?.innerText.trim() ?? '',
        lastName: r.querySelector('[id^="cell-last_name-"]')?.innerText.trim() ?? '',
        email: r.querySelector('[id^="cell-email-"]')?.innerText.trim() ?? '',
        inactive: r.classList.contains('inactive-row'),
      }))`,
    );
  }

  /** Estado visual de la fila: clase `inactive-row` y opacidad de la celda de email. */
  async rowStyle(userId: string): Promise<{ cls: boolean; opacity: number }> {
    const row = USERS_SEL.rowOf(userId);
    return evalJson(
      this.page,
      `{ cls: document.querySelector('${row}').classList.contains('inactive-row'),
         opacity: Number(getComputedStyle(document.querySelector('${row} [id^="cell-email-"]')).opacity) }`,
    );
  }

  /** Número de filas, cuántas tienen botón ⋮ y si todos esos botones caben en el viewport. */
  async rowActionsLayout(): Promise<{ rows: number; withMenu: number; inViewport: boolean }> {
    return evalJson(
      this.page,
      `(() => { const rows = [...document.querySelectorAll('${USERS_SEL.row}')];
        const btns = rows.map(r => r.querySelector('${USERS_SEL.rowMenuBtn}')).filter(Boolean);
        return { rows: rows.length, withMenu: btns.length,
          inViewport: btns.every(b => { const x = b.getBoundingClientRect(); return x.width > 0 && x.right <= innerWidth; }) }; })()`,
    );
  }

  /** Abre la edición haciendo clic en el nombre (navegación SPA, como el usuario). */
  async openEdit(userId: string): Promise<UserFormPage> {
    await this.page.find(USERS_SEL.nameLink(userId)).click();
    const form = new UserFormPage(this.page);
    await form.waitForEdit(userId);
    return form;
  }

  // ── Menú ⋮ (openRowMenu / closeRowMenu: SettingsListPage) ───────────────────────

  /** ¿El menú abierto tiene esa acción? */
  async hasMenuAction(action: 'edit' | 'delete' | 'activate'): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('${this.menuAction(action)}')`);
  }

  menuAction(action: 'edit' | 'delete' | 'activate'): string {
    return { edit: USERS_SEL.menuEdit, delete: USERS_SEL.menuDelete, activate: USERS_SEL.menuActivate }[action];
  }

  /** `href` de "Edit" en el menú abierto. */
  async editHref(): Promise<string | null> {
    return this.page.find(USERS_SEL.menuEdit).attr('href');
  }

  /** Pulsa "Edit" en el menú ⋮ de la fila y espera al formulario de edición. */
  async editFromMenu(userId: string): Promise<UserFormPage> {
    await this.openRowMenu(userId);
    await this.page.find(USERS_SEL.menuEdit).click();
    const form = new UserFormPage(this.page);
    await form.waitForEdit(userId, 'firstName');
    return form;
  }

  /**
   * Espera a que la fila refleje el estado activo/inactivo (clase, opacidad y acción del menú ⋮).
   * Tras activar/inactivar, la tabla puede seguir mostrando el estado anterior hasta que termina de
   * recargar: se reabre el menú hasta que ofrezca la acción esperada (Delete si activo, Activate si no).
   * Devuelve los textos del menú, que queda abierto.
   */
  async waitForRowState(userId: string, active: boolean, timeout = 30_000): Promise<string[]> {
    const row = USERS_SEL.rowOf(userId);
    await waitUntil(
      this.page,
      `(() => { const r = document.querySelector('${row}'); if (!r) return false;
        const op = Number(getComputedStyle(r.querySelector('[id^="cell-email-"]')).opacity);
        return r.classList.contains('inactive-row') === ${!active} && (${active} ? op === 1 : op < 1); })()`,
      timeout,
    );
    const action = active ? 'delete' : 'activate';
    const end = Date.now() + timeout;
    for (;;) {
      const items = await this.openRowMenu(userId);
      if (await this.hasMenuAction(action)) return items;
      if (Date.now() > end) throw new Error(`El menú ⋮ de ${userId} no muestra la acción esperada: ${items.join(', ')}`);
      await this.closeRowMenu();
      await this.page.wait(1000);
    }
  }

  /** Abre el modal de borrado desde el menú ⋮ ("Delete") y espera a sus opciones. */
  async openDeleteModal(userId: string): Promise<DeleteUserModal> {
    await this.openRowMenu(userId);
    await this.page.find(USERS_SEL.menuDelete).click();
    const modal = new DeleteUserModal(this.page);
    await waitUntil(this.page, `document.querySelector('${DELETE_SEL.softCard}')`);
    return modal;
  }

  /**
   * Pulsa "Activate" en el menú ⋮ ya abierto (con el texto `label` si se indica, para esperar a que esté
   * traducido) y devuelve el modal de confirmación.
   */
  async clickActivate(label?: string): Promise<ConfirmModal> {
    if (label) {
      await waitUntil(this.page, `document.querySelector('${USERS_SEL.menuActivate}')?.innerText.trim() === ${JSON.stringify(label)}`);
    }
    await this.page.find(USERS_SEL.menuActivate).click();
    return new ConfirmModal(this.page);
  }

  // Paginación: SettingsListPage (pageSizeOptions, paginationLabel, paginationLabelEventually, nextPage,
  // prevPage, isPageButtonDisabled, waitForPageChange).
}

// ── Modal de borrado de usuario ──────────────────────────────────────────────────

const REASSIGN = `${MODAL_SEL.root} .delete-user-reassign-container`;

export const DELETE_SEL = {
  container: `${MODAL_SEL.root} .delete-user-modal-container`,
  /** Opciones "Safe Inactivation" (por defecto) y "Permanent Deletion". */
  softCard: `${MODAL_SEL.root} .delete-mode-card:not(.hard-delete)`,
  hardCard: `${MODAL_SEL.root} .delete-mode-card.hard-delete`,
  cardTitle: `${MODAL_SEL.root} .delete-mode-card .card-title`,
  selectedCardTitle: `${MODAL_SEL.root} .delete-mode-card.selected .card-title`,
  /** Selector de usuario al que reasignar los registros (solo con "Permanent Deletion"). */
  reassign: REASSIGN,
  reassignLabel: `${REASSIGN} label`,
  reassignValue: `${REASSIGN} .p-treeselect-label`,
  reassignTrigger: `${REASSIGN} .p-treeselect-trigger`,
  reassignInfo: `${REASSIGN} .smallest`,
} as const;

export interface DeleteModalContent {
  title: string;
  message: string;
  /** Parte en negrita del mensaje (nombre del usuario). */
  bold: string;
  cards: string[];
  selected: string[];
  confirm: string;
}

/** Modal "Delete user?" con las opciones de inactivación segura y borrado permanente. */
export class DeleteUserModal extends ConfirmModal {
  static readonly DELETE_SEL = DELETE_SEL;

  /** Título, mensaje, opciones (y cuál está seleccionada) y texto del botón de acción. */
  async content(): Promise<DeleteModalContent> {
    return evalJson<DeleteModalContent>(
      this.page,
      `{ title: document.querySelector('${MODAL_SEL.title}').innerText.trim(),
         message: document.querySelector('${DELETE_SEL.container} p').innerText.trim(),
         bold: document.querySelector('${DELETE_SEL.container} p strong')?.innerText.trim() ?? '',
         cards: [...document.querySelectorAll('${DELETE_SEL.cardTitle}')].map(c => c.innerText.trim()),
         selected: [...document.querySelectorAll('${DELETE_SEL.selectedCardTitle}')].map(c => c.innerText.trim()),
         confirm: document.querySelector('${MODAL_SEL.danger}')?.innerText.trim() ?? '' }`,
    );
  }

  /** Elige "Permanent Deletion" y espera al selector de reasignación. */
  async choosePermanentDeletion(): Promise<void> {
    await this.page.find(DELETE_SEL.hardCard).click();
    await waitUntil(this.page, `document.querySelector('${REASSIGN}')`);
  }

  /** Espera a que termine la transición CSS del borde de "Permanent Deletion" (rojo). No falla si no llega. */
  async waitForHardCardHighlighted(timeout = 5_000): Promise<void> {
    await waitUntil(
      this.page,
      `(([r, g, b]) => r > 150 && g < 100 && b < 100)(getComputedStyle(document.querySelector('${DELETE_SEL.hardCard}')).borderTopColor.match(/\\d+/g).map(Number))`,
      timeout,
    ).catch(() => {});
  }

  /** Estado de "Permanent Deletion" y textos del bloque de reasignación. */
  async permanentDeletionState(): Promise<{ selected: boolean; border: string; label: string; placeholder: string; info: string; confirm: string }> {
    return evalJson(
      this.page,
      `(() => { const c = document.querySelector('${DELETE_SEL.hardCard}'); const s = getComputedStyle(c);
        return { selected: c.classList.contains('selected'), border: s.borderTopColor,
          label: document.querySelector('${DELETE_SEL.reassignLabel}').innerText.trim(),
          placeholder: document.querySelector('${DELETE_SEL.reassignValue}').innerText.trim(),
          info: document.querySelector('${DELETE_SEL.reassignInfo}').innerText.trim(),
          confirm: document.querySelector('${MODAL_SEL.danger}').innerText.trim() }; })()`,
    );
  }

  /** Usuario elegido en el selector de reasignación (o el placeholder). */
  async reassignValue(): Promise<string> {
    return this.page.find(DELETE_SEL.reassignValue).text();
  }

  /**
   * Selecciona `label` en el TreeSelect de reasignación. Las opciones se cargan de forma asíncrona
   * (GET /api/v1/users) al abrir el panel: se espera a que termine la carga y, si la opción no está
   * en la lista inicial, se busca con el filtro del panel. Reintenta hasta 3 veces.
   */
  async pickReassignUser(label: string): Promise<void> {
    const option = TreeSelect.option(label);
    const exists = (sel: string) => this.page.evaluate<boolean>(`!!document.querySelector('${sel}')`);
    for (let attempt = 1; ; attempt++) {
      if (!(await exists(TreeSelect.PANEL))) await this.page.find(DELETE_SEL.reassignTrigger).click();
      await waitUntil(this.page, `document.querySelector('${TreeSelect.PANEL}')`);
      // Carga terminada: hay opciones y no queda ninguna petición de usuarios pendiente.
      await waitUntil(this.page, `document.querySelectorAll('${TreeSelect.ITEM}').length > 0 && ${NO_PENDING_LIST}`, 20_000);
      if (!(await exists(option))) {
        await this.page.find(`${TreeSelect.PANEL} .p-treeselect-filter`).fill(label);
        await waitUntil(this.page, `document.querySelector('${option}')`, 10_000).catch(() => {});
      }
      if (await exists(option)) {
        await this.page.find(`${option} .p-treenode-content`).click();
        try {
          await waitUntil(this.page, `document.querySelector('${DELETE_SEL.reassignValue}')?.innerText.trim() === ${JSON.stringify(label)}`, 5_000);
          await waitUntil(this.page, `!document.querySelector('${TreeSelect.PANEL}')`, 3_000).catch(() => this.page.keyboard.press('Escape'));
          await this.page.wait(300);
          return;
        } catch {
          /* reintentar */
        }
      }
      if (attempt >= 3) {
        const shown = await evalJson<string[]>(this.page, `[...document.querySelectorAll('${TreeSelect.ITEM}')].map(li => li.getAttribute('aria-label'))`);
        throw new Error(`No se pudo seleccionar "${label}" para reasignar; opciones: ${shown.join(', ')}`);
      }
      await this.page.keyboard.press('Escape');
      await this.page.wait(1000);
    }
  }
}
