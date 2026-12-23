/**
 * Page Objects de Settings › Roles:
 *  - RolesPage: listado `/settings/roles` (tabla, "Add Role", acceso desde la cabecera). Extiende
 *    SettingsListPage (tabla, menú ⋮ y paginación comunes a los listados de Settings).
 *  - RoleFormPage: creación `/settings/roles/create` (Name, Description, Home Report; Save / Cancel).
 *  - RoleDetailPage: detalle `/settings/roles/{id}` con las pestañas Basic Information / Select Permissions /
 *    Select Domains / Select Categories / Select Users, y los botones Update / Delete / Cancel.
 *  - PermissionWorkspace: pestaña "Select Permissions" (búsqueda, filtro Type, acciones globales, secciones
 *    colapsables con Assign All / Revoke All, matriz de toggles y pie con Save Changes / Cancel).
 *  - RoleAssignmentTab: pestañas "Select Domains", "Select Categories" y "Select Users" (tabla con un checkbox
 *    "Select" por fila; cada clic guarda al momento).
 *
 * Selectores verificados en qa2 con Vibium (2026-12-09); creación, Update, Delete y pestañas de asignación
 * verificados en QA Regression (2026-12-15), con los flujos de `RolesPage` de `automation-datascend` como
 * referencia. La matriz no tiene ids por fila: las filas se identifican por la etiqueta de su sección y el texto
 * de su primera celda, y para hacer un clic real (Vibium, evento de usuario) se marca el elemento con un atributo
 * temporal `data-qa-click`.
 *
 * Comportamiento observado en QA Regression (2026-12-15):
 *  - "Update" hace `PUT /api/v1/roles/{id}` y se queda en el detalle (toast "The role has been successfully updated.").
 *  - "Delete" borra AL MOMENTO, sin modal de confirmación (`DELETE /api/v1/roles/{id}` → 204), y vuelve al
 *    listado mostrando el mismo toast de actualización ("The role has been successfully updated.").
 *  - Select Domains: marcar → `PUT /api/v1/roles/{id}/domains/{domainId}` (toast "The role has been successfully
 *    updated."); desmarcar → `DELETE` del mismo recurso, sin toast.
 *  - Select Categories: marcar → `POST /api/v1/category-menus/roles/{categoryId}` con `{ roleIds: [id] }` (toast
 *    "Category added successfully."); desmarcar → `DELETE` del mismo recurso (toast "Category removed successfully.").
 *  - Select Users: marcar → `PUT /api/v1/roles/{id}/users/{userId}` (toast "User added successfully."); desmarcar →
 *    `DELETE` del mismo recurso (toast "User removed successfully.").
 *  - Select Permissions (2026-12-23): si el rol no tiene ningún dominio, "Save Changes" no envía el POST: abre el
 *    modal "No domain assigned to this role" ("Cancel" / "Save without domain" / "Assign Domain & Save").
 *
 * Esperas de red: si la página registra sus peticiones en `window.__reqs` (`{ method, url, status }`, status 0
 * mientras está pendiente; ver TRACK en roles.spec.ts y tests/support/network.ts), la carga del listado exige
 * además que no quede ninguna petición de roles pendiente. Sin ese registro se omite ese criterio.
 */
import { evalJson, waitUntil, waitUntilClickable, type Page } from '../datascend';
import { AppShell } from './AppShell';
import { ConfirmModal, MODAL_SEL } from './ConfirmModal';
import { FILTER_SEL, FilterDrawer } from './FilterDrawer';
import { SettingsListPage } from './SettingsListPage';

const HEADER = '[data-testid="layout.main.header"]';
const CONTENT = '[data-testid="layout.main.content"]';
const WORKSPACE = '.permissions-v2';
const SECTION = '.permission-matrix__section';
const ROW = '.permission-matrix__row';

export const ROLES_SEL = {
  subheader: '[data-testid="layout.main.subheader"]',
  subheaderTitle: '[data-testid="layout.main.subheader"] h1',
  addRole: '[data-testid="layout.main.subheader.actions"] button.btn-primary',
  content: CONTENT,
  row: '.rdt_TableRow',
  headerCol: '.rdt_TableCol',
  /** Enlace del menú superior de la cabecera (Users, Domains, Roles…). */
  headerLink: (path: string) => `${HEADER} .top-menu a[href="${path}"]`,
  /** Botón "…" que agrupa el menú superior cuando no cabe (p. ej. en /dashboard, con el selector Domains). */
  headerOverflow: `${HEADER} .top-menu-responsive button.dropdown-toggle`,
  headerOverflowLink: (path: string) => `${HEADER} .top-menu-responsive .dropdown-menu.show a[href="${path}"]`,
  rowOf: (id: string) => `[id="row-${id}"]`,
  nameLink: (id: string) => `[id="row-${id}"] [id^="cell-1-"] a`,
} as const;

export const ROLE_DETAIL_SEL = {
  tabs: `${CONTENT} [role=tab]`,
  activeTab: `${CONTENT} [role=tab].active`,
  tab: (key: RoleTab) => `${CONTENT} [role=tab][data-rr-ui-event-key="${key}"]`,
  name: `${CONTENT} form #item`,
  description: `${CONTENT} form #description`,
  /** "Save" en la creación, "Update" en el detalle. */
  submit: `${CONTENT} form button[type="submit"]`,
  /** "Delete" del detalle (borra sin confirmación). */
  delete: `${CONTENT} form button.btn-outline-danger`,
  cancel: `${CONTENT} form button.btn-light`,
  labels: `${CONTENT} form label`,
} as const;

const PANE = `${CONTENT} .tab-pane.active`;

export const ROLE_ASSIGNMENT_SEL = {
  pane: PANE,
  row: `${PANE} .rdt_TableRow`,
  headerCol: `${PANE} .rdt_TableCol`,
  rowOf: (id: string) => `${PANE} [id="row-${id}"]`,
  /** Checkbox "Select" de la fila (su `id` es el del dominio, categoría o usuario). */
  checkbox: (id: string) => `${PANE} .rdt_TableRow input[type="checkbox"][id="${id}"]`,
  pagSelect: `${PANE} .custom-pagination__select`,
} as const;

export const PERMISSIONS_SEL = {
  root: WORKSPACE,
  /** El workspace marca `aria-busy="true"` mientras carga permisos, entidades y orígenes de datos. */
  ready: `${WORKSPACE}[aria-busy="false"]`,
  search: `${WORKSPACE} #permission-search`,
  typeSelect: `${WORKSPACE} select.permission-toolbar__entity-type-select`,
  globalAction: `${WORKSPACE} .permission-toolbar__actions button`,
  caption: `${WORKSPACE} .permission-matrix__table caption`,
  headCell: `${WORKSPACE} .permission-matrix__head-cell`,
  section: `${WORKSPACE} ${SECTION}`,
  sectionLabel: '.permission-matrix__section-label',
  sectionToggle: '.permission-matrix__section-toggle',
  sectionAction: '.permission-matrix__section-action',
  row: `${WORKSPACE} ${ROW}`,
  toggle: 'input.form-check-input[type="checkbox"]',
  emptyState: `${WORKSPACE} .permissions-v2__empty-state`,
  emptyTitle: `${WORKSPACE} .permissions-v2__empty-title`,
  emptyDescription: `${WORKSPACE} .permissions-v2__empty-description`,
  footer: `${WORKSPACE} .permission-footer`,
  unsavedBadge: `${WORKSPACE} .permission-footer__unsaved-badge`,
  unsavedText: `${WORKSPACE} .permission-footer__unsaved-text`,
  footerButton: `${WORKSPACE} .permission-footer__actions button`,
  save: `${WORKSPACE} .permission-footer__save-button`,
  cancel: `${WORKSPACE} .permission-footer__actions button.btn-outline-secondary`,
} as const;

/** Modal que abre "Save Changes" cuando el rol no tiene ningún dominio asignado. */
export const NO_DOMAIN_MODAL = {
  title: 'No domain assigned to this role',
  saveWithoutDomain: 'Save without domain',
} as const;

export type RoleTab = 'basic-info' | 'select-permissions' | 'select-domains' | 'select-categories' | 'select-users';
/** Pestañas de asignación del detalle del rol. */
export type AssignmentTabKind = 'domains' | 'categories' | 'users';

const ASSIGNMENT_TAB: Record<AssignmentTabKind, RoleTab> = {
  domains: 'select-domains',
  categories: 'select-categories',
  users: 'select-users',
};

/** Fragmento de la URL del GET que carga la tabla de cada pestaña de asignación. */
const ASSIGNMENT_LIST_API: Record<AssignmentTabKind, string> = {
  domains: '/api/v1/domains/?',
  categories: '/api/v1/category-menus/paginated?',
  users: '/api/v1/users/?',
};

/** Textos de la UI (en) de Roles verificados en QA Regression. */
export const ROLE_TEXT = {
  addRole: 'Add Role',
  createLabels: ['Name', 'Description', 'Home Report'],
  updated: 'The role has been successfully updated.',
  /** Mismo texto que `updated`: el borrado no tiene toast propio (ver la cabecera del archivo). */
  deleted: 'The role has been successfully updated.',
  domainAdded: 'The role has been successfully updated.',
  categoryAdded: 'Category added successfully.',
  categoryRemoved: 'Category removed successfully.',
  userAdded: 'User added successfully.',
  userRemoved: 'User removed successfully.',
} as const;

export interface RoleBasicInfo {
  name: string;
  description: string;
}

export interface AssignmentRow {
  /** Id del dominio, categoría o usuario (id del checkbox y de la fila). */
  id: string;
  /** Texto de la primera celda (nombre del dominio o categoría, nombre del usuario). */
  name: string;
  checked: boolean;
}
export type EntityTypeFilter = '' | 'system' | 'internal' | 'external';
export type GlobalAction = 'Grant System Access' | 'Remove All Permissions' | 'Full Data Access';
export type SectionAction = 'Assign All' | 'Revoke All';

/** Columnas de la matriz, en orden (la primera celda de cada fila es el nombre de la entidad). */
export const PERMISSION_ACTIONS = ['Get', 'Update', 'Create', 'Delete', 'Get Own', 'Update Own', 'Delete Own'] as const;
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];

export interface RoleRow {
  id: string;
  name: string;
  description: string;
}

export interface PermissionRowState {
  name: string;
  /** Estado de cada toggle, en el orden de PERMISSION_ACTIONS. */
  values: boolean[];
}

export interface PermissionSectionState {
  label: string;
  expanded: boolean;
  /** Botones de la cabecera de la sección ("Assign All", "Revoke All"). */
  actions: string[];
  /** Filas renderizadas (una sección colapsada no renderiza filas). */
  rows: PermissionRowState[];
}

export interface ToolbarState {
  searchPlaceholder: string;
  searchType: string;
  typeLabel: string;
  /** Opciones del filtro Type (sin la opción vacía "Type"). */
  typeOptions: { value: string; label: string }[];
  globalActions: string[];
}

export interface FooterState {
  /** Texto del indicador de cambios sin guardar, o null si no se muestra. */
  unsaved: string | null;
  buttons: string[];
  saveEnabled: boolean;
  cancelEnabled: boolean;
}

export interface EmptyState {
  title: string;
  description: string;
}

/**
 * Pulsa un enlace del menú superior de la cabecera (`path`, p. ej. '/settings/roles'). Si el menú no cabe,
 * sus enlaces están ocultos y se agrupan en el desplegable "…": se abre y se pulsa ahí. No espera a la
 * navegación (con cambios sin guardar puede abrirse el modal de salida).
 */
export async function clickHeaderNav(page: Page, path: string): Promise<void> {
  const link = ROLES_SEL.headerLink(path);
  await waitUntil(page, `document.querySelector('${link}')`, 20_000);
  const visible = await page.evaluate<boolean>(`document.querySelector('${link}').getClientRects().length > 0`);
  if (visible) {
    await waitUntilClickable(page, link);
    await page.find(link).click();
    return;
  }
  await waitUntilClickable(page, ROLES_SEL.headerOverflow);
  await page.find(ROLES_SEL.headerOverflow).click();
  const item = ROLES_SEL.headerOverflowLink(path);
  await waitUntil(page, `document.querySelector('${item}')`);
  await waitUntilClickable(page, item);
  await page.find(item).click();
}


/**
 * Marca con `data-qa-click` el elemento que devuelve `expression` (JS evaluado en la página) y le hace un
 * clic real de Vibium tras centrarlo en el viewport. Falla con `description` si el elemento no existe.
 */
async function clickElement(page: Page, expression: string, description: string): Promise<void> {
  const marked = await page.evaluate<boolean>(`(() => {
    document.querySelectorAll('[data-qa-click]').forEach(e => e.removeAttribute('data-qa-click'));
    const el = (${expression});
    if (!el) return false;
    el.setAttribute('data-qa-click', '1');
    return true;
  })()`);
  if (!marked) throw new Error(`No se encontró ${description}`);
  const sel = '[data-qa-click="1"]';
  await waitUntilClickable(page, sel);
  await page.find(sel).click({ timeout: 10_000 });
  await page.evaluate(`document.querySelector('${sel}')?.removeAttribute('data-qa-click')`);
}

// ── Listado ──────────────────────────────────────────────────────────────────────

export class RolesPage extends SettingsListPage {
  static readonly SEL = ROLES_SEL;
  static readonly PATH = '/settings/roles';

  constructor(page: Page) {
    // El listado de roles cabe en una página y no exige el pie de paginación para darlo por cargado.
    super(page, { path: RolesPage.PATH, listApi: '/api/v1/roles/?', requirePagination: false, settleMs: 300 });
  }

  /**
   * Llega al listado como el usuario: enlace "Roles" del menú superior de la cabecera (o del desplegable "…"
   * si el menú no cabe, como en /dashboard).
   */
  async openFromHeader(): Promise<void> {
    await new AppShell(this.page).waitForStableHeader();
    await clickHeaderNav(this.page, RolesPage.PATH);
    await waitUntil(this.page, `location.pathname === '${RolesPage.PATH}'`, 15_000);
    await this.waitForLoaded();
  }

  async title(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${ROLES_SEL.subheaderTitle}')?.innerText.trim() ?? ''`);
  }

  async addRoleText(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${ROLES_SEL.addRole}')?.innerText.trim() ?? ''`);
  }

  /** ¿El enlace "Roles" de la cabecera está marcado como activo? */
  async isHeaderLinkActive(): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('${ROLES_SEL.headerLink(RolesPage.PATH)}.active')`);
  }

  async rows(): Promise<RoleRow[]> {
    return evalJson<RoleRow[]>(
      this.page,
      `[...document.querySelectorAll('${ROLES_SEL.row}')].map(r => ({
        id: r.id.replace(/^row-/, ''),
        name: r.querySelector('[id^="cell-1-"]')?.innerText.trim() ?? '',
        description: r.querySelector('[id^="cell-2-"]')?.innerText.trim() ?? '',
      }))`,
    );
  }

  /** Abre el detalle del rol haciendo clic en su nombre (navegación SPA, como el usuario). */
  async openRole(roleId: string): Promise<RoleDetailPage> {
    const link = ROLES_SEL.nameLink(roleId);
    await waitUntil(this.page, `document.querySelector('${link}')`, 20_000);
    await waitUntilClickable(this.page, link);
    await this.page.find(link).click();
    const detail = new RoleDetailPage(this.page, roleId);
    await detail.waitForLoaded();
    return detail;
  }

  /** Pulsa "Add Role" y espera al formulario de creación. */
  async clickAddRole(): Promise<RoleFormPage> {
    await this.clickAdd();
    const form = new RoleFormPage(this.page);
    await form.waitForLoaded();
    return form;
  }
}

// ── Creación del rol ─────────────────────────────────────────────────────────────

export class RoleFormPage {
  static readonly PATH = `${RolesPage.PATH}/create`;

  constructor(private readonly page: Page) {}

  async waitForLoaded(): Promise<void> {
    await waitUntil(this.page, `location.pathname === '${RoleFormPage.PATH}' && document.querySelector('${ROLE_DETAIL_SEL.name}')`, 20_000);
    await this.page.wait(300);
  }

  /** Etiquetas de los campos (sin el asterisco de obligatorio). */
  async labels(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${ROLE_DETAIL_SEL.labels}')].map(l => l.innerText.replace('*', '').trim()).filter(Boolean)`);
  }

  async fill(data: Partial<RoleBasicInfo>): Promise<void> {
    if (data.name !== undefined) await this.page.find(ROLE_DETAIL_SEL.name).fill(data.name);
    if (data.description !== undefined) await this.page.find(ROLE_DETAIL_SEL.description).fill(data.description);
  }

  async isSubmitEnabled(): Promise<boolean> {
    return this.page.evaluate<boolean>(`document.querySelector('${ROLE_DETAIL_SEL.submit}')?.disabled === false`);
  }

  /** Pulsa "Save" cuando se habilita. No espera al resultado. */
  async save(): Promise<void> {
    await submitWhenEnabled(this.page, '"Save" del rol');
  }
}

/** Pulsa el submit del formulario del rol cuando se habilita. */
async function submitWhenEnabled(page: Page, what: string): Promise<void> {
  await waitUntil(page, `document.querySelector('${ROLE_DETAIL_SEL.submit}')?.disabled === false`).catch(() => {
    throw new Error(`El botón ${what} no se habilitó`);
  });
  await waitUntilClickable(page, ROLE_DETAIL_SEL.submit);
  await page.find(ROLE_DETAIL_SEL.submit).click();
}

// ── Detalle del rol ──────────────────────────────────────────────────────────────

/** Resultado de pulsar una pestaña del detalle del rol (ver `RoleDetailPage.waitForTabOutcome`). */
export type TabClickOutcome = 'switched' | 'modal' | 'unchanged';

export class RoleDetailPage {
  static readonly SEL = ROLE_DETAIL_SEL;

  constructor(
    private readonly page: Page,
    readonly roleId: string,
  ) {}

  /**
   * Espera a la vista de detalle con el nombre del rol ya cargado. La app recuerda la pestaña activa al recargar:
   * si es otra que Basic Information (cuyo formulario no se monta), basta con que las pestañas estén renderizadas.
   */
  async waitForLoaded(): Promise<void> {
    await waitUntil(
      this.page,
      `location.pathname === '${RolesPage.PATH}/${this.roleId}' && (document.querySelector('${ROLE_DETAIL_SEL.name}')?.value ||
        (document.querySelector('${ROLE_DETAIL_SEL.activeTab}') && !document.querySelector('${ROLE_DETAIL_SEL.tab('basic-info')}.active')))`,
      20_000,
    );
  }

  async tabNames(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${ROLE_DETAIL_SEL.tabs}')].map(t => t.innerText.trim())`);
  }

  async activeTab(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${ROLE_DETAIL_SEL.activeTab}')?.innerText.trim() ?? ''`);
  }

  async waitForActiveTab(name: string, timeout?: number): Promise<void> {
    await waitUntil(this.page, `document.querySelector('${ROLE_DETAIL_SEL.activeTab}')?.innerText.trim() === ${JSON.stringify(name)}`, timeout);
  }

  /**
   * Resultado de pulsar una pestaña: `switched` (la pestaña `name` quedó activa), `modal` (se abrió el modal de
   * confirmación de salida) o `unchanged` (ninguna de las dos cosas dentro de `timeout`). El modal se comprueba
   * primero: si aparece, la navegación quedó bloqueada aunque el clic se registrara.
   */
  async waitForTabOutcome(name: string, timeout = 5_000): Promise<TabClickOutcome> {
    const switched = `document.querySelector('${ROLE_DETAIL_SEL.activeTab}')?.innerText.trim() === ${JSON.stringify(name)}`;
    const modal = `!!document.querySelector('${MODAL_SEL.root}')`;
    try {
      await waitUntil(this.page, `(${switched}) || (${modal})`, timeout);
    } catch {
      return 'unchanged';
    }
    return (await this.page.evaluate<boolean>(modal)) ? 'modal' : 'switched';
  }

  /**
   * Estado de la vista para diagnosticar un cambio de pestaña: ruta, cada pestaña con su clase y `aria-selected`, el
   * modal abierto (título y cuerpo), el indicador de cambios sin guardar y las peticiones registradas en `__reqs`.
   */
  async tabDiagnostics(): Promise<string> {
    return this.page
      .evaluate<string>(
        `JSON.stringify({
          path: location.pathname,
          tabs: [...document.querySelectorAll('${ROLE_DETAIL_SEL.tabs}')].map(t => [t.innerText.trim(), t.className, t.getAttribute('aria-selected')]),
          modal: document.querySelector('${MODAL_SEL.root}')
            ? { title: document.querySelector('${MODAL_SEL.title}')?.innerText.trim() ?? '', body: document.querySelector('${MODAL_SEL.body}')?.innerText.trim() ?? '' }
            : false,
          unsaved: document.querySelector('${PERMISSIONS_SEL.unsavedBadge}') ? document.querySelector('${PERMISSIONS_SEL.unsavedText}')?.innerText.trim() ?? '' : null,
          reqs: (window.__reqs ?? []).map(r => r.method + ' ' + String(r.url).replace(/^https?:\\/\\/[^/]+/, '') + ' ' + r.status),
        })`,
      )
      .catch((e: Error) => `(sin diagnóstico: ${e.message})`);
  }

  /** Nombre y descripción del formulario de Basic Information. */
  async basicInfo(): Promise<{ name: string; description: string }> {
    return evalJson(
      this.page,
      `{ name: document.querySelector('${ROLE_DETAIL_SEL.name}')?.value ?? '',
         description: document.querySelector('${ROLE_DETAIL_SEL.description}')?.value ?? '' }`,
    );
  }

  /** Pulsa una pestaña sin esperar el resultado (con cambios sin guardar puede abrir el modal de salida). */
  async clickTab(key: RoleTab): Promise<void> {
    const sel = ROLE_DETAIL_SEL.tab(key);
    await waitUntilClickable(this.page, sel);
    await this.page.find(sel).click();
  }

  /** Abre "Select Permissions" y espera a que el workspace termine de cargar. */
  async openPermissions(): Promise<PermissionWorkspace> {
    await this.clickTab('select-permissions');
    const ws = new PermissionWorkspace(this.page);
    await ws.waitForLoaded();
    return ws;
  }

  /**
   * Abre una pestaña de asignación (Select Domains / Categories / Users) y espera a su tabla. Si ya está activa (la app
   * recuerda la pestaña al recargar) no la pulsa: en QA Regression (2026-12-15), pulsar "Select Users" ya activa mientras
   * sus datos cargan dispara un bucle de peticiones `GET /roles/{id}/users` + `GET /users/` que no termina.
   */
  async openAssignments(kind: AssignmentTabKind): Promise<RoleAssignmentTab> {
    const active = await this.page.evaluate<boolean>(`!!document.querySelector('${ROLE_DETAIL_SEL.tab(ASSIGNMENT_TAB[kind])}.active')`);
    if (!active) await this.clickTab(ASSIGNMENT_TAB[kind]);
    const tab = new RoleAssignmentTab(this.page, kind);
    await tab.waitForLoaded();
    return tab;
  }

  // ── Basic Information: Update / Delete ─────────────────────────────────────────

  /** Rellena los campos de Basic Information indicados. */
  async fillBasicInfo(data: Partial<RoleBasicInfo>): Promise<void> {
    if (data.name !== undefined) await this.page.find(ROLE_DETAIL_SEL.name).fill(data.name);
    if (data.description !== undefined) await this.page.find(ROLE_DETAIL_SEL.description).fill(data.description);
  }

  /** Texto de los botones del formulario (Update, Delete, Cancel). */
  async formButtons(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${CONTENT} form button')].map(b => b.innerText.trim()).filter(Boolean)`);
  }

  /** Pulsa "Update" cuando se habilita. No espera al resultado (el caso espera el PUT y el toast). */
  async update(): Promise<void> {
    await submitWhenEnabled(this.page, '"Update" del rol');
  }

  /** Pulsa "Delete". En QA Regression borra sin pedir confirmación y vuelve al listado. */
  async delete(): Promise<void> {
    await waitUntilClickable(this.page, ROLE_DETAIL_SEL.delete);
    await this.page.find(ROLE_DETAIL_SEL.delete).click();
  }
}

// ── Pestañas de asignación ───────────────────────────────────────────────────────

/**
 * Pestaña "Select Domains", "Select Categories" o "Select Users" del detalle del rol: tabla (react-data-table)
 * con un checkbox "Select" por fila cuyo `id` es el del dominio, categoría o usuario. Cada clic guarda al
 * momento (ver la cabecera del archivo); no hay botón de guardar.
 */
export class RoleAssignmentTab {
  static readonly SEL = ROLE_ASSIGNMENT_SEL;

  constructor(
    private readonly page: Page,
    readonly kind: AssignmentTabKind,
  ) {}

  /**
   * Sin GET pendiente de la tabla (`listApi`) ni de las asignaciones del rol / categorías (si la página registra sus
   * peticiones). Otras lecturas de la app (perfil, notificaciones…) no cuentan.
   */
  private get idle(): string {
    return `!(window.__reqs ?? []).some(r => r.method === 'GET' && r.status === 0 &&
      (r.url.includes(${JSON.stringify(this.listApi)}) || r.url.includes('/api/v1/category-menus') ||
       (r.url.includes('/api/v1/roles/') && (r.url.includes('/domains') || r.url.includes('/users')))))`;
  }

  /** Espera a que no quede ninguna lectura de la pestaña pendiente; si vence, lista las pendientes. */
  private async waitForIdle(timeout = 20_000): Promise<void> {
    await waitUntil(this.page, this.idle, timeout).catch(async () => {
      const pending = await evalJson<string[]>(
        this.page,
        `(window.__reqs ?? []).filter(r => r.status === 0).map(r => r.method + ' ' + r.url + ' | perf: ' +
          JSON.stringify(performance.getEntriesByType('resource').filter(e => e.name.endsWith(r.url)).map(e => [Math.round(e.startTime), Math.round(e.duration), e.responseStatus])))`,
      ).catch(() => []);
      throw new Error(`La pestaña ${this.kind} sigue con lecturas pendientes:\n${pending.join('\n')}`);
    });
  }

  /** Espera a la tabla de la pestaña (pestaña activa, filas y sin peticiones de lectura pendientes). */
  async waitForLoaded(): Promise<void> {
    await waitUntil(
      this.page,
      `document.querySelector('${ROLE_DETAIL_SEL.tab(ASSIGNMENT_TAB[this.kind])}')?.classList.contains('active') &&
       document.querySelector('${ROLE_ASSIGNMENT_SEL.row}')`,
      20_000,
    );
    await this.waitForIdle();
    await this.page.wait(500);
  }

  /** Fragmento de la URL del GET que carga la tabla. */
  get listApi(): string {
    return ASSIGNMENT_LIST_API[this.kind];
  }

  /** Títulos de las columnas (sin los indicadores de orden ▲▼). */
  async columnHeaders(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${ROLE_ASSIGNMENT_SEL.headerCol}')].map(c => c.innerText.replace(/[▲▼]/g, '').trim())`);
  }

  /** Filas visibles con su estado de selección. */
  async rows(): Promise<AssignmentRow[]> {
    return evalJson<AssignmentRow[]>(
      this.page,
      `[...document.querySelectorAll('${ROLE_ASSIGNMENT_SEL.row}')].map(r => ({
        id: r.querySelector('input[type="checkbox"]')?.id || r.id.replace(/^row-/, ''),
        name: r.querySelector('[role=cell], [role=gridcell]')?.innerText.trim() ?? '',
        checked: !!r.querySelector('input[type="checkbox"]')?.checked,
      }))`,
    );
  }

  async hasRow(id: string): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('${ROLE_ASSIGNMENT_SEL.checkbox(id)}')`);
  }

  /** ¿Está marcado el checkbox de la fila? Falla si la fila no está visible. */
  async isChecked(id: string): Promise<boolean> {
    const checked = await this.page.evaluate<boolean | null>(`document.querySelector('${ROLE_ASSIGNMENT_SEL.checkbox(id)}')?.checked ?? null`);
    if (checked === null) throw new Error(`No se encontró la fila ${id} en la pestaña ${this.kind}`);
    return checked;
  }

  /**
   * Espera a que el checkbox de la fila quede en `expected` (p. ej. tras recargar, cuando las asignaciones se
   * leen después de pintar la tabla). Si vence, devuelve el último valor leído.
   */
  async isCheckedEventually(id: string, expected: boolean, timeout = 10_000): Promise<boolean> {
    await waitUntil(this.page, `document.querySelector('${ROLE_ASSIGNMENT_SEL.checkbox(id)}')?.checked === ${expected}`, timeout).catch(() => undefined);
    return this.isChecked(id);
  }

  /**
   * Marca o desmarca la fila con un clic real en su checkbox y espera a que cambie de estado. No hace nada si ya
   * está en ese estado (un clic de más revertiría la asignación). No espera a la petición de guardado: el caso
   * la espera (PUT/POST al marcar, DELETE al desmarcar).
   */
  async setChecked(id: string, value: boolean): Promise<void> {
    if ((await this.isChecked(id)) === value) return;
    const sel = ROLE_ASSIGNMENT_SEL.checkbox(id);
    await waitUntilClickable(this.page, sel);
    await this.page.find(sel).click();
    await waitUntil(this.page, `document.querySelector('${sel}')?.checked === ${value}`).catch(() => {
      throw new Error(`El checkbox de ${id} (pestaña ${this.kind}) no cambió a ${value}`);
    });
  }

  /**
   * Filtra la tabla con el drawer "Filters" de la pestaña (operador por defecto "Equals to") y espera a que se recargue.
   * Campos verificados en QA Regression (2026-12-18): Select Domains → "Domain Name" (input `name`) y "Domain
   * Description"; Select Users → "First Name", "Last Name" y "Email" (input `email`). El filtro viaja en el GET de la
   * tabla (`key=<campo>&operator=eq&value=<valor>`) y queda como chip sobre ella ("Domain Name Equals to: Multiplied").
   */
  async filterBy(field: string, input: string, value: string): Promise<void> {
    const drawer = new FilterDrawer(this.page);
    await drawer.addCondition({ field, value, input: { name: input } });
    await drawer.apply();
    await waitUntil(this.page, `(document.querySelector('${FILTER_SEL.activeFilters}')?.innerText ?? '').includes(${JSON.stringify(value)})`);
    await this.waitForIdle();
    await this.page.wait(500);
  }

  /** Texto de los chips de filtros activos ('' si no hay). */
  async activeFilters(): Promise<string> {
    return new FilterDrawer(this.page).getActiveFilters();
  }

  /** Quita el filtro activo con el botón de su chip y espera a que la tabla se recargue sin él. */
  async removeFilter(): Promise<void> {
    await new FilterDrawer(this.page).removeActiveFilter();
    await waitUntil(this.page, `!(document.querySelector('${FILTER_SEL.activeFilters}')?.innerText ?? '').trim()`);
    await this.waitForIdle();
    await this.page.wait(500);
  }

  /** Rango del pie de paginación ("1-10 of 12"), '' si la pestaña no lo muestra. */
  async paginationRange(): Promise<string> {
    return this.page.evaluate<string>(`(document.querySelector('${PANE}')?.innerText.match(/\\d+-\\d+ of \\d+/) ?? [''])[0]`);
  }

  /** Muestra el mayor número de filas por página de la pestaña (si tiene "Rows per page"). */
  async showMaxRows(): Promise<void> {
    const options = await evalJson<string[]>(this.page, `[...document.querySelectorAll('${ROLE_ASSIGNMENT_SEL.pagSelect} option')].map(o => o.value)`);
    if (options.length === 0) return;
    const max = options.reduce((a, c) => (Number(c) > Number(a) ? c : a));
    if ((await this.page.evaluate<string>(`document.querySelector('${ROLE_ASSIGNMENT_SEL.pagSelect}')?.value ?? ''`)) === max) return;
    await this.page.find(ROLE_ASSIGNMENT_SEL.pagSelect).selectOption(max);
    await waitUntil(this.page, `document.querySelector('${ROLE_ASSIGNMENT_SEL.pagSelect}')?.value === '${max}'`);
    await this.waitForIdle();
    await this.page.wait(500);
  }
}

// ── Workspace de permisos ────────────────────────────────────────────────────────

const SECTIONS_STATE = `[...document.querySelectorAll('${PERMISSIONS_SEL.section}')].map(s => ({
  label: s.querySelector('${PERMISSIONS_SEL.sectionLabel}')?.innerText.trim() ?? '',
  expanded: s.classList.contains('permission-matrix__section--expanded'),
  actions: [...s.querySelectorAll('${PERMISSIONS_SEL.sectionAction}')].map(b => b.innerText.trim()),
  rows: [...s.querySelectorAll('${ROW}')].map(r => ({
    name: r.cells[0].innerText.trim(),
    values: [...r.querySelectorAll('${PERMISSIONS_SEL.toggle}')].map(i => i.checked),
  })),
}))`;

/** Firma del estado visible (filas, toggles, estado vacío y pie): sirve para esperar a que la UI se estabilice. */
const SIGNATURE = `JSON.stringify([${SECTIONS_STATE}, !!document.querySelector('${PERMISSIONS_SEL.emptyState}'),
  document.querySelector('${PERMISSIONS_SEL.footer}')?.innerText ?? ''])`;

const sectionExpr = (label: string) =>
  `[...document.querySelectorAll('${PERMISSIONS_SEL.section}')].find(s => s.querySelector('${PERMISSIONS_SEL.sectionLabel}')?.innerText.trim() === ${JSON.stringify(label)})`;

export class PermissionWorkspace {
  static readonly SEL = PERMISSIONS_SEL;

  constructor(private readonly page: Page) {}

  /** Espera a que el workspace termine de cargar (no ocupado y con filas renderizadas). */
  async waitForLoaded(timeout = 30_000): Promise<void> {
    await waitUntil(this.page, `document.querySelector('${PERMISSIONS_SEL.ready}') && document.querySelector('${PERMISSIONS_SEL.row}')`, timeout);
    await this.settle();
  }

  /**
   * Espera a que el estado visible deje de cambiar (tres lecturas iguales seguidas, ≈450 ms). La búsqueda,
   * el filtro y los botones aplican los cambios en el cliente, sin petición de red que esperar.
   */
  async settle(timeout = 10_000): Promise<void> {
    const end = Date.now() + timeout;
    let last = '';
    let stable = 0;
    while (Date.now() < end) {
      const now = await this.page.evaluate<string>(SIGNATURE);
      stable = now === last ? stable + 1 : 0;
      if (stable >= 2) return;
      last = now;
      await this.page.wait(150);
    }
  }

  // ── Barra de herramientas ──────────────────────────────────────────────────────

  async toolbar(): Promise<ToolbarState> {
    return evalJson<ToolbarState>(
      this.page,
      `(() => { const s = document.querySelector('${PERMISSIONS_SEL.search}'); const t = document.querySelector('${PERMISSIONS_SEL.typeSelect}');
        return { searchPlaceholder: s?.placeholder ?? '', searchType: s?.type ?? '', typeLabel: t?.getAttribute('aria-label') ?? '',
          typeOptions: [...(t?.options ?? [])].filter(o => o.value).map(o => ({ value: o.value, label: o.text.trim() })),
          globalActions: [...document.querySelectorAll('${PERMISSIONS_SEL.globalAction}')].map(b => b.innerText.trim()) }; })()`,
    );
  }

  /** Escribe en la búsqueda (filtra al escribir, sin Enter) y espera a que la matriz se estabilice. */
  async search(text: string): Promise<void> {
    await this.page.find(PERMISSIONS_SEL.search).fill(text);
    await this.settle();
  }

  /** Borra el texto de la búsqueda. */
  async clearSearch(): Promise<void> {
    await this.page.find(PERMISSIONS_SEL.search).clear();
    await this.settle();
  }

  async searchValue(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${PERMISSIONS_SEL.search}')?.value ?? ''`);
  }

  /** Elige una opción del filtro Type ('' = opción por defecto "Type", sin filtro). */
  async filterByType(type: EntityTypeFilter): Promise<void> {
    await this.page.find(PERMISSIONS_SEL.typeSelect).selectOption(type);
    await this.settle();
  }

  async typeValue(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${PERMISSIONS_SEL.typeSelect}')?.value ?? ''`);
  }

  /** Pulsa "Grant System Access", "Remove All Permissions" o "Full Data Access". */
  async clickGlobalAction(action: GlobalAction): Promise<void> {
    await clickElement(
      this.page,
      `[...document.querySelectorAll('${PERMISSIONS_SEL.globalAction}')].find(b => b.innerText.trim() === ${JSON.stringify(action)})`,
      `el botón "${action}"`,
    );
    await this.settle();
  }

  // ── Matriz ─────────────────────────────────────────────────────────────────────

  /** Encabezados de la tabla ("Entities" + columnas de permisos). */
  async columnHeaders(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${PERMISSIONS_SEL.headCell}')].map(c => c.innerText.trim())`);
  }

  /** Estado de todas las secciones renderizadas (con sus filas y toggles). */
  async sections(): Promise<PermissionSectionState[]> {
    return evalJson<PermissionSectionState[]>(this.page, SECTIONS_STATE);
  }

  async section(label: string): Promise<PermissionSectionState | undefined> {
    return (await this.sections()).find((s) => s.label === label);
  }

  /** Nombres de las filas visibles, en orden. */
  async rowNames(): Promise<string[]> {
    return (await this.sections()).flatMap((s) => s.rows.map((r) => r.name));
  }

  /** Número de toggles activados en las filas renderizadas. */
  async checkedCount(): Promise<number> {
    return this.page.evaluate<number>(`document.querySelectorAll('${PERMISSIONS_SEL.row} ${PERMISSIONS_SEL.toggle}:checked').length`);
  }

  /** Mensaje de "sin resultados", o null si la matriz tiene filas. */
  async emptyState(): Promise<EmptyState | null> {
    return evalJson<EmptyState | null>(
      this.page,
      `document.querySelector('${PERMISSIONS_SEL.emptyState}') ? {
        title: document.querySelector('${PERMISSIONS_SEL.emptyTitle}')?.innerText.trim() ?? '',
        description: document.querySelector('${PERMISSIONS_SEL.emptyDescription}')?.innerText.trim() ?? '' } : null`,
    );
  }

  /** Colapsa o expande una sección con el botón de su cabecera. */
  async toggleSection(label: string): Promise<void> {
    await clickElement(this.page, `${sectionExpr(label)}?.querySelector('${PERMISSIONS_SEL.sectionToggle}')`, `la sección "${label}"`);
    await this.settle();
  }

  /** Pulsa "Assign All" o "Revoke All" de una sección. */
  async clickSectionAction(label: string, action: SectionAction): Promise<void> {
    await clickElement(
      this.page,
      `[...(${sectionExpr(label)}?.querySelectorAll('${PERMISSIONS_SEL.sectionAction}') ?? [])].find(b => b.innerText.trim() === ${JSON.stringify(action)})`,
      `"${action}" en la sección "${label}"`,
    );
    await this.settle();
  }

  private toggleExpr(section: string, row: string, action: PermissionAction): string {
    const col = PERMISSION_ACTIONS.indexOf(action) + 1;
    return `[...(${sectionExpr(section)}?.querySelectorAll('${ROW}') ?? [])].find(r => r.cells[0].innerText.trim() === ${JSON.stringify(row)})?.cells[${col}]?.querySelector('${PERMISSIONS_SEL.toggle}')`;
  }

  /**
   * Pulsa el toggle de un permiso (sección › fila › columna) y espera a que cambie de estado.
   *
   * Reintenta el clic una vez si el estado no cambió (patrón de `clickUntil` en reportDom.ts). En CI (TC1503) el
   * toggle no llegó a cambiar en 15 s, probablemente por un clic perdido durante un re-render o por la recarga de
   * permisos posterior a un guardado. Antes del segundo clic se espera a que la matriz se estabilice y se vuelve a
   * leer el estado, para no deshacer un primer clic que llegó tarde.
   */
  async togglePermission(section: string, row: string, action: PermissionAction): Promise<boolean> {
    const description = `el toggle ${section} › ${row} › ${action}`;
    const target = !(await this.isChecked(section, row, action));
    const done = `(${this.toggleExpr(section, row, action)})?.checked === ${target}`;
    for (let attempt = 1; ; attempt++) {
      await clickElement(this.page, this.toggleExpr(section, row, action), description);
      const ok = await waitUntil(this.page, done, 7_500).then(
        () => true,
        () => false,
      );
      if (!ok) await this.settle();
      if (ok || (await this.isChecked(section, row, action)) === target) break;
      if (attempt >= 2) throw new Error(`${description}: el clic no surtió efecto tras ${attempt} intentos (sigue en ${!target})`);
      console.warn(`[roles] ${description} no cambió tras el clic; se reintenta`);
    }
    await this.settle();
    return target;
  }

  async isChecked(section: string, row: string, action: PermissionAction): Promise<boolean> {
    const checked = await this.page.evaluate<boolean | null>(`(${this.toggleExpr(section, row, action)})?.checked ?? null`);
    if (checked === null) throw new Error(`No existe el toggle ${section} › ${row} › ${action}`);
    return checked;
  }

  // ── Pie: Save Changes / Cancel ─────────────────────────────────────────────────

  async footer(): Promise<FooterState> {
    return evalJson<FooterState>(
      this.page,
      `{ unsaved: document.querySelector('${PERMISSIONS_SEL.unsavedBadge}') ? document.querySelector('${PERMISSIONS_SEL.unsavedText}')?.innerText.trim() ?? '' : null,
         buttons: [...document.querySelectorAll('${PERMISSIONS_SEL.footerButton}')].map(b => b.innerText.trim()),
         saveEnabled: !document.querySelector('${PERMISSIONS_SEL.save}')?.disabled,
         cancelEnabled: !document.querySelector('${PERMISSIONS_SEL.cancel}')?.disabled }`,
    );
  }

  /** Pulsa "Save Changes" (no espera: el caso espera la petición y el toast). */
  async save(): Promise<void> {
    await waitUntil(this.page, `!document.querySelector('${PERMISSIONS_SEL.save}')?.disabled`);
    await waitUntilClickable(this.page, PERMISSIONS_SEL.save);
    await this.page.find(PERMISSIONS_SEL.save).click();
  }

  /**
   * Guarda los permisos de un rol SIN dominios: pulsa "Save Changes", comprueba el título del modal
   * "No domain assigned to this role" y pulsa "Save without domain". Falla si el modal no aparece o es otro.
   * No espera la petición ni el toast (igual que `save`).
   */
  async saveWithoutDomain(): Promise<void> {
    const modal = new ConfirmModal(this.page);
    await this.save();
    await modal.waitForVisible({ ready: MODAL_SEL.title });
    const title = (await modal.title()).trim();
    if (title !== NO_DOMAIN_MODAL.title) {
      throw new Error(`Se esperaba el modal "${NO_DOMAIN_MODAL.title}" y se abrió "${title}"`);
    }
    await clickElement(
      this.page,
      `[...document.querySelectorAll('${MODAL_SEL.footer} button')].find(b => b.innerText.trim() === ${JSON.stringify(NO_DOMAIN_MODAL.saveWithoutDomain)})`,
      `"${NO_DOMAIN_MODAL.saveWithoutDomain}" en el modal "${title}"`,
    );
    await modal.waitForClosed();
  }

  /** Espera a que termine el guardado: botón no ocupado y sin cambios pendientes. */
  async waitForSaved(timeout = 20_000): Promise<void> {
    await waitUntil(
      this.page,
      `document.querySelector('${PERMISSIONS_SEL.save}')?.getAttribute('aria-busy') === 'false' && !document.querySelector('${PERMISSIONS_SEL.unsavedBadge}')`,
      timeout,
    );
    await this.settle();
  }

  /** Pulsa "Cancel" (descarta los cambios sin guardar) y espera a que desaparezca el indicador. */
  async cancel(): Promise<void> {
    await waitUntilClickable(this.page, PERMISSIONS_SEL.cancel);
    await this.page.find(PERMISSIONS_SEL.cancel).click();
    await waitUntil(this.page, `!document.querySelector('${PERMISSIONS_SEL.unsavedBadge}')`);
    await this.settle();
  }
}
