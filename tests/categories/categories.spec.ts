/**
 * DatAscend (QA Regression) – Settings › Categories: listado, validaciones del asistente, creación completa (menús +
 * rol), edición / renombrado recorriendo pestañas, edición sin menús y borrado por UI.
 * Migrado de `automation-datascend` (Playwright: tests/categories/category.spec.ts, pages/categories/CategoriesPage.ts,
 * utils/categories.ts) a la arquitectura de esta suite (Vitest + Vibium, `loggedInPage`, idioma `en` garantizado por
 * tests/support/e2e-setup.ts).
 *
 * Aislamiento: la suite crea por UI una única categoría `qa_e2e_cat_<ts>` con dos menús `qa_e2e_menu_<ts>_*` y le
 * asigna un rol temporal propio `qa_e2e_role_cat_<ts>` creado por API (nunca roles existentes como `qaa_*`). Los
 * recursos de los menús ("Comments M", "Test Case") solo se referencian, no se modifican.
 *
 * Limpieza (`afterAll`, por API, aunque algún caso falle): borra los menús de las categorías temporales (al borrar una
 * categoría sus menús NO se borran), luego las categorías y el rol temporal, y verifica 404 en cada uno. Barre además
 * cualquier categoría `qa_e2e_cat_*` y rol `qa_e2e_role_*` que haya dejado una ejecución abortada.
 *
 * Defectos documentados en `automation-datascend` y NO reproducidos en QA Regression (2026-12-15), por eso se cubren
 * con casos normales que fallarían si reaparecen (no con `it.fails`):
 *  - "Renombrar y recorrer Menus/Roles antes de guardar pierde el nombre aunque salga el toast de éxito": el PUT envía
 *    y persiste el nombre nuevo, tanto recorriendo las pestañas con pausas como sin ellas.
 *  - "Guardar de nuevo una categoría sin menús falla con 'Error saving the category'": quitar todos los menús y
 *    guardar responde 200 y la categoría queda sin menús. Tampoco falla volver a guardar un menú cuyo Resource se dejó
 *    en el valor por defecto.
 *
 * Casos del Test Run de QA Touch "Regression Test - DatAscend V 1.6.0" que cubre este archivo:
 *  - TR1000: asignar / quitar un rol en la edición (toggle ON → OFF → ON, guardar, persistencia; y quitarlo).
 *  - TR1102, TR1333 y TR0635 (describe "menú lateral"): una categoría visible con un menú de entidad aparece en el menú
 *    lateral y lleva al listado de la entidad; con un menú de reporte (grupo "Reports" del Resource) se ve con el icono
 *    de reporte y abre el reporte; con "Visible" desactivado no aparece. El menú lateral se comprueba con un usuario
 *    temporal (`qa-users-cat-<ts>`) que solo tiene un rol temporal: el administrador de QA no ve las categorías de
 *    roles que no tiene, y así no se asocian roles existentes (como "Administrator") a las categorías temporales.
 *  - TR0932 (el Resource deja de ofrecer una entidad borrada en Studio) está en tests/studio/studio.spec.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startBrowser, waitUntil, type Browser, type Page } from '../support/datascend';
import { TRACK_SCRIPT, resetTracking, trackedRequests, waitForRequest, waitForToast } from '../support/network';
import { AppShell, SIDEBAR_ICON, type SidebarSection } from '../support/pages/AppShell';
import { CATEGORY_TEXT, CategoriesPage, CategoryWizard } from '../support/pages/CategoriesPage';
import { api, loggedInPage, navigate } from '../support/session';
import { deleteOrInactivateUser } from '../support/userFixtures';

const CAT_PREFIX = 'qa_e2e_cat_';
const ROLE_PREFIX = 'qa_e2e_role_';

/** Recursos (entidades existentes) de los dos menús. */
const RESOURCES = ['Comments M', 'Test Case'] as const;

interface ApiCategory {
  id: string;
  name: string;
  visible: boolean;
  roles: { id: string; name: string }[];
  menus: { id: string; name: string }[];
}
interface ApiMenu {
  id: string;
  menuName: string;
  resource: string;
  resourceType: string;
  visible: boolean;
}
interface TempRole {
  id: string;
  name: string;
}

let b: Browser;
let page: Page;
const stamp = Date.now();
const category = {
  name: `${CAT_PREFIX}${stamp}`,
  renamed: `${CAT_PREFIX}${stamp}_renamed`,
  menus: [
    { name: `qa_e2e_menu_${stamp}_a`, resource: RESOURCES[0] },
    { name: `qa_e2e_menu_${stamp}_b`, resource: RESOURCES[1] },
  ],
};
let role: TempRole;
/** TR1000: rol que se asigna y se quita en la edición. */
let role2: TempRole;
let categoryId = '';
/** Categorías y menús temporales (se borran aunque algún caso falle). */
const tempCategories = new Set<string>();
const tempMenus = new Set<string>();

beforeAll(async () => {
  b = await startBrowser();
  page = await adminPage();
  await cleanup(page);
  role = await createTempRole(page);
  role2 = await createTempRole(page, 'cat2');
});

afterAll(async () => {
  if (!b) return;
  try {
    const p = await adminPage();
    await cleanup(p);
  } finally {
    await b.stop();
  }
});

// ────────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────────

/** Página con sesión y registro de peticiones/toasts. Vibium falla a veces al abrir el contexto: 3 intentos. */
async function adminPage(): Promise<Page> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await loggedInPage(b, { initScript: TRACK_SCRIPT });
    } catch (e) {
      if (attempt >= 3) throw e;
      console.warn(`[categories] login fallido (intento ${attempt}/3): ${(e as Error).message}`);
    }
  }
}

async function createTempRole(p: Page, tag = 'cat'): Promise<TempRole> {
  const name = `${ROLE_PREFIX}${tag}_${stamp}`;
  const r = await api<{ data: { id: string }[] }>(p, 'POST', '/api/v1/roles/', { item: name, description: 'QA E2E temporary role (categories)', dashboardCustomQuery: '' });
  expect(r.status, `creación del rol temporal ${name}`).toBe(201);
  return { id: r.json.data[0].id, name };
}

async function apiCategories(p: Page): Promise<ApiCategory[]> {
  const r = await api<{ data: ApiCategory[] }>(p, 'GET', '/api/v1/category-menus');
  expect(r.status).toBe(200);
  return r.json.data;
}

async function apiCategory(p: Page, id: string): Promise<{ status: number; category?: ApiCategory }> {
  const r = await api<{ data: ApiCategory[] }>(p, 'GET', `/api/v1/category-menus/${id}`);
  return { status: r.status, category: r.status === 200 ? r.json.data[0] : undefined };
}

async function apiMenu(p: Page, id: string): Promise<{ status: number; menu?: ApiMenu }> {
  const r = await api<{ data: ApiMenu | ApiMenu[] }>(p, 'GET', `/api/v1/menus/${id}`);
  const data = r.json?.data;
  return { status: r.status, menu: r.status === 200 ? (Array.isArray(data) ? data[0] : data) : undefined };
}

/** Borra un recurso por API (204/200, o 404 si ya no existía) y verifica que después responde 404. */
async function deleteAndVerify(p: Page, path: string, what: string): Promise<void> {
  const del = await api(p, 'DELETE', path);
  if (![200, 204, 404].includes(del.status)) throw new Error(`No se pudo borrar ${what}: HTTP ${del.status}`);
  const after = await api(p, 'GET', path);
  if (after.status !== 404) throw new Error(`${what} sigue existiendo tras borrarlo: GET → ${after.status}`);
}

/**
 * Borra los menús y categorías temporales (registrados y cualquier categoría `qa_e2e_cat_*`) y los roles
 * `qa_e2e_role_*`, verificando 404 en cada uno. Nunca toca nada sin esos prefijos.
 */
async function cleanup(p: Page): Promise<void> {
  const errors: string[] = [];
  const attempt = async (fn: () => Promise<void>) => fn().catch((e: Error) => errors.push(e.message));

  const cats = new Set(tempCategories);
  for (const c of await apiCategories(p)) if (c.name.startsWith(CAT_PREFIX)) cats.add(c.id);
  for (const id of cats) {
    const { category: c } = await apiCategory(p, id);
    if (c && !c.name.startsWith(CAT_PREFIX)) {
      errors.push(`Se intentó borrar una categoría que no es temporal: ${c.name}`);
      continue;
    }
    for (const m of c?.menus ?? []) tempMenus.add(m.id);
    // Primero los menús: borrar la categoría no los borra.
    for (const m of c?.menus ?? []) await attempt(() => deleteAndVerify(p, `/api/v1/menus/${m.id}`, `el menú ${m.name}`));
    await attempt(() => deleteAndVerify(p, `/api/v1/category-menus/${id}`, `la categoría ${c?.name ?? id}`));
    tempCategories.delete(id);
  }
  // Menús registrados que hayan quedado huérfanos (p. ej. la categoría se borró por UI).
  for (const id of tempMenus) {
    const { status, menu } = await apiMenu(p, id);
    if (status === 200 && menu && !menu.menuName.startsWith('qa_e2e_menu_')) {
      errors.push(`Se intentó borrar un menú que no es temporal: ${menu.menuName}`);
      continue;
    }
    if (status === 200) await attempt(() => deleteAndVerify(p, `/api/v1/menus/${id}`, `el menú ${menu?.menuName ?? id}`));
    tempMenus.delete(id);
  }
  const roles = await api<{ data: { id: string; item: string }[] }>(p, 'GET', '/api/v1/roles/?page=1&limit=100');
  for (const r of roles.json.data.filter((x) => x.item.startsWith(ROLE_PREFIX))) {
    await attempt(() => deleteAndVerify(p, `/api/v1/roles/${r.id}`, `el rol ${r.item}`));
  }
  if (errors.length) throw new Error(`Limpieza de Categories incompleta:\n${errors.join('\n')}`);
}

/** Listado filtrado por el nombre de la categoría temporal. */
async function listFilteredBy(name: string): Promise<CategoriesPage> {
  const list = new CategoriesPage(page);
  await list.goto();
  await list.searchByName(name);
  await list.waitForRow(categoryId, 20_000);
  return list;
}

/** Abre la edición de la categoría temporal por URL. */
async function openEditById(id: string): Promise<CategoryWizard> {
  await navigate(page, `${CategoriesPage.PATH}/edit/${id}`);
  const wizard = new CategoryWizard(page);
  await wizard.waitForEdit(id);
  return wizard;
}

const byName = <T extends { name: string }>(rows: T[]) => [...rows].sort((a, z) => a.name.localeCompare(z.name));

// ────────────────────────────────────────────────────────────────────────────────
// Casos
// ────────────────────────────────────────────────────────────────────────────────

describe('Settings › Categories @core', () => {
  it('muestra el listado con sus columnas, "Add Category", paginación y menú ⋮ con Edit / Delete', async () => {
    const list = new CategoriesPage(page);
    await list.goto();
    expect(await list.title()).toBe(CATEGORY_TEXT.title);
    expect(await list.addButtonText()).toBe(CATEGORY_TEXT.addCategory);
    expect((await list.columnHeaders()).filter(Boolean)).toEqual(CATEGORY_TEXT.columns);
    expect(await list.pageSizeOptions()).toEqual(['10', '20', '30', '40', '50']);
    const rows = await list.rows();
    expect(rows.length).toBeGreaterThan(0);
    expect(await list.openRowMenu(rows[0].id)).toEqual(CATEGORY_TEXT.rowMenu);
    await list.closeRowMenu();
  });

  it('validaciones del asistente: Menus/Roles bloqueadas, "Next" deshabilitado sin nombre o con un menú sin nombre', async () => {
    const list = new CategoriesPage(page);
    await list.goto();
    const wizard = await list.clickAddCategory();
    expect(await wizard.tabs()).toEqual(['Basic Information*', 'Menus (disabled)', 'Roles (disabled)']);
    expect(await wizard.isVisibleChecked(), 'Visible activado por defecto').toBe(true);
    expect(await wizard.isButtonEnabled('Next'), 'Next con Name vacío').toBe(false);

    await wizard.fillName(`${CAT_PREFIX}${stamp}_novalid`);
    await waitUntil(page, `[...document.querySelectorAll('form button')].some(b => b.innerText.trim() === 'Next' && !b.disabled)`);
    await wizard.next();
    expect(await wizard.activeTab()).toBe('Menus');
    await wizard.addMenu({ resource: RESOURCES[0] });
    await wizard.setMenuName(0, '');
    await waitUntil(page, `[...document.querySelectorAll('form button')].some(b => b.innerText.trim() === 'Next' && b.disabled)`).catch(() => undefined);
    expect(await wizard.isButtonEnabled('Next'), 'Next con un menú sin nombre').toBe(false);
    expect(await wizard.paneErrors()).toContain(CATEGORY_TEXT.required);

    // Cancelar no crea nada.
    await resetTracking(page);
    await wizard.cancel();
    await waitUntil(page, `location.pathname === '${CategoriesPage.PATH}'`, 15_000);
    expect((await trackedRequests(page)).filter((r) => r.method !== 'GET')).toEqual([]);
    expect((await apiCategories(page)).some((c) => c.name.startsWith(`${CAT_PREFIX}${stamp}_novalid`))).toBe(false);
  });

  it(`crea ${CAT_PREFIX}<ts> con 2 menús (Resource elegido en el TreeSelect) y el rol temporal`, async () => {
    const list = new CategoriesPage(page);
    await list.goto();
    const wizard = await list.clickAddCategory();
    await wizard.fillName(category.name);
    await wizard.next();
    for (const m of category.menus) await wizard.addMenu(m);
    expect(byName(await wizard.menus())).toEqual(byName(category.menus.map((m) => ({ ...m, visible: true }))));
    await wizard.next();
    expect(await wizard.navButtons()).toEqual(['Cancel', 'Previous', 'Save']);
    await wizard.setRole(role.id, true);

    await resetTracking(page);
    await wizard.save();
    const post = await waitForRequest(page, 'POST', /\/api\/v1\/category-menus$/);
    // Registrar la categoría antes de cualquier expect: así se limpia aunque falle la verificación.
    const created = (await apiCategories(page)).find((c) => c.name === category.name);
    if (created) {
      categoryId = created.id;
      tempCategories.add(created.id);
      for (const m of created.menus) tempMenus.add(m.id);
    }
    expect(post.status, `POST categoría: ${post.resp}`).toBe(201);
    expect(JSON.parse(post.body ?? '{}')).toEqual({ name: category.name, visible: true, roleIds: [role.id] });
    await waitForToast(page, CATEGORY_TEXT.saved);
    await waitUntil(page, `location.pathname === '${CategoriesPage.PATH}'`, 15_000);

    // Los menús se crean y vinculan después del POST de la categoría: se vuelve a leer al terminar el guardado.
    const saved = created ? (await apiCategory(page, created.id)).category : undefined;
    for (const m of saved?.menus ?? []) tempMenus.add(m.id);
    const menuPosts = (await trackedRequests(page)).filter((r) => r.method === 'POST' && /\/api\/v1\/menus\/?$/.test(r.url));
    expect(menuPosts.map((r) => r.status)).toEqual([201, 201]);
    expect(saved, 'la categoría creada aparece en la API').toBeDefined();
    expect(saved).toMatchObject({ name: category.name, visible: true, roles: [{ id: role.id, name: role.name }] });
    expect(saved!.menus.map((m) => m.name).sort()).toEqual(category.menus.map((m) => m.name).sort());
    // Cada menú apunta a un recurso distinto (Entity).
    const menus = await Promise.all(saved!.menus.map((m) => apiMenu(page, m.id)));
    expect(menus.map((m) => m.status)).toEqual([200, 200]);
    expect(new Set(menus.map((m) => m.menu!.resource)).size).toBe(2);
    expect(menus.every((m) => m.menu!.resourceType === 'Entity')).toBe(true);
  });

  it('la categoría persiste tras recargar: listado filtrado por nombre y asistente con sus menús y el rol', async () => {
    expect(categoryId, 'requiere la categoría del caso anterior').not.toBe('');
    await page.reload();
    const list = await listFilteredBy(category.name);
    expect(await list.activeFilters()).toContain(category.name);
    const row = (await list.rows()).find((r) => r.id === categoryId);
    expect(row).toMatchObject({ name: category.name, visible: true, roles: [role.name] });
    expect([...row!.menus].sort()).toEqual(category.menus.map((m) => m.name).sort());

    const wizard = await list.openEdit(categoryId);
    expect(await wizard.tabs()).toEqual(['Basic Information*', 'Menus (disabled)', 'Roles (disabled)']);
    expect(await wizard.name()).toBe(category.name);
    await wizard.next();
    // La API devuelve los menús en otro orden que el de alta: se comparan por nombre.
    expect(byName(await wizard.menus())).toEqual(byName(category.menus.map((m) => ({ ...m, visible: true }))));
    await wizard.next();
    await wizard.showMaxRoles();
    expect(await wizard.isRoleChecked(role.id)).toBe(true);
  });

  it('renombra en Basic Information, recorre Menus / Roles (ida y vuelta) y guarda: el nombre nuevo persiste', async () => {
    expect(categoryId, 'requiere la categoría del caso anterior').not.toBe('');
    const wizard = await openEditById(categoryId);
    await wizard.fillName(category.renamed);
    // Flujo de `automation-datascend` que perdía el nombre: visitar Menus y Roles (sus datos se cargan al abrirlas)
    // y volver antes de guardar.
    await wizard.next();
    await wizard.next();
    await wizard.previous();
    await wizard.previous();
    expect(await wizard.name(), 'el nombre editado sigue en el campo tras recorrer las pestañas').toBe(category.renamed);
    await wizard.next();
    await wizard.next();

    await resetTracking(page);
    await wizard.save();
    const put = await waitForRequest(page, 'PUT', new RegExp(`/api/v1/category-menus/${categoryId}$`));
    expect(put.status, `PUT categoría: ${put.resp}`).toBe(200);
    expect(JSON.parse(put.body ?? '{}')).toEqual({ name: category.renamed, visible: true });
    await waitForToast(page, CATEGORY_TEXT.saved);
    await waitUntil(page, `location.pathname === '${CategoriesPage.PATH}'`, 15_000);

    expect((await apiCategory(page, categoryId)).category).toMatchObject({ name: category.renamed, roles: [{ id: role.id }] });
    const reopened = await openEditById(categoryId);
    await page.reload();
    await reopened.waitForEdit(categoryId);
    expect(await reopened.name()).toBe(category.renamed);
    await reopened.next();
    expect(await reopened.menuCount(), 'renombrar no toca los menús').toBe(2);
  });

  it('TR1000 – en la edición, un rol se activa, desactiva y reactiva; al guardar persiste y quitarlo también persiste', async () => {
    expect(categoryId, 'requiere la categoría del caso anterior').not.toBe('');
    const rolesPath = new RegExp(`/api/v1/category-menus/roles/${categoryId}$`);
    const wizard = await openEditById(categoryId);
    await wizard.next();
    await wizard.next();
    await wizard.showMaxRoles();
    expect(await wizard.isRoleChecked(role2.id), 'el rol empieza sin asignar').toBe(false);
    await wizard.setRole(role2.id, true);
    await wizard.setRole(role2.id, false);
    await wizard.setRole(role2.id, true);
    expect(await wizard.isRoleChecked(role.id), 'no cambia el rol ya asignado').toBe(true);

    await resetTracking(page);
    await wizard.save();
    const post = await waitForRequest(page, 'POST', rolesPath);
    expect(post.status, `POST roles: ${post.resp}`).toBe(200);
    expect(JSON.parse(post.body ?? '{}')).toEqual({ roleIds: [role2.id] });
    await waitForToast(page, CATEGORY_TEXT.saved);
    await waitUntil(page, `location.pathname === '${CategoriesPage.PATH}'`, 15_000);
    expect((await trackedRequests(page)).filter((r) => r.method === 'DELETE' && rolesPath.test(r.url)), 'sin DELETE de roles').toEqual([]);
    expect((await apiCategory(page, categoryId)).category!.roles.map((r) => r.id).sort()).toEqual([role.id, role2.id].sort());

    let reopened = await openEditById(categoryId);
    await reopened.next();
    await reopened.next();
    await reopened.showMaxRoles();
    expect(await reopened.isRoleChecked(role2.id), 'el rol asignado sigue activo al volver a abrir').toBe(true);

    await reopened.setRole(role2.id, false);
    await resetTracking(page);
    await reopened.save();
    const del = await waitForRequest(page, 'DELETE', rolesPath);
    expect(del.status).toBe(200);
    expect(JSON.parse(del.body ?? '{}')).toEqual({ roleIds: [role2.id] });
    await waitForToast(page, CATEGORY_TEXT.saved);
    await waitUntil(page, `location.pathname === '${CategoriesPage.PATH}'`, 15_000);
    expect((await apiCategory(page, categoryId)).category!.roles.map((r) => r.id)).toEqual([role.id]);
    reopened = await openEditById(categoryId);
    await reopened.next();
    await reopened.next();
    await reopened.showMaxRoles();
    expect(await reopened.isRoleChecked(role2.id), 'el rol quitado sigue inactivo al volver a abrir').toBe(false);
  });

  it('quitar todos los menús y guardar: la categoría queda sin menús y los menús se borran (sin "Error saving the category")', async () => {
    expect(categoryId, 'requiere la categoría del caso anterior').not.toBe('');
    const menuIds = (await apiCategory(page, categoryId)).category!.menus.map((m) => m.id);
    const wizard = await openEditById(categoryId);
    await wizard.next();
    expect(await wizard.deleteMenu(0)).toBe(CATEGORY_TEXT.deleteMenuTitle);
    await wizard.deleteMenu(0);
    expect(await wizard.menuCount()).toBe(0);
    await wizard.next();

    await resetTracking(page);
    await wizard.save();
    await waitForRequest(page, 'PUT', new RegExp(`/api/v1/category-menus/${categoryId}$`));
    await waitForToast(page, CATEGORY_TEXT.saved);
    await waitUntil(page, `location.pathname === '${CategoriesPage.PATH}'`, 15_000);
    const reqs = await trackedRequests(page);
    expect(reqs.filter((r) => r.method === 'PUT').map((r) => r.status)).toEqual([200]);
    expect(reqs.filter((r) => r.method === 'DELETE' && /\/api\/v1\/menus\//.test(r.url)).map((r) => r.status)).toEqual([200, 200]);
    expect((await trackedRequests(page)).some((r) => r.status >= 400)).toBe(false);

    expect((await apiCategory(page, categoryId)).category!.menus).toEqual([]);
    for (const id of menuIds) expect((await apiMenu(page, id)).status, `menú ${id} borrado`).toBe(404);
    const reopened = await openEditById(categoryId);
    await reopened.next();
    expect(await reopened.menuCount()).toBe(0);
  });

  it('borra la categoría desde el menú ⋮ con confirmación: desaparece del listado y la API responde 404', async () => {
    expect(categoryId, 'requiere la categoría del caso anterior').not.toBe('');
    const list = await listFilteredBy(category.renamed);
    expect(await list.openRowMenu(categoryId)).toEqual(CATEGORY_TEXT.rowMenu);
    const modal = await list.openDeleteModal(categoryId);
    expect(await modal.title()).toBe(CATEGORY_TEXT.deleteTitle);
    expect(await modal.body()).toBe(CATEGORY_TEXT.deleteBody(category.renamed));

    await resetTracking(page);
    await modal.confirm();
    const del = await waitForRequest(page, 'DELETE', new RegExp(`/api/v1/category-menus/${categoryId}$`));
    expect(del.status).toBe(200);
    await waitForToast(page, CATEGORY_TEXT.deleted);
    await modal.waitForClosed();
    await list.waitForRowGone(categoryId, 15_000);

    await list.goto();
    await list.showMaxRows();
    expect(await list.hasRow(categoryId)).toBe(false);
    expect((await apiCategory(page, categoryId)).status).toBe(404);
    tempCategories.delete(categoryId);
  });
});

/**
 * TR1102, TR1333 y TR0635: lo que ve en el menú lateral un usuario temporal cuyo único rol es el rol temporal del
 * archivo (`role`). Se le da Get sobre `entity` (sin él, `GET /api/v1/entities/` responde 403 y la vista muestra
 * "Access Denied"), sobre la entidad del menú y sobre los reportes (`custom_queries`), para que cada ítem abra su vista.
 *
 * No se crea un tercer rol temporal: la pestaña Roles del asistente carga `GET /api/v1/roles/` sin `limit` (la API
 * devuelve 10) y no tiene paginación, así que con más de 10 roles en el entorno alguno no se puede asignar (en QA
 * Regression hay 8 roles fijos + los 2 temporales de este archivo). Hallazgo del 2026-12-18, pendiente de reportar.
 */
describe('Settings › Categories › menú lateral (usuario temporal) @core', () => {
  /** El rol temporal del archivo (se asigna tras el beforeAll del archivo). */
  let sideRole: TempRole;
  const user = {
    id: '',
    email: `qa-users-cat-${stamp}@yopmail.com`,
    password: `Qa!Cat${stamp % 100000}`,
  };
  const visibleCat = { id: '', name: `${CAT_PREFIX}${stamp}_side`, entityMenu: `qa_e2e_menu_${stamp}_side_e`, reportMenu: `qa_e2e_menu_${stamp}_side_r` };
  const hiddenCat = { id: '', name: `${CAT_PREFIX}${stamp}_hidden`, menu: `qa_e2e_menu_${stamp}_hidden_e` };
  /** Entidad del menú (TR1102) y reporte (TR1333), existentes: solo se referencian. */
  const ENTITY_LABEL = RESOURCES[1];
  let entity = { id: '', objectName: '' };
  /** `label`: como lo muestra el Resource ("<nombre> - <descripción>"). */
  let report = { id: '', name: '', label: '' };
  let userPage: Page | undefined;
  let adminToken = '';

  async function permissionIds(objects: string[]): Promise<{ actionId: string; objectId: string; active: true; allowed: true }[]> {
    const [actions, objs] = await Promise.all([
      api<{ data: { id: string; item: string }[] }>(page, 'GET', '/api/v1/roles/actions'),
      api<{ data: { id: string; item: string }[] }>(page, 'GET', '/api/v1/roles/objects'),
    ]);
    const get = actions.json.data.find((a) => a.item === 'Get')!.id;
    return objects.map((o) => {
      const obj = objs.json.data.find((x) => x.item === o);
      if (!obj) throw new Error(`No existe el objeto de permisos "${o}"`);
      return { actionId: get, objectId: obj.id, active: true, allowed: true };
    });
  }

  /** Sesión del usuario temporal (se abre una vez; después se recarga para ver los cambios del menú). */
  async function sidebarOfUser(): Promise<SidebarSection[]> {
    if (!userPage) {
      userPage = await loggedInPage(b, { email: user.email, password: user.password, initScript: TRACK_SCRIPT });
    } else {
      await navigate(userPage, '/dashboard');
    }
    return new AppShell(userPage).sidebarSections();
  }

  async function createCategory(name: string, opts: { visible: boolean; menus: { resource: string; name: string; group?: string }[] }): Promise<string> {
    const list = new CategoriesPage(page);
    await list.goto();
    const wizard = await list.clickAddCategory();
    await wizard.fillName(name);
    await wizard.setVisible(opts.visible);
    await wizard.next();
    for (const m of opts.menus) await wizard.addMenu(m);
    expect((await wizard.menus()).every((m) => m.visible), 'los menús quedan con Visible activado').toBe(true);
    await wizard.next();
    await wizard.setRole(sideRole.id, true);
    await resetTracking(page);
    await wizard.save();
    const post = await waitForRequest(page, 'POST', /\/api\/v1\/category-menus$/);
    const created = (await apiCategories(page)).find((c) => c.name === name);
    if (created) tempCategories.add(created.id);
    expect(post.status, `POST categoría: ${post.resp}`).toBe(201);
    expect(JSON.parse(post.body ?? '{}')).toEqual({ name, visible: opts.visible, roleIds: [sideRole.id] });
    await waitForToast(page, CATEGORY_TEXT.saved);
    await waitUntil(page, `location.pathname === '${CategoriesPage.PATH}'`, 15_000);
    expect(created, `la categoría ${name} existe en la API`).toBeDefined();
    for (const m of (await apiCategory(page, created!.id)).category?.menus ?? []) tempMenus.add(m.id);
    return created!.id;
  }

  beforeAll(async () => {
    adminToken = await page.evaluate<string>(`localStorage.getItem('token') ?? ''`);
    const entities = await api<{ data: { id: string; objectName: string; objectLabel: string }[] }>(page, 'GET', '/api/v1/entities/?version=active');
    const e = entities.json.data.find((x) => x.objectLabel === ENTITY_LABEL);
    expect(e, `entidad "${ENTITY_LABEL}"`).toBeDefined();
    entity = { id: e!.id, objectName: e!.objectName };
    // Un reporte existente con un nombre sencillo y único (el filtro del Resource busca por "contiene").
    const queries = await api<{ data: { id: string; name: string; metadata?: { description?: string } }[] }>(page, 'GET', '/api/v1/queries?limit=100&page=1');
    const names = queries.json.data.map((q) => q.name);
    const candidate = queries.json.data.find(
      (q) => /^[A-Za-z][A-Za-z0-9 _-]{2,40}$/.test(q.name) && names.filter((n) => n.includes(q.name)).length === 1,
    );
    expect(candidate, 'algún reporte existente con nombre único').toBeDefined();
    const description = candidate!.metadata?.description?.trim();
    report = { id: candidate!.id, name: candidate!.name, label: description ? `${candidate!.name} - ${description}` : candidate!.name };

    sideRole = role;
    const perms = await api(page, 'POST', `/api/v1/data-studio/${sideRole.id}/permission`, { permissions: await permissionIds(['entity', entity.objectName, 'custom_queries']) });
    expect(perms.status, 'permisos del rol').toBe(200);

    const u = await api<{ data: { id: string } }>(page, 'POST', '/api/v1/users/', {
      firstName: 'QA',
      lastName: `Categories ${stamp}`,
      email: user.email,
      password: user.password,
      active: true,
    });
    expect(u.status, 'usuario temporal').toBe(201);
    user.id = u.json.data.id;
    const domains = await api<{ data: { id: string; name: string; parentId: string | null; active: boolean }[] }>(page, 'GET', '/api/v1/domains/?limit=100&page=1');
    const root = domains.json.data.find((d) => d.active && !d.parentId && d.name === 'Multiplied') ?? domains.json.data.find((d) => d.active && !d.parentId);
    expect((await api(page, 'POST', `/api/v1/domains/${root!.id}/users/${user.id}`)).status).toBe(200);
    expect((await api(page, 'PUT', `/api/v1/roles/${sideRole.id}/users/${user.id}`)).status).toBe(200);
  });

  afterAll(async () => {
    // El usuario y su rol antes que la limpieza general (un rol con usuarios no se puede borrar).
    if (user.id && sideRole?.id) await api(page, 'DELETE', `/api/v1/roles/${sideRole.id}/users/${user.id}`).catch(() => undefined);
    if (user.id) {
      const res = await deleteOrInactivateUser(user.id, { token: adminToken });
      if (res.outcome === 'failed') console.warn(`[categories] limpieza del usuario temporal: ${res.detail}`);
    }
  });

  it('@security TR1102 – una categoría visible con un menú de entidad y un rol del usuario aparece en su menú lateral y lleva al listado', async () => {
    visibleCat.id = await createCategory(visibleCat.name, { visible: true, menus: [{ resource: ENTITY_LABEL, name: visibleCat.entityMenu }] });
    const list = new CategoriesPage(page);
    await list.goto();
    await list.searchByName(visibleCat.name);
    await list.waitForRow(visibleCat.id, 20_000);
    expect((await list.rows()).find((r) => r.id === visibleCat.id)).toMatchObject({
      name: visibleCat.name,
      visible: true,
      menus: [visibleCat.entityMenu],
      roles: [sideRole.name],
    });

    const section = (await sidebarOfUser()).find((s) => s.name === visibleCat.name);
    expect(section, 'la categoría aparece en el menú lateral del usuario').toBeDefined();
    expect(section!.items).toEqual([{ name: visibleCat.entityMenu, href: `/dashboard/entity/${entity.id}`, icon: expect.stringMatching(new RegExp(`^${SIDEBAR_ICON.entity}`)) }]);

    await new AppShell(userPage!).goToSidebarItem(visibleCat.name, visibleCat.entityMenu);
    // Solo con Get, el listado no muestra "Add <Entidad>" (EntityRecordsPage.waitForLoaded lo exige): se espera la tabla.
    await waitUntil(
      userPage!,
      `document.querySelector('.main-content [role=columnheader]') || /No data found|Access Denied/.test(document.querySelector('.main-content')?.innerText ?? '')`,
      30_000,
    );
    expect(await userPage!.evaluate<string>('location.pathname')).toBe(`/dashboard/entity/${entity.id}`);
    expect(await userPage!.evaluate<string>(`document.querySelector('.main-content').innerText`)).not.toContain('Access Denied');
    expect(await userPage!.evaluate<number>(`document.querySelectorAll('.main-content [role=columnheader]').length`), 'la tabla del listado').toBeGreaterThan(0);
  });

  it('TR1333 – un menú con un reporte (grupo "Reports" del Resource) se lista en "Menus", aparece con el icono de reporte y abre el reporte', async () => {
    expect(visibleCat.id, 'requiere la categoría de TR1102').not.toBe('');
    const wizard = await openEditById(visibleCat.id);
    await wizard.next();
    const index = await wizard.addMenu({ resource: report.label, filterText: report.name, group: 'Reports', name: visibleCat.reportMenu });
    expect((await wizard.menus())[index]).toEqual({ name: visibleCat.reportMenu, resource: report.label, visible: true });
    await wizard.next();
    await resetTracking(page);
    await wizard.save();
    const menuPost = await waitForRequest(page, 'POST', /\/api\/v1\/menus\/?$/);
    expect(menuPost.status, `POST menú: ${menuPost.resp}`).toBe(201);
    expect(JSON.parse(menuPost.body ?? '{}')).toEqual({ resource: report.id, resourceType: 'Report', menuName: visibleCat.reportMenu, visible: true });
    await waitForToast(page, CATEGORY_TEXT.saved);
    await waitUntil(page, `location.pathname === '${CategoriesPage.PATH}'`, 15_000);
    for (const m of (await apiCategory(page, visibleCat.id)).category?.menus ?? []) tempMenus.add(m.id);

    const list = new CategoriesPage(page);
    await list.goto();
    await list.searchByName(visibleCat.name);
    await list.waitForRow(visibleCat.id, 20_000);
    expect([...(await list.rows()).find((r) => r.id === visibleCat.id)!.menus].sort()).toEqual([visibleCat.entityMenu, visibleCat.reportMenu].sort());

    const section = (await sidebarOfUser()).find((s) => s.name === visibleCat.name);
    const item = section?.items.find((i) => i.name === visibleCat.reportMenu);
    expect(item, 'el reporte aparece dentro de la categoría').toMatchObject({ href: `/dashboard/${report.id}` });
    expect(item!.icon.startsWith(SIDEBAR_ICON.report), `icono de reporte (${item!.icon.slice(0, 20)}…)`).toBe(true);
    expect(item!.icon, 'distinto del icono de entidad').not.toBe(section!.items.find((i) => i.name === visibleCat.entityMenu)!.icon);

    await new AppShell(userPage!).goToSidebarItem(visibleCat.name, visibleCat.reportMenu);
    await waitUntil(userPage!, `(document.querySelector('[data-testid="layout.main.subheader"] h1')?.innerText ?? '').trim() === ${JSON.stringify(report.name)}`, 20_000);
    expect(await userPage!.evaluate<string>(`document.querySelector('.main-content').innerText`)).not.toContain('Access Denied');
  });

  it('TR0635 – con "Visible" desactivado en Basic Information la categoría se crea pero no aparece en el menú lateral', async () => {
    const list = new CategoriesPage(page);
    await list.goto();
    const wizard = await list.clickAddCategory();
    expect(await wizard.isVisibleChecked(), 'Visible activado por defecto').toBe(true);
    await wizard.cancel();
    await waitUntil(page, `location.pathname === '${CategoriesPage.PATH}'`, 15_000);

    hiddenCat.id = await createCategory(hiddenCat.name, { visible: false, menus: [{ resource: ENTITY_LABEL, name: hiddenCat.menu }] });
    expect((await apiCategory(page, hiddenCat.id)).category).toMatchObject({ name: hiddenCat.name, visible: false, roles: [{ id: sideRole.id }] });
    await list.goto();
    await list.searchByName(hiddenCat.name);
    await list.waitForRow(hiddenCat.id, 20_000);
    expect((await list.rows()).find((r) => r.id === hiddenCat.id)).toMatchObject({ visible: false, menus: [hiddenCat.menu], roles: [sideRole.name] });

    const sections = (await sidebarOfUser()).map((s) => s.name);
    expect(sections, 'la categoría visible del mismo rol sí aparece (control)').toContain(visibleCat.name);
    expect(sections, 'la categoría oculta no aparece').not.toContain(hiddenCat.name);
  });
});
