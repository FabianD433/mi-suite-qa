/**
 * DatAscend (qa2) – Settings › Roles › Select Permissions
 * Casos de origen: docs/qa-touch/roles/TestCases_09-12-26-15_26_23.csv (módulo "Roles": TC1499–TC1503, TC1600).
 *
 * Aislamiento: los casos dicen "abrir un rol existente"; para no modificar nunca roles del sistema
 * (Administrator, Default role, QA, Anonymous…) cada bloque trabaja sobre su propio rol temporal
 * `qa_e2e_role_<caso>_<timestamp>`, creado por API en `beforeAll` y borrado en su `afterAll` (try/finally).
 * El `afterAll` global, desde una página nueva (la del caso puede haber quedado bloqueada por un diálogo),
 * borra además cualquier rol `qa_e2e_role_*` que haya quedado y compara los roles existentes (datos y
 * permisos) con la foto tomada al empezar: si alguno cambió, la suite falla.
 * El listado (TC1499, @smoke) es de solo lectura: no crea ni modifica datos.
 *
 * Diferencias entre el CSV y qa2 (verificadas en la app el 2026-12-09):
 *  - TC1499: la sección de permisos del Configurator se llama "General Configurator Specific Permissions" y
 *    contiene "Workflow", "Role" y "Custom queries" (Reports), como espera el CSV. Hasta diciembre de 2026
 *    "Workflow" y "Role" aparecían en "System Entities"; cambio intencionado, confirmado el 2026-12-23.
 *  - TC1499: la nueva UI añade la pestaña "Quick Access" al detalle del rol y la acción global
 *    "Enable Minimum Permissions" (intencionado, confirmado el 2026-12-23).
 *  - TC1499: las secciones reales son Basic Access, Internal Entities, "External Entities from source <origen>"
 *    (una por origen externo), General Configurator Specific Permissions y System Entities (el CSV cita como
 *    ejemplo "Core Access, Document Management, System Logs").
 *  - TC1500: la búsqueda compara por PREFIJO del nombre: "Rol" muestra "Role", "Role domain"… pero no
 *    "User role" ni "Page role". El CSV solo dice "rows whose names match the keyword".
 *  - TC1502: "Grant System Access" activa todos los toggles, también los de entidades internas y externas;
 *    "Full Data Access" activa solo las entidades internas y externas.
 *  - TC1502/TC1503: el toast de guardado es "Succesfully updated permissions." (sic).
 *  - TC1502/TC1503/TC1600: los roles temporales no tienen dominio, así que "Save Changes" abre el modal
 *    "No domain assigned to this role"; los casos continúan con "Save without domain" (visto el 2026-12-23).
 *  - TC1600: la navegación "Settings → Roles" se hace por el menú superior de la cabecera. El aviso nativo al
 *    recargar es el diálogo `beforeunload` del navegador (se captura con Vibium y se descarta).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evalJson, startBrowser, waitForStableLocation, waitUntil, type Browser, type Page } from '../support/datascend';
import { AppShell, SHELL_SEL } from '../support/pages/AppShell';
import { ConfirmModal } from '../support/pages/ConfirmModal';
import {
  PERMISSION_ACTIONS,
  RoleDetailPage,
  RolesPage,
  clickHeaderNav,
  type PermissionSectionState,
  type PermissionWorkspace,
} from '../support/pages/RolesPage';
import { api, loggedInPage as sessionPage } from '../support/session';

/** Prefijo de todos los roles que crea la suite (la limpieza borra cualquier rol con este prefijo). */
const TEMP_PREFIX = 'qa_e2e_role_';
const PAGE_SIZE = 10;

/** Textos de la UI (en). */
const T = {
  rolesTitle: 'Roles',
  addRole: 'Add Role',
  roleTabs: ['Basic Information', 'Select Permissions', 'Select Domains', 'Select Categories', 'Select Users', 'Quick Access'],
  searchPlaceholder: 'Search entities',
  typeOptions: [
    { value: 'system', label: 'System' },
    { value: 'internal', label: 'Internal' },
    { value: 'external', label: 'External' },
  ],
  globalActions: ['Enable Minimum Permissions', 'Grant System Access', 'Remove All Permissions', 'Full Data Access'],
  sectionActions: ['Assign All', 'Revoke All'],
  footerButtons: ['Cancel', 'Save Changes'],
  unsaved: 'Unsaved changes',
  emptyTitle: 'No matching permissions',
  emptyDescription: 'Try a different search term or permission type.',
  saved: 'Succesfully updated permissions.',
  leaveTitle: 'Unsaved changes',
  leaveBody: 'You have unsaved changes. Are you sure you want to leave? Your progress will be lost.',
  leave: 'Leave',
  stay: 'Stay',
};

/** Etiquetas de las secciones del workspace en qa2. */
const S = {
  basic: 'Basic Access',
  internal: 'Internal Entities',
  externalPrefix: 'External Entities from source ',
  configurator: 'General Configurator Specific Permissions',
  system: 'System Entities',
};
const SYSTEM_SECTIONS = [S.basic, S.configurator, S.system];
const isExternal = (label: string) => label.startsWith(S.externalPrefix);
const isDataSection = (label: string) => label === S.internal || isExternal(label);

interface ApiRole {
  id: string;
  item: string;
  description: string;
  isAdmin: boolean;
  isAnonymous: boolean | null;
  dashboardCustomQuery: string | null;
}
interface ApiPermission {
  actionItem: string;
  objectItem: string;
  active: boolean;
  allowed: boolean;
}
interface ApiCatalogItem {
  id: string;
  item: string;
}
interface Req {
  method: string;
  url: string;
  status: number;
  body: string | null;
  /** Respuesta (solo escrituras por XHR, truncada). */
  resp?: string;
}
interface TempRole {
  id: string;
  name: string;
}

/**
 * Registra las peticiones a /api/ (XHR y fetch) con status y cuerpo, y todos los toasts que se muestran,
 * aunque se cierren solos antes de que el test los lea.
 */
const TRACK = `(() => {
  if (window.__rolesTrack) return;
  window.__rolesTrack = true;
  window.__reqs = [];
  window.__toasts = [];
  const skip = (u) => !u.includes('/api/') || /notifications|ai-assistant/.test(u);
  const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u, ...r) { this.__m = String(m).toUpperCase(); this.__u = String(u); return open.call(this, m, u, ...r); };
  XMLHttpRequest.prototype.send = function (body) {
    if (!skip(this.__u)) {
      const rec = { method: this.__m, url: this.__u.replace(location.origin, ''), status: 0, body: typeof body === 'string' ? body : null };
      window.__reqs.push(rec);
      this.addEventListener('loadend', () => {
        rec.status = this.status;
        // Respuesta de las escrituras (diagnóstico cuando el guardado falla).
        if (rec.method !== 'GET') { try { rec.resp = String(this.responseText ?? '').slice(0, 500); } catch {} }
      });
    }
    return send.call(this, body);
  };
  const f = window.fetch;
  window.fetch = async (input, init = {}) => {
    const url = String(input?.url ?? input);
    if (skip(url)) return f(input, init);
    const rec = { method: String(init.method || input?.method || 'GET').toUpperCase(), url: url.replace(location.origin, ''), status: 0,
      body: typeof init.body === 'string' ? init.body : null };
    window.__reqs.push(rec);
    const r = await f(input, init);
    rec.status = r.status;
    return r;
  };
  new MutationObserver(() => {
    for (const t of document.querySelectorAll('.Toastify__toast')) {
      const text = t.innerText.trim();
      if (text && t.__seen !== text) { t.__seen = text; window.__toasts.push(text); }
    }
  }).observe(document, { subtree: true, childList: true, characterData: true });
})();`;

let b: Browser;
/** Roles temporales creados por la suite (se borran aunque algún test falle). */
const tempRoles = new Map<string, TempRole>();
/** Foto de los roles existentes (datos + permisos) al empezar: no deben cambiar. */
let baseline: Record<string, unknown> = {};

beforeAll(async () => {
  b = await startBrowser();
  const page = await adminPage();
  // Restos de una ejecución abortada (p. ej. proceso cancelado antes del afterAll).
  await cleanupTempRoles(page);
  baseline = await existingRolesSnapshot(page);
});

afterAll(async () => {
  if (!b) return;
  try {
    const page = await adminPage();
    await cleanupTempRoles(page);
    const after = await existingRolesSnapshot(page);
    if (JSON.stringify(after) !== JSON.stringify(baseline)) {
      throw new Error(`Los roles existentes cambiaron durante la suite.\nAntes: ${JSON.stringify(baseline)}\nDespués: ${JSON.stringify(after)}`);
    }
  } finally {
    await b.stop();
  }
});

// ────────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────────

/**
 * Página aislada con sesión iniciada, dominio seleccionado y registro de peticiones/toasts (TRACK).
 * Vibium falla de forma intermitente al abrir un contexto nuevo contra qa2 ("Cannot find context with
 * specified id"); como de esta página depende la limpieza, se reintenta hasta 3 veces.
 */
async function adminPage(): Promise<Page> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await sessionPage(b, { initScript: TRACK });
    } catch (e) {
      if (attempt >= 3) throw e;
      console.warn(`[roles] login fallido (intento ${attempt}/3): ${(e as Error).message}`);
    }
  }
}

async function apiRoles(page: Page): Promise<ApiRole[]> {
  const r = await api<{ data: ApiRole[] }>(page, 'GET', '/api/v1/roles/?page=1&limit=100');
  expect(r.status).toBe(200);
  return r.json.data;
}

/** Permisos activos y permitidos del rol, como `Acción:objeto` ordenados. */
async function grantedPermissions(page: Page, roleId: string): Promise<string[]> {
  const r = await api<{ data: ApiPermission[] }>(page, 'GET', `/api/v1/permissions/all/${roleId}`);
  expect(r.status).toBe(200);
  return r.json.data
    .filter((p) => p.active && p.allowed)
    .map((p) => `${p.actionItem}:${p.objectItem}`)
    .sort();
}

/** Datos y permisos de todos los roles que no son temporales de la suite. */
async function existingRolesSnapshot(page: Page): Promise<Record<string, unknown>> {
  const snapshot: Record<string, unknown> = {};
  for (const role of await apiRoles(page)) {
    if (role.item.startsWith(TEMP_PREFIX)) continue;
    const { id, item, description, isAdmin, isAnonymous, dashboardCustomQuery } = role;
    snapshot[id] = { item, description, isAdmin, isAnonymous, dashboardCustomQuery, permissions: await grantedPermissions(page, id) };
  }
  return snapshot;
}

/** Crea un rol temporal `qa_e2e_role_<label>_<ts>` por API y lo registra para la limpieza. */
async function createTempRole(page: Page, label: string): Promise<TempRole> {
  const name = `${TEMP_PREFIX}${label}_${Date.now()}`;
  const r = await api<{ data: { id: string; item: string }[] }>(page, 'POST', '/api/v1/roles/', {
    item: name,
    description: `QA E2E temporary role (${label})`,
    dashboardCustomQuery: '',
  });
  expect(r.status, `creación del rol temporal ${name}`).toBe(201);
  const role = { id: r.json.data[0].id, name };
  tempRoles.set(role.id, role);
  return role;
}

/** Borra un rol temporal (nunca uno sin el prefijo de la suite). 404 = ya no existía. */
async function deleteTempRole(page: Page, role: TempRole): Promise<void> {
  if (!role.name.startsWith(TEMP_PREFIX)) throw new Error(`Se intentó borrar un rol que no es temporal: ${role.name}`);
  const r = await api(page, 'DELETE', `/api/v1/roles/${role.id}`);
  if (r.status !== 204 && r.status !== 404) throw new Error(`No se pudo borrar ${role.name}: HTTP ${r.status}`);
  tempRoles.delete(role.id);
}

/** Borra los roles registrados y, como red de seguridad, cualquier rol con el prefijo temporal. */
async function cleanupTempRoles(page: Page): Promise<void> {
  for (const role of [...tempRoles.values()]) await deleteTempRole(page, role);
  for (const role of (await apiRoles(page)).filter((r) => r.item.startsWith(TEMP_PREFIX))) {
    await deleteTempRole(page, { id: role.id, name: role.item });
  }
}

/** Concede por API un permiso al rol temporal (precondición determinista de algunos casos). */
async function seedPermission(page: Page, roleId: string, action: string, object: string): Promise<void> {
  const [actions, objects] = await Promise.all([
    api<{ data: ApiCatalogItem[] }>(page, 'GET', '/api/v1/roles/actions'),
    api<{ data: ApiCatalogItem[] }>(page, 'GET', '/api/v1/roles/objects'),
  ]);
  const actionId = actions.json.data.find((a) => a.item === action)?.id;
  const objectId = objects.json.data.find((o) => o.item === object)?.id;
  expect({ actionId, objectId }, `catálogo: ${action} / ${object}`).toEqual({ actionId: expect.any(String), objectId: expect.any(String) });
  const r = await api(page, 'POST', `/api/v1/data-studio/${roleId}/permission`, {
    permissions: [{ actionId, objectId, active: true, allowed: true }],
  });
  expect(r.status).toBe(200);
}

/**
 * Bloque de un caso con su propio rol temporal: lo crea en `beforeAll` y lo borra en `afterAll` (también si
 * algún test falla). `seed` permite concederle permisos antes de empezar.
 */
function useTempRole(label: string, seed?: (page: Page, role: TempRole) => Promise<void>) {
  const ctx = {} as { page: Page; role: TempRole };
  beforeAll(async () => {
    ctx.page = await adminPage();
    ctx.role = await createTempRole(ctx.page, label);
    if (seed) await seed(ctx.page, ctx.role);
  });
  afterAll(async () => {
    if (!ctx.role) return;
    // Página nueva: la del caso puede estar bloqueada (diálogo beforeunload) o en otra pantalla. Si aun así
    // falla, el afterAll global vuelve a barrer los roles con el prefijo temporal.
    await deleteTempRole(await adminPage(), ctx.role);
  });
  return ctx;
}

/** Listado → clic en el rol → pestaña "Select Permissions", como el usuario. */
async function openPermissions(page: Page, role: TempRole): Promise<{ detail: RoleDetailPage; ws: PermissionWorkspace }> {
  const list = new RolesPage(page);
  await list.goto();
  const detail = await list.openRole(role.id);
  const ws = await detail.openPermissions();
  return { detail, ws };
}

const reqs = (page: Page) => evalJson<Req[]>(page, 'window.__reqs ?? []');

async function waitForReq(page: Page, method: string, url: RegExp, timeout = 20_000): Promise<Req> {
  await waitUntil(page, `(window.__reqs ?? []).some(r => r.method === '${method}' && ${url}.test(r.url) && r.status > 0)`, timeout);
  return (await reqs(page)).filter((r) => r.method === method && url.test(r.url)).at(-1)!;
}

const resetTracking = (page: Page) =>
  page.evaluate(`window.__reqs = []; window.__toasts = []; document.querySelectorAll('${SHELL_SEL.toast}').forEach(t => t.remove())`);

/**
 * Garantiza que el documento actual registra peticiones y toasts. TRACK va como init script del contexto
 * (se ejecuta en cada documento, también tras una recarga), y es idempotente: si ya está activo no hace
 * nada. Se vuelve a evaluar por si una recarga dejó el documento sin él.
 */
const ensureTracking = (page: Page) => page.evaluate(TRACK);

/**
 * Deja una marca en el documento actual y devuelve una función que indica si el documento se recargó desde
 * entonces (marca perdida o contexto destruido por la recarga).
 */
async function markDocument(page: Page): Promise<() => Promise<boolean>> {
  const token = `${Date.now()}-${Math.random()}`;
  await page.evaluate(`window.__rolesDocMark = '${token}'`);
  return () => page.evaluate<boolean>(`window.__rolesDocMark !== '${token}'`).catch(() => true);
}

const saveUrl = (roleId: string) => new RegExp(`/api/v1/data-studio/${roleId}/permission$`);

/** Toggles activados por sección. */
const checkedBySection = (sections: PermissionSectionState[]): Record<string, number> =>
  Object.fromEntries(sections.map((s) => [s.label, s.rows.reduce((n, r) => n + r.values.filter(Boolean).length, 0)]));

const allChecked = (s: PermissionSectionState | undefined) => !!s && s.rows.length > 0 && s.rows.every((r) => r.values.every(Boolean));

// ────────────────────────────────────────────────────────────────────────────────
// Casos
// ────────────────────────────────────────────────────────────────────────────────

describe('Settings › Roles › Select Permissions', () => {
  describe('TC1499 – Listado de Roles (solo lectura) @core', () => {
    let page: Page;

    beforeAll(async () => {
      page = await adminPage();
    });

    it('@smoke "Roles" en la cabecera abre el listado con título, "Add Role" y los roles del sistema', async () => {
      const list = new RolesPage(page);
      await list.openFromHeader();

      expect(await page.url()).toMatch(new RegExp(`${RolesPage.PATH}$`));
      expect(await list.title()).toBe(T.rolesTitle);
      expect(await list.addRoleText()).toBe(T.addRole);
      expect(await list.isHeaderLinkActive()).toBe(true);
      expect(await list.columnHeaders()).toEqual(['Name', 'Description', '']);

      // Misma página y orden que pide la UI (GET /api/v1/roles/?page=1&limit=10).
      const r = await api<{ data: ApiRole[] }>(page, 'GET', `/api/v1/roles/?page=1&limit=${PAGE_SIZE}`);
      expect(r.status).toBe(200);
      const rows = await list.rows();
      expect(rows.map((x) => ({ id: x.id, name: x.name }))).toEqual(r.json.data.map((x) => ({ id: x.id, name: x.item })));
    });
  });

  describe('TC1499 – El workspace de permisos muestra todos los elementos del mockup', () => {
    const ctx = useTempRole('tc1499');
    let detail: RoleDetailPage;
    let ws: PermissionWorkspace;

    it('al hacer clic en un rol se abre su detalle en la pestaña Basic Information', async () => {
      const list = new RolesPage(ctx.page);
      await list.goto();
      detail = await list.openRole(ctx.role.id);
      expect(await detail.activeTab()).toBe('Basic Information');
      expect(await detail.tabNames()).toEqual(T.roleTabs);
      expect((await detail.basicInfo()).name).toBe(ctx.role.name);
    });

    it('"Select Permissions" carga el workspace con búsqueda y filtro Type a la izquierda y las acciones globales', async () => {
      ws = await detail.openPermissions();
      expect(await detail.activeTab()).toBe('Select Permissions');
      expect(await ws.toolbar()).toEqual({
        searchPlaceholder: T.searchPlaceholder,
        searchType: 'search',
        typeLabel: 'Type',
        typeOptions: T.typeOptions,
        globalActions: T.globalActions,
      });
    });

    it('los permisos se agrupan en secciones colapsables, cada una con "Assign All" y "Revoke All"', async () => {
      const sections = await ws.sections();
      expect(sections.length).toBeGreaterThan(1);
      for (const s of sections) {
        expect(s, `sección ${s.label}`).toMatchObject({ expanded: true, actions: T.sectionActions });
        expect(s.rows.length, `filas de ${s.label}`).toBeGreaterThan(0);
      }

      // Colapsar oculta las filas de esa sección (y solo de esa); expandir las restaura.
      const [first, ...others] = sections;
      await ws.toggleSection(first.label);
      const collapsed = await ws.sections();
      expect(collapsed[0]).toMatchObject({ label: first.label, expanded: false, rows: [] });
      expect(collapsed.slice(1)).toEqual(others);

      await ws.toggleSection(first.label);
      expect(await ws.sections()).toEqual(sections);
    });

    it('la tabla tiene las columnas Get, Update, Create, Delete, Get Own, Update Own y Delete Own con un toggle por entidad', async () => {
      expect(await ws.columnHeaders()).toEqual(['Entities', ...PERMISSION_ACTIONS]);
      const rows = (await ws.sections()).flatMap((s) => s.rows);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.filter((r) => r.values.length !== PERMISSION_ACTIONS.length).map((r) => r.name)).toEqual([]);
      // Rol temporal recién creado: sin permisos.
      expect(await ws.checkedCount()).toBe(0);
    });

    it('al pie están "Save Changes" y "Cancel" (deshabilitados mientras no haya cambios)', async () => {
      expect(await ws.footer()).toEqual({ unsaved: null, buttons: T.footerButtons, saveEnabled: false, cancelEnabled: false });
    });

    it('la sección Basic Access contiene Entity, Entity layout y User', async () => {
      const basic = await ws.section(S.basic);
      expect(basic?.rows.map((r) => r.name)).toEqual(expect.arrayContaining(['Entity', 'Entity layout', 'User']));
    });

    it('hay una sección para Internal Entities y una por cada origen de datos externo', async () => {
      const labels = (await ws.sections()).map((s) => s.label);
      expect(labels).toContain(S.internal);

      // Orígenes externos con al menos una entidad externa activa (los que la UI agrupa).
      const [sources, entities] = await Promise.all([
        api<{ data: { id: string; name: string; external: boolean }[] }>(ctx.page, 'GET', '/api/v1/datasources/'),
        api<{ data: { type: string; datasource: string }[] }>(ctx.page, 'GET', '/api/v1/entities/?version=active'),
      ]);
      const used = new Set(entities.json.data.filter((e) => e.type === 'external').map((e) => e.datasource));
      const expected = sources.json.data.filter((d) => d.external && (used.has(d.id) || used.has(d.name))).map((d) => `${S.externalPrefix}${d.name}`);
      expect(expected.length).toBeGreaterThan(0);
      expect(labels.filter(isExternal).sort()).toEqual(expected.sort());
    });

    it('hay una sección de permisos específicos del Configurator (Workflow, Role y Custom queries / Reports)', async () => {
      const sections = await ws.sections();
      const configurator = sections.find((s) => s.label === S.configurator);
      expect(configurator?.rows.map((r) => r.name)).toEqual(expect.arrayContaining(['Workflow', 'Role', 'Custom queries']));
      const system = sections.find((s) => s.label === S.system);
      expect(system?.rows.map((r) => r.name).filter((n) => n === 'Workflow' || n === 'Role')).toEqual([]);
    });
  });

  describe('TC1500 – La búsqueda filtra los permisos en tiempo real en todas las secciones', () => {
    const ctx = useTempRole('tc1500');
    let ws: PermissionWorkspace;
    let all: PermissionSectionState[];
    let rol: string[];

    beforeAll(async () => {
      ({ ws } = await openPermissions(ctx.page, ctx.role));
      all = await ws.sections();
    });

    /** La búsqueda de qa2 compara por prefijo del nombre (sin distinguir mayúsculas). */
    const matches = (name: string, term: string) => name.toLowerCase().startsWith(term.toLowerCase());
    const matching = (term: string) => all.flatMap((s) => s.rows.map((r) => r.name)).filter((n) => matches(n, term));

    it('al escribir "Rol" se muestran solo las filas que coinciden, en todas las secciones a la vez', async () => {
      await ws.search('Rol');
      rol = await ws.rowNames();
      expect(rol.length).toBeGreaterThan(0);
      expect(rol).toEqual(matching('Rol'));
      // Solo quedan las secciones con coincidencias.
      const expectedSections = all.filter((s) => s.rows.some((r) => matches(r.name, 'Rol'))).map((s) => s.label);
      expect((await ws.sections()).map((s) => s.label)).toEqual(expectedSections);
      expect(await ws.emptyState()).toBeNull();
    });

    it('seguir escribiendo ("Role") acota aún más los resultados', async () => {
      await ws.search('Role');
      const role = await ws.rowNames();
      expect(role.length).toBeGreaterThan(0);
      expect(role).toEqual(matching('Role'));
      expect(role.every((n) => rol.includes(n))).toBe(true);
      expect(role.length).toBeLessThanOrEqual(rol.length);
    });

    it('al borrar la búsqueda se restauran todas las filas y secciones', async () => {
      await ws.clearSearch();
      expect(await ws.searchValue()).toBe('');
      expect(await ws.sections()).toEqual(all);
    });

    it('un término sin coincidencias ("zzzzz") no muestra filas y sí un aviso de "sin resultados"', async () => {
      await ws.search('zzzzz');
      expect(await ws.rowNames()).toEqual([]);
      expect(await ws.emptyState()).toEqual({ title: T.emptyTitle, description: T.emptyDescription });
      await ws.clearSearch();
      expect(await ws.sections()).toEqual(all);
    });
  });

  describe('TC1501 – El filtro Type muestra u oculta las entidades según su tipo', () => {
    const ctx = useTempRole('tc1501');
    let ws: PermissionWorkspace;
    let all: PermissionSectionState[];

    beforeAll(async () => {
      ({ ws } = await openPermissions(ctx.page, ctx.role));
      all = await ws.sections();
    });

    const only = (pred: (label: string) => boolean) => all.filter((s) => pred(s.label));

    it('el desplegable Type ofrece System, Internal y External', async () => {
      expect(await ws.typeValue()).toBe('');
      expect((await ws.toolbar()).typeOptions).toEqual(T.typeOptions);
    });

    it('"Internal" muestra solo las entidades internas', async () => {
      await ws.filterByType('internal');
      expect(await ws.sections()).toEqual(only((l) => l === S.internal));
    });

    it('"External" muestra solo las entidades externas', async () => {
      await ws.filterByType('external');
      const shown = await ws.sections();
      expect(shown.length).toBeGreaterThan(0);
      expect(shown).toEqual(only(isExternal));
    });

    it('"System" muestra solo las entidades de sistema', async () => {
      await ws.filterByType('system');
      expect(await ws.sections()).toEqual(only((l) => SYSTEM_SECTIONS.includes(l)));
    });

    it('al volver a la opción por defecto se muestran de nuevo todos los tipos', async () => {
      await ws.filterByType('');
      expect(await ws.typeValue()).toBe('');
      expect(await ws.sections()).toEqual(all);
    });
  });

  describe('TC1502 – Acciones globales: Grant System Access, Remove All Permissions y Full Data Access @core @security', () => {
    // Precondición: el rol tiene un permiso guardado, para que "Remove All Permissions" tenga algo que quitar.
    const ctx = useTempRole('tc1502', (page, role) => seedPermission(page, role.id, 'Get', 'entity'));
    let ws: PermissionWorkspace;

    beforeAll(async () => {
      ({ ws } = await openPermissions(ctx.page, ctx.role));
      expect(await ws.isChecked(S.basic, 'Entity', 'Get')).toBe(true);
    });

    it('"Remove All Permissions" apaga al instante todos los toggles de todas las secciones', async () => {
      await ws.clickGlobalAction('Remove All Permissions');
      expect(await ws.checkedCount()).toBe(0);
      expect((await ws.footer()).unsaved).toBe(T.unsaved);
    });

    it('"Grant System Access" activa al instante los permisos de sistema', async () => {
      await ws.clickGlobalAction('Grant System Access');
      const sections = await ws.sections();
      for (const label of SYSTEM_SECTIONS) expect(allChecked(sections.find((s) => s.label === label)), label).toBe(true);
    });

    it('"Remove All Permissions" de nuevo vuelve a apagarlos todos', async () => {
      await ws.clickGlobalAction('Remove All Permissions');
      expect(await ws.checkedCount()).toBe(0);
    });

    it('"Full Data Access" activa al instante todos los permisos de las entidades internas y externas', async () => {
      await ws.clickGlobalAction('Full Data Access');
      const data = (await ws.sections()).filter((s) => isDataSection(s.label));
      expect(data.map((s) => s.label)).toContain(S.internal);
      expect(data.some((s) => isExternal(s.label))).toBe(true);
      for (const s of data) expect(allChecked(s), s.label).toBe(true);
    });

    it('"Save Changes" guarda todos los cambios en una sola petición y muestra una notificación de éxito', async () => {
      const expectedChecked = await ws.checkedCount();
      await resetTracking(ctx.page);
      await ws.saveWithoutDomain(); // el rol temporal no tiene dominios

      const req = await waitForReq(ctx.page, 'POST', saveUrl(ctx.role.id));
      expect(req.status, `${req.url} → ${req.resp ?? ""} (body: ${req.body ?? ""})`).toBe(200);
      await new AppShell(ctx.page).waitForToast(T.saved);
      await ws.waitForSaved();
      const writes = (await reqs(ctx.page)).filter((r) => r.method !== 'GET');
      expect(writes.map((r) => r.url)).toEqual([req.url]);

      expect(await ws.footer()).toMatchObject({ unsaved: null, saveEnabled: false, cancelEnabled: false });
      const granted = await grantedPermissions(ctx.page, ctx.role.id);
      expect(granted).toHaveLength(expectedChecked);
      expect(granted).not.toContain('Get:entity'); // quitado por "Remove All Permissions"
    });
  });

  describe('TC1503 – Assign All / Revoke All por sección, Save Changes y Cancel @core @security', () => {
    // Precondición: un permiso guardado fuera de la sección que se modifica, para comprobar que no se toca.
    const ctx = useTempRole('tc1503', (page, role) => seedPermission(page, role.id, 'Get', 'role'));
    let ws: PermissionWorkspace;
    let before: Record<string, number>;
    let internalRow: string;

    beforeAll(async () => {
      ({ ws } = await openPermissions(ctx.page, ctx.role));
      before = checkedBySection(await ws.sections());
      expect(before[S.configurator]).toBe(1); // semilla: Role › Get
      internalRow = (await ws.section(S.internal))!.rows[0].name;
    });

    it('"Assign All" de una sección activa todos sus toggles sin afectar a las demás', async () => {
      await ws.clickSectionAction(S.basic, 'Assign All');
      const sections = await ws.sections();
      expect(allChecked(sections.find((s) => s.label === S.basic))).toBe(true);
      const { [S.basic]: _basic, ...others } = checkedBySection(sections);
      const { [S.basic]: _basicBefore, ...othersBefore } = before;
      expect(others).toEqual(othersBefore);
    });

    it('"Revoke All" de la misma sección los desactiva todos sin afectar a las demás', async () => {
      await ws.clickSectionAction(S.basic, 'Revoke All');
      const after = checkedBySection(await ws.sections());
      expect(after).toEqual({ ...before, [S.basic]: 0 });
    });

    it('los toggles individuales cambian al instante en varias secciones', async () => {
      expect(await ws.togglePermission(S.basic, 'Entity', 'Get')).toBe(true);
      expect(await ws.togglePermission(S.internal, internalRow, 'Get')).toBe(true);
      expect(await ws.isChecked(S.basic, 'Entity', 'Get')).toBe(true);
      expect(await ws.isChecked(S.internal, internalRow, 'Get')).toBe(true);
      expect(await ws.footer()).toMatchObject({ unsaved: T.unsaved, saveEnabled: true, cancelEnabled: true });
    });

    it('"Save Changes" guarda los cambios de todas las secciones en una sola petición con notificación', async () => {
      await resetTracking(ctx.page);
      await ws.saveWithoutDomain(); // el rol temporal no tiene dominios
      const req = await waitForReq(ctx.page, 'POST', saveUrl(ctx.role.id));
      expect(req.status, `${req.url} → ${req.resp ?? ""} (body: ${req.body ?? ""})`).toBe(200);
      await new AppShell(ctx.page).waitForToast(T.saved);
      await ws.waitForSaved();

      const writes = (await reqs(ctx.page)).filter((r) => r.method !== 'GET');
      expect(writes.map((r) => r.url)).toEqual([req.url]);
      const body = JSON.parse(req.body ?? '{}') as { permissions?: { active: boolean; allowed: boolean }[] };
      expect(body.permissions).toHaveLength(2);
      expect(body.permissions?.every((p) => p.active && p.allowed)).toBe(true);

      const granted = await grantedPermissions(ctx.page, ctx.role.id);
      expect(granted).toHaveLength(3); // semilla + los dos toggles
      expect(granted).toEqual(expect.arrayContaining(['Get:entity', 'Get:role']));
    });

    it('"Cancel" revierte los cambios sin guardar al último estado guardado', async () => {
      const saved = await ws.sections();
      await ws.togglePermission(S.basic, 'Entity', 'Update');
      await ws.togglePermission(S.internal, internalRow, 'Get');
      expect(await ws.isChecked(S.basic, 'Entity', 'Update')).toBe(true);
      expect(await ws.isChecked(S.internal, internalRow, 'Get')).toBe(false);
      expect((await ws.footer()).unsaved).toBe(T.unsaved);

      await resetTracking(ctx.page);
      await ws.cancel();
      expect(await ws.sections()).toEqual(saved);
      expect(await ws.footer()).toMatchObject({ unsaved: null, saveEnabled: false, cancelEnabled: false });
      expect((await reqs(ctx.page)).filter((r) => r.method !== 'GET')).toEqual([]);
      expect(await grantedPermissions(ctx.page, ctx.role.id)).toHaveLength(3);
    });
  });

  describe('TC1600 – Guardia de cambios sin guardar en Select Permissions @core', () => {
    const ctx = useTempRole('tc1600');
    let detail: RoleDetailPage;
    let ws: PermissionWorkspace;
    const modal = () => new ConfirmModal(ctx.page);
    const toggle = () => ws.togglePermission(S.basic, 'Entity', 'Get');

    beforeAll(async () => {
      ({ detail, ws } = await openPermissions(ctx.page, ctx.role));
    });

    /**
     * Pulsa "Save Changes" con el cambio pendiente y devuelve el POST de guardado ya respondido.
     *
     * Antes del clic asegura el registro de peticiones/toasts en el documento actual (`ensureTracking`) y
     * `ws.saveWithoutDomain()` espera a que el botón esté habilitado y responde al modal de rol sin dominio. En CI se vio que el POST no llegaba a registrarse
     * en `window.__reqs`; si pasa:
     *  - con el POST en vuelo (status 0), se espera más (el backend puede ir lento);
     *  - si la SPA recargó el documento (se pierden el cambio y el registro), se reabre "Select Permissions",
     *    se repite el cambio y se reintenta; si el permiso ya estaba guardado, falla con diagnóstico (el
     *    toast ya no es verificable);
     *  - si el clic no se registró (Save sigue habilitado con cambios pendientes), se reintenta el clic.
     * Máx. 3 intentos; el error final incluye recarga, estado del pie y peticiones registradas.
     */
    async function saveChanges(shell: AppShell): Promise<Req> {
      const sent = `(window.__reqs ?? []).some(r => r.method === 'POST' && ${saveUrl(ctx.role.id)}.test(r.url))`;
      for (let attempt = 1; ; attempt++) {
        await ensureTracking(ctx.page);
        await resetTracking(ctx.page);
        await shell.trackToasts();
        const reloaded = await markDocument(ctx.page);
        try {
          await ws.saveWithoutDomain();
          await waitUntil(ctx.page, sent, 15_000);
          return await waitForReq(ctx.page, 'POST', saveUrl(ctx.role.id), 30_000);
        } catch (e) {
          // Un modal abierto (otro distinto, o el de dominio sin cerrarse) no es un clic perdido: no se reintenta.
          if (await modal().isOpen().catch(() => false)) throw e;
          const didReload = await reloaded();
          const footer = await ws.footer().catch(() => null);
          const seen = await reqs(ctx.page).catch(() => []);
          const diag = `intento ${attempt}/3, recarga del documento: ${didReload}, pie: ${JSON.stringify(footer)}, peticiones: ${JSON.stringify(seen.map((r) => `${r.method} ${r.url} ${r.status}`))}`;
          if (attempt >= 3) throw new Error(`No se registró el POST de guardado de permisos (${diag})`, { cause: e });
          console.warn(`[roles] TC1600: sin POST de guardado registrado (${diag}); se reintenta`);
          if (didReload) {
            await waitForStableLocation(ctx.page);
            ws = await detail.openPermissions();
            if (!(await ws.isChecked(S.basic, 'Entity', 'Get'))) {
              if ((await grantedPermissions(ctx.page, ctx.role.id)).length > 0) {
                throw new Error(`La SPA se recargó después de guardar: el toast ya no es verificable (${diag})`, { cause: e });
              }
              await toggle();
            }
          } else if (!(footer?.saveEnabled && footer.unsaved)) {
            throw new Error(`"Save Changes" no envió el POST y ya no hay cambios pendientes (${diag})`, { cause: e });
          }
        }
      }
    }

    it('al cambiar un permiso se habilitan "Save Changes" y "Cancel" y aparece "● Unsaved changes"', async () => {
      expect(await toggle()).toBe(true);
      expect(await ws.footer()).toEqual({ unsaved: T.unsaved, buttons: T.footerButtons, saveEnabled: true, cancelEnabled: true });
    });

    it('al intentar salir (otra pestaña) aparece el modal de confirmación con "Stay" y "Leave"', async () => {
      await detail.clickTab('basic-info');
      await modal().waitForVisible({ ready: ConfirmModal.SEL.cancel });
      expect(await modal().title()).toBe(T.leaveTitle);
      expect(await modal().body()).toBe(T.leaveBody);
      expect(await modal().buttonText('danger')).toBe(T.leave);
      expect(await modal().buttonText('cancel')).toBe(T.stay);
    });

    it('"Stay" cierra el modal, cancela la navegación y conserva los cambios', async () => {
      await modal().cancel(); // "Stay" (.btn-secondary)
      expect(await detail.activeTab()).toBe('Select Permissions');
      expect(await ws.isChecked(S.basic, 'Entity', 'Get')).toBe(true);
      expect((await ws.footer()).unsaved).toBe(T.unsaved);
    });

    it('"Leave" descarta los cambios y completa la navegación al destino (enlace "Users" de la cabecera)', async () => {
      await resetTracking(ctx.page);
      await clickHeaderNav(ctx.page, '/settings/users');
      await modal().waitForVisible({ ready: ConfirmModal.SEL.danger });
      await modal().press('danger'); // "Leave"
      await modal().waitForClosed();
      await waitUntil(ctx.page, `location.pathname === '/settings/users'`, 15_000);
      expect((await reqs(ctx.page)).filter((r) => r.method !== 'GET')).toEqual([]);
      expect(await grantedPermissions(ctx.page, ctx.role.id)).toEqual([]);
    });

    it('al volver a Select Permissions los toggles están en su estado guardado y sin indicador', async () => {
      ({ detail, ws } = await openPermissions(ctx.page, ctx.role));
      expect(await ws.checkedCount()).toBe(0);
      expect(await ws.footer()).toMatchObject({ unsaved: null, saveEnabled: false });
    });

    it('recargar con cambios pendientes muestra el aviso nativo del navegador (beforeunload)', async () => {
      await toggle();
      const dialog = ctx.page.capture.dialog(undefined, { timeout: 15_000 });
      // `reload` no termina mientras el diálogo está abierto y queda pendiente si se descarta: no se espera.
      void ctx.page.reload().catch(() => {});
      const d = await dialog;
      expect(d.type()).toBe('beforeunload');
      await d.dismiss(); // cancela la recarga: los cambios siguen en pantalla
      expect(await ws.isChecked(S.basic, 'Entity', 'Get')).toBe(true);
      expect((await ws.footer()).unsaved).toBe(T.unsaved);
    });

    it('volver un permiso a su estado original quita el indicador y permite navegar sin aviso', async () => {
      // Desde el caso anterior el toggle está activado (cambio pendiente): se vuelve a su estado original.
      expect(await toggle()).toBe(false);
      expect(await ws.footer()).toMatchObject({ unsaved: null, saveEnabled: false });

      await detail.clickTab('basic-info');
      await detail.waitForActiveTab('Basic Information');
      expect(await modal().isOpen()).toBe(false);
    });

    it('tras guardar (toast de éxito), navegar no pide confirmación', async () => {
      ws = await detail.openPermissions();
      await toggle();
      expect((await ws.footer()).unsaved).toBe(T.unsaved);
      // El registro de toasts debe estar activo ANTES del clic: en CI el toast puede aparecer y cerrarse
      // antes de que el test empiece a esperarlo. saveChanges lo garantiza en cada intento.
      const shell = new AppShell(ctx.page);
      // Sincroniza con la red y con la UI antes de validar el toast (el backend puede responder lento en CI).
      const req = await saveChanges(shell);
      expect(req.status, `${req.url} → ${req.resp ?? ''} (body: ${req.body ?? ''})`).toBe(200);
      await ws.waitForSaved(30_000);
      await shell.waitForToast(T.saved);
      expect(await grantedPermissions(ctx.page, ctx.role.id)).toEqual(['Get:entity']);

      // Tras guardar, la pestaña debe cambiar sin modal. Se distinguen tres resultados:
      //  - modal: la app pide confirmar cambios ya guardados → defecto real, falla ya y sin reintentar;
      //  - unchanged: ni cambio de pestaña ni modal (clic perdido, p. ej. en un re-render en CI) → un único
      //    reintento, con aviso en el log;
      //  - si tras el reintento sigue sin cambiar, falla con el diagnóstico completo.
      await detail.clickTab('basic-info');
      let outcome = await detail.waitForTabOutcome('Basic Information');
      if (outcome === 'unchanged') {
        console.warn(`[roles] TC1600: el clic en "Basic Information" no cambió la pestaña ni abrió el modal; se reintenta una vez. Estado: ${await detail.tabDiagnostics()}`);
        await detail.clickTab('basic-info');
        outcome = await detail.waitForTabOutcome('Basic Information', 10_000);
      }
      expect(outcome, `estado tras el clic en "Basic Information": ${await detail.tabDiagnostics()}`).toBe('switched');
      expect(await modal().isOpen()).toBe(false);

      await detail.clickTab('select-permissions');
      await ws.waitForLoaded();
      await clickHeaderNav(ctx.page, '/settings/users');
      await waitUntil(ctx.page, `location.pathname === '/settings/users'`, 15_000);
      expect(await modal().isOpen()).toBe(false);
    });
  });
});
