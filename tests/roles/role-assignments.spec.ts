/**
 * DatAscend (QA Regression) – Settings › Roles: CRUD del rol por UI y pestañas de asignación
 * (Select Domains, Select Categories, Select Users).
 * Migrado de `automation-datascend` (Playwright, módulo Roles: CRUD y pestañas; los casos de permisos ya los cubre
 * roles.spec.ts) a la arquitectura de esta suite (Vitest + Vibium, `loggedInPage`, idioma `en` garantizado por
 * tests/support/e2e-setup.ts).
 *
 * Aislamiento: nunca se tocan roles existentes. Las asignaciones se hacen sobre un rol temporal
 * `qa_e2e_role_assign_<ts>` creado por API, y el CRUD por UI sobre otro rol `qa_e2e_role_ui_<ts>` creado desde la
 * pantalla. Se usa el prefijo `qa_e2e_role_` de roles.spec.ts, cuya red de seguridad borra cualquier rol con él.
 * Lo que se asigna es siempre existente y no se modifica: el dominio raíz "Multiplied", la primera categoría del
 * listado (se le añade y quita el rol temporal) y la propia cuenta de QA (se le añade y quita el rol temporal).
 *
 * Limpieza (`afterAll`, por API, aunque algún caso falle): quita las asignaciones que hayan quedado, borra cada rol
 * temporal y verifica `GET /api/v1/roles/{id}` → 404 y que ninguna categoría conserva el rol.
 *
 * Observado en QA Regression (2026-12-15): ver la cabecera de tests/support/pages/RolesPage.ts (peticiones y toasts de
 * cada pestaña; "Delete" borra sin modal de confirmación y muestra el toast de actualización).
 *
 * Casos del Test Run de QA Touch "Regression Test - DatAscend V 1.6.0" que cubre este archivo:
 *  - TR0599 (Role Domains Management: List, Filter, Assign) y TR0604 (Role Users Management: List, Filter, Assign):
 *    listado, filtro del drawer "Filters" de la pestaña, asignar y quitar con persistencia tras recargar. Los pasos de
 *    TR0599 sobre qué dominios ve después un usuario con el rol (padre/hijo) no se cubren aquí.
 *  - TR1014 (editar nombre y descripción del rol): la vista actual no tiene el desplegable "Select a role" del caso; se
 *    edita desde el detalle del rol y el nombre nuevo se comprueba en el listado.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startBrowser, waitUntil, type Browser, type Page } from '../support/datascend';
import { TRACK_SCRIPT, resetTracking, waitForRequest, waitForToast } from '../support/network';
import { ROLE_TEXT, RoleDetailPage, RolesPage, type AssignmentTabKind } from '../support/pages/RolesPage';
import { api, loggedInPage, navigate } from '../support/session';

/** Prefijo de los roles temporales (compartido con roles.spec.ts y su limpieza). */
const TEMP_PREFIX = 'qa_e2e_role_';
const ROOT_DOMAIN = 'Multiplied';

interface ApiRole {
  id: string;
  item: string;
  description: string;
}
interface ApiCategory {
  id: string;
  name: string;
  roles?: { id: string; name: string }[];
}
interface TempRole {
  id: string;
  name: string;
}

let b: Browser;
let page: Page;
/** Roles temporales creados por la suite (se borran aunque algún caso falle). */
const tempRoles = new Map<string, TempRole>();

const stamp = Date.now();
let assignRole: TempRole;
/** Elementos existentes que se asignan al rol temporal en cada pestaña. */
const target: Record<AssignmentTabKind, string> = { domains: '', categories: '', users: '' };

beforeAll(async () => {
  b = await startBrowser();
  page = await adminPage();
  await cleanupTempRoles(page);
  assignRole = await createTempRole(page, 'assign');
  target.domains = await rootDomainId(page);
  target.users = await currentUserId(page);
});

afterAll(async () => {
  if (!b) return;
  try {
    const p = await adminPage();
    await cleanupTempRoles(p);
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
      console.warn(`[role-assignments] login fallido (intento ${attempt}/3): ${(e as Error).message}`);
    }
  }
}

async function apiRoles(p: Page): Promise<ApiRole[]> {
  const r = await api<{ data: ApiRole[] }>(p, 'GET', '/api/v1/roles/?page=1&limit=100');
  expect(r.status).toBe(200);
  return r.json.data;
}

async function rootDomainId(p: Page): Promise<string> {
  const r = await api<{ data: { id: string; name: string; parentId: string | null }[] }>(
    p,
    'GET',
    `/api/v1/domains?page=1&limit=100&key=name&operator=eq&value=${ROOT_DOMAIN}&condition=AND&open_parens=0&close_parens=0`,
  );
  expect(r.status).toBe(200);
  const d = r.json.data.find((x) => x.name === ROOT_DOMAIN && x.parentId === null);
  if (!d) throw new Error(`No se encontró el dominio raíz "${ROOT_DOMAIN}"`);
  return d.id;
}

async function currentUserId(p: Page): Promise<string> {
  const r = await api<{ data: { id: string } }>(p, 'GET', '/api/v1/users/me');
  expect(r.status).toBe(200);
  return r.json.data.id;
}

async function currentUserEmail(p: Page): Promise<string> {
  const r = await api<{ data: { email: string } }>(p, 'GET', '/api/v1/users/me');
  expect(r.status).toBe(200);
  return r.json.data.email;
}

async function createTempRole(p: Page, label: string): Promise<TempRole> {
  const name = `${TEMP_PREFIX}${label}_${stamp}`;
  const r = await api<{ data: { id: string }[] }>(p, 'POST', '/api/v1/roles/', {
    item: name,
    description: `QA E2E temporary role (${label})`,
    dashboardCustomQuery: '',
  });
  expect(r.status, `creación del rol temporal ${name}`).toBe(201);
  const role = { id: r.json.data[0].id, name };
  tempRoles.set(role.id, role);
  return role;
}

/** ¿El rol tiene asignado el dominio / la categoría / el usuario? (lectura por API) */
async function isAssigned(p: Page, kind: AssignmentTabKind, roleId: string, itemId: string): Promise<boolean> {
  const path = {
    domains: `/api/v1/roles/${roleId}/domains/?limit=1000&page=1`,
    categories: `/api/v1/category-menus/roles/${itemId}`,
    users: `/api/v1/roles/${roleId}/users/?limit=1000`,
  }[kind];
  const r = await api(p, 'GET', path);
  expect(r.status, `GET ${path}`).toBe(200);
  // dominios/usuarios: el elemento en la lista del rol; categorías: el rol en la lista de la categoría.
  return JSON.stringify(r.json).includes(kind === 'categories' ? roleId : itemId);
}

/** Quita (por API) cualquier asignación que haya dejado un caso fallido. Ignora 404. */
async function unassignAll(p: Page, roleId: string): Promise<void> {
  if (target.domains) await api(p, 'DELETE', `/api/v1/roles/${roleId}/domains/${target.domains}`);
  if (target.users) await api(p, 'DELETE', `/api/v1/roles/${roleId}/users/${target.users}`);
  if (target.categories) await api(p, 'DELETE', `/api/v1/category-menus/roles/${target.categories}`, { roleIds: [roleId] });
}

/** Borra un rol temporal (nunca uno sin el prefijo) y verifica que la API responde 404. */
async function deleteTempRole(p: Page, role: TempRole): Promise<void> {
  if (!role.name.startsWith(TEMP_PREFIX)) throw new Error(`Se intentó borrar un rol que no es temporal: ${role.name}`);
  await unassignAll(p, role.id);
  const r = await api(p, 'DELETE', `/api/v1/roles/${role.id}`);
  if (r.status !== 204 && r.status !== 404) throw new Error(`No se pudo borrar ${role.name}: HTTP ${r.status}`);
  const after = await api(p, 'GET', `/api/v1/roles/${role.id}`);
  if (after.status !== 404) throw new Error(`${role.name} sigue existiendo tras borrarlo: GET → ${after.status}`);
  tempRoles.delete(role.id);
}

/** Borra los roles registrados y cualquier rol con el prefijo; verifica que ninguna categoría los conserva. */
async function cleanupTempRoles(p: Page): Promise<void> {
  const deleted: string[] = [];
  for (const role of [...tempRoles.values()]) {
    await deleteTempRole(p, role);
    deleted.push(role.id);
  }
  for (const role of (await apiRoles(p)).filter((r) => r.item.startsWith(TEMP_PREFIX))) {
    await deleteTempRole(p, { id: role.id, name: role.item });
    deleted.push(role.id);
  }
  if (deleted.length === 0) return;
  const cats = await api<{ data: ApiCategory[] }>(p, 'GET', '/api/v1/category-menus');
  expect(cats.status).toBe(200);
  const stale = cats.json.data.filter((c) => (c.roles ?? []).some((r) => deleted.includes(r.id)));
  if (stale.length) throw new Error(`Categorías que conservan un rol temporal borrado: ${stale.map((c) => c.name).join(', ')}`);
}

/** Abre el detalle del rol por URL y la pestaña de asignación indicada. */
async function openAssignments(p: Page, roleId: string, kind: AssignmentTabKind) {
  await navigate(p, `${RolesPage.PATH}/${roleId}`);
  const detail = new RoleDetailPage(p, roleId);
  await detail.waitForLoaded();
  return { detail, tab: await detail.openAssignments(kind) };
}

/** Peticiones de guardado de cada pestaña al marcar y al desmarcar. */
const WRITE: Record<AssignmentTabKind, { add: string; remove: string; url: (roleId: string, itemId: string) => RegExp }> = {
  domains: { add: 'PUT', remove: 'DELETE', url: (r, i) => new RegExp(`/api/v1/roles/${r}/domains/${i}$`) },
  categories: { add: 'POST', remove: 'DELETE', url: (_r, i) => new RegExp(`/api/v1/category-menus/roles/${i}$`) },
  users: { add: 'PUT', remove: 'DELETE', url: (r, i) => new RegExp(`/api/v1/roles/${r}/users/${i}$`) },
};

/** Toasts al marcar / desmarcar (null = la UI no muestra toast). */
const TOAST: Record<AssignmentTabKind, { add: string; remove: string | null }> = {
  domains: { add: ROLE_TEXT.domainAdded, remove: null },
  categories: { add: ROLE_TEXT.categoryAdded, remove: ROLE_TEXT.categoryRemoved },
  users: { add: ROLE_TEXT.userAdded, remove: ROLE_TEXT.userRemoved },
};

const COLUMNS: Record<AssignmentTabKind, string[]> = {
  domains: ['Name', 'Description', 'Parent Domain', 'Select'],
  categories: ['Name', 'Menus', 'Select'],
  users: ['First Name', 'Last Name', 'Email', 'Select'],
};

/**
 * Marca (o desmarca) el elemento en la pestaña, verifica la petición, el toast y la API, recarga y comprueba que
 * el checkbox conserva el estado.
 */
async function toggleAndVerify(kind: AssignmentTabKind, value: boolean): Promise<void> {
  const itemId = target[kind];
  const { tab } = await openAssignments(page, assignRole.id, kind);
  await tab.showMaxRows();
  expect(await tab.isChecked(itemId), `estado inicial de ${itemId}`).toBe(!value);

  await resetTracking(page);
  await tab.setChecked(itemId, value);
  const req = await waitForRequest(page, value ? WRITE[kind].add : WRITE[kind].remove, WRITE[kind].url(assignRole.id, itemId));
  expect(req.status, `${req.method} ${req.url}: ${req.resp}`).toBe(200);
  if (kind === 'categories') expect(JSON.parse(req.body ?? '{}')).toEqual({ roleIds: [assignRole.id] });
  const toast = value ? TOAST[kind].add : TOAST[kind].remove;
  if (toast) await waitForToast(page, toast);
  expect(await isAssigned(page, kind, assignRole.id, itemId), `asignación por API tras ${value ? 'marcar' : 'desmarcar'}`).toBe(value);

  // Persistencia: recargar el detalle y volver a la pestaña.
  await page.reload();
  const detail = new RoleDetailPage(page, assignRole.id);
  await detail.waitForLoaded();
  const reloaded = await detail.openAssignments(kind);
  await reloaded.showMaxRows();
  expect(await reloaded.isCheckedEventually(itemId, value), `checkbox de ${itemId} tras recargar`).toBe(value);
}

// ────────────────────────────────────────────────────────────────────────────────
// Casos
// ────────────────────────────────────────────────────────────────────────────────

describe('Settings › Roles › pestañas de asignación (rol temporal por API)', () => {
  describe('Select Domains', () => {
    it(`muestra la tabla de dominios con "${ROOT_DOMAIN}" sin marcar`, async () => {
      const { tab } = await openAssignments(page, assignRole.id, 'domains');
      expect((await tab.columnHeaders()).filter(Boolean)).toEqual(COLUMNS.domains);
      await tab.showMaxRows();
      const row = (await tab.rows()).find((r) => r.id === target.domains);
      expect(row).toMatchObject({ name: ROOT_DOMAIN, checked: false });
    });
    it(`TR0599 – el filtro "Domain Name" muestra solo "${ROOT_DOMAIN}" y quitarlo restaura la lista`, async () => {
      const { tab } = await openAssignments(page, assignRole.id, 'domains');
      const before = await tab.paginationRange();
      await resetTracking(page);
      await tab.filterBy('Domain Name', 'name', ROOT_DOMAIN);
      const get = await waitForRequest(page, 'GET', /\/api\/v1\/domains\/\?.*key=name&operator=eq&value=Multiplied/);
      expect(get.status).toBe(200);
      expect(await tab.activeFilters()).toContain(`Domain Name Equals to: ${ROOT_DOMAIN}`);
      expect(await tab.rows()).toEqual([{ id: target.domains, name: ROOT_DOMAIN, checked: false }]);
      expect(await tab.paginationRange()).toBe('1-1 of 1');

      await tab.removeFilter();
      expect(await tab.paginationRange(), 'sin filtro vuelve la lista completa').toBe(before);
      expect((await tab.rows()).length).toBeGreaterThan(1);
    });
    it(`asigna "${ROOT_DOMAIN}" al rol y persiste tras recargar`, () => toggleAndVerify('domains', true));
    it(`quita "${ROOT_DOMAIN}" del rol y persiste tras recargar`, () => toggleAndVerify('domains', false));
  });

  describe('Select Categories', () => {
    it('muestra la tabla de categorías sin ninguna marcada', async () => {
      const { tab } = await openAssignments(page, assignRole.id, 'categories');
      expect((await tab.columnHeaders()).filter(Boolean)).toEqual(COLUMNS.categories);
      const rows = await tab.rows();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.filter((r) => r.checked), 'un rol nuevo no tiene categorías').toEqual([]);
      target.categories = rows[0].id;
    });
    it('asigna la primera categoría al rol y persiste tras recargar', async () => {
      expect(target.categories, 'requiere la categoría del caso anterior').not.toBe('');
      await toggleAndVerify('categories', true);
    });
    it('quita la categoría del rol y persiste tras recargar', async () => {
      expect(target.categories, 'requiere la categoría del caso anterior').not.toBe('');
      await toggleAndVerify('categories', false);
    });
  });

  describe('Select Users @core', () => {
    it('muestra la tabla de usuarios con la cuenta de QA sin marcar', async () => {
      const { tab } = await openAssignments(page, assignRole.id, 'users');
      expect((await tab.columnHeaders()).filter(Boolean)).toEqual(COLUMNS.users);
      await tab.showMaxRows();
      expect((await tab.rows()).find((r) => r.id === target.users)).toMatchObject({ checked: false });
    });
    it('TR0604 – el filtro "Email" muestra solo la cuenta de QA y quitarlo restaura la lista', async () => {
      const email = await currentUserEmail(page);
      const { tab } = await openAssignments(page, assignRole.id, 'users');
      const before = await tab.paginationRange();
      await resetTracking(page);
      await tab.filterBy('Email', 'email', email);
      const get = await waitForRequest(page, 'GET', new RegExp(`/api/v1/users/\\?.*key=email&operator=eq&value=${encodeURIComponent(email).replace(/\./g, '\\.')}`));
      expect(get.status).toBe(200);
      expect(await tab.activeFilters()).toContain(`Email Equals to: ${email}`);
      expect((await tab.rows()).map((r) => [r.id, r.checked])).toEqual([[target.users, false]]);
      expect(await tab.paginationRange()).toBe('1-1 of 1');

      await tab.removeFilter();
      expect(await tab.paginationRange(), 'sin filtro vuelve la lista completa').toBe(before);
    });
    it('asigna la cuenta de QA al rol y persiste tras recargar', () => toggleAndVerify('users', true));
    it('quita la cuenta de QA del rol y persiste tras recargar', () => toggleAndVerify('users', false));
  });
});

describe('Settings › Roles › CRUD por UI @core', () => {
  const role = {
    name: `${TEMP_PREFIX}ui_${stamp}`,
    description: `QA E2E role created by UI ${stamp}`,
    editedDescription: `QA E2E role edited by UI ${stamp}`,
    /** TR1014: nombre editado (conserva el prefijo temporal para la limpieza). */
    editedName: `${TEMP_PREFIX}ui_${stamp}_edited`,
  };
  let roleId = '';

  it('crea un rol desde "Add Role"', async () => {
    const list = new RolesPage(page);
    await list.goto();
    expect(await list.addRoleText()).toBe(ROLE_TEXT.addRole);
    const form = await list.clickAddRole();
    expect(await form.labels()).toEqual(ROLE_TEXT.createLabels);
    // A diferencia de Domains, "Save" está habilitado con el formulario vacío (la validación es al enviar).
    expect(await form.isSubmitEnabled()).toBe(true);

    await form.fill({ name: role.name, description: role.description });
    await resetTracking(page);
    await form.save();
    const post = await waitForRequest(page, 'POST', /\/api\/v1\/roles\/?$/);
    // Registrar el rol antes de cualquier expect: así se limpia aunque falle la verificación.
    const created = (await apiRoles(page)).find((r) => r.item === role.name);
    if (created) {
      roleId = created.id;
      tempRoles.set(created.id, { id: created.id, name: role.name });
    }
    expect(post.status, `POST rol: ${post.resp}`).toBe(201);
    expect(JSON.parse(post.body ?? '{}')).toMatchObject({ item: role.name, description: role.description });
    expect(created, 'el rol creado aparece en la API').toMatchObject({ item: role.name, description: role.description });

    // Tras guardar, la app sale del formulario de creación; el rol aparece en el listado.
    await waitUntil(page, `location.pathname !== '${RolesPage.PATH}/create'`, 15_000);
    await list.goto();
    expect((await list.rows()).find((r) => r.id === roleId)).toMatchObject({ name: role.name, description: role.description });
  });

  it('TR1014 – edita nombre y descripción con "Update": persisten tras recargar y el listado muestra el nombre nuevo', async () => {
    expect(roleId, 'requiere el rol del caso anterior').not.toBe('');
    const list = new RolesPage(page);
    await list.goto();
    const detail = await list.openRole(roleId);
    expect(await detail.basicInfo()).toEqual({ name: role.name, description: role.description });
    expect(await detail.formButtons()).toEqual(expect.arrayContaining(['Update', 'Delete', 'Cancel']));

    await detail.fillBasicInfo({ name: role.editedName, description: role.editedDescription });
    expect(await detail.basicInfo()).toEqual({ name: role.editedName, description: role.editedDescription });
    // Registrar el nombre nuevo antes de guardar: la limpieza borra por id y exige el prefijo temporal.
    tempRoles.set(roleId, { id: roleId, name: role.editedName });
    await resetTracking(page);
    await detail.update();
    const put = await waitForRequest(page, 'PUT', new RegExp(`/api/v1/roles/${roleId}$`));
    expect(put.status, `PUT rol: ${put.resp}`).toBe(200);
    expect(JSON.parse(put.body ?? '{}')).toMatchObject({ id: roleId, item: role.editedName, description: role.editedDescription });
    await waitForToast(page, ROLE_TEXT.updated);

    await page.reload();
    await detail.waitForLoaded();
    expect(await detail.basicInfo()).toEqual({ name: role.editedName, description: role.editedDescription });
    expect((await apiRoles(page)).find((r) => r.id === roleId)).toMatchObject({ item: role.editedName, description: role.editedDescription });
    await list.goto();
    expect((await list.rows()).find((r) => r.id === roleId)).toMatchObject({ name: role.editedName, description: role.editedDescription });
  });

  it('borra el rol con "Delete" (sin confirmación) y la API responde 404', async () => {
    expect(roleId, 'requiere el rol del caso anterior').not.toBe('');
    await navigate(page, `${RolesPage.PATH}/${roleId}`);
    const detail = new RoleDetailPage(page, roleId);
    await detail.waitForLoaded();

    await resetTracking(page);
    await detail.delete();
    const del = await waitForRequest(page, 'DELETE', new RegExp(`/api/v1/roles/${roleId}$`));
    expect(del.status).toBe(204);
    await waitForToast(page, ROLE_TEXT.deleted);
    await waitUntil(page, `location.pathname === '${RolesPage.PATH}'`, 15_000);

    const list = new RolesPage(page);
    await list.waitForLoaded();
    expect(await list.hasRow(roleId)).toBe(false);
    expect((await api(page, 'GET', `/api/v1/roles/${roleId}`)).status).toBe(404);
    tempRoles.delete(roleId);
  });
});
