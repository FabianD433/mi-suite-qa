/**
 * DatAscend (QA Regression) – Settings › Domains: listado, creación y edición por UI.
 * Migrado de `automation-datascend` (Playwright, módulo Domains) a la arquitectura de esta suite (Vitest + Vibium,
 * `loggedInPage`, idioma `en` garantizado por tests/support/e2e-setup.ts).
 *
 * Aislamiento y limpieza: la suite crea por UI un único dominio temporal `qa_e2e_domain_<timestamp>` y solo edita
 * ese dominio. QA Regression NO permite borrar dominios (no hay opción en la UI y `DELETE /api/v1/domains/{id}`
 * responde 404 por falta de ruta), así que el `afterAll` lo DESACTIVA por API (`PUT /api/v1/domains/{id}/activation`)
 * y verifica que queda `active: false` y que ya no aparece en el listado. Cada ejecución deja, por tanto, un dominio
 * inactivo con el prefijo `qa_e2e_domain_` (limitación del backend aceptada). El `beforeAll` desactiva además
 * cualquier dominio ACTIVO con ese prefijo que haya dejado una ejecución abortada.
 *
 * Observado en QA Regression (2026-12-15):
 *  - Crear: `POST /api/v1/domains/` → 201, toast "The domain has been successfully created." y vuelta al listado.
 *  - Editar: `PATCH /api/v1/domains/{id}` → 200, toast "The domain has been successfully updated."; se queda en la
 *    edición. "Update" está deshabilitado hasta que hay cambios.
 *  - `GET`/`PATCH /api/v1/domains/{uuid inexistente}` → 500 ("Cannot call a class constructor … without |new|")
 *    en lugar de 404 (hallazgo reportado; no se automatiza aquí para no depender de ese error).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startBrowser, waitUntil, type Browser, type Page } from '../support/datascend';
import { TRACK_SCRIPT, resetTracking, waitForRequest, waitForToast } from '../support/network';
import { DOMAIN_TEXT, DomainsPage, type DomainFormPage } from '../support/pages/DomainsPage';
import { api, loggedInPage } from '../support/session';

/** Prefijo de los dominios que crea la suite (la limpieza solo toca dominios con este prefijo). */
const TEMP_PREFIX = 'qa_e2e_domain_';

interface ApiDomain {
  id: string;
  name: string;
  description: string;
  parentId: string | null;
  active: boolean;
}

let b: Browser;
let page: Page;
/** Dominios temporales creados por la suite (se desactivan aunque algún test falle). */
const tempDomains = new Map<string, string>();

const stamp = Date.now();
const domain = {
  name: `${TEMP_PREFIX}${stamp}`,
  description: `QA E2E temporary domain ${stamp}`,
  editedName: `${TEMP_PREFIX}${stamp}_edited`,
  editedDescription: `QA E2E temporary domain ${stamp} (edited)`,
};
let domainId = '';

beforeAll(async () => {
  b = await startBrowser();
  page = await adminPage();
  await deactivateLeftovers(page);
});

afterAll(async () => {
  if (!b) return;
  try {
    const p = await adminPage();
    await deactivateTempDomains(p);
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
      console.warn(`[domains] login fallido (intento ${attempt}/3): ${(e as Error).message}`);
    }
  }
}

const filter = (key: string, operator: string, value: string) =>
  `&key=${key}&operator=${operator}&value=${encodeURIComponent(value)}&condition=AND&open_parens=0&close_parens=0`;

/** Dominios cuyo nombre contiene `name` (el listado por defecto solo devuelve activos; `inactive` → solo inactivos). */
async function findDomains(p: Page, name: string, inactive = false): Promise<ApiDomain[]> {
  const q = `/api/v1/domains?page=1&limit=100${filter('name', 'lk', name)}${inactive ? filter('active', 'eq', 'false') : ''}`;
  const r = await api<{ data: ApiDomain[] }>(p, 'GET', q);
  expect(r.status, `GET ${q}`).toBe(200);
  return r.json.data;
}

async function getDomain(p: Page, id: string): Promise<ApiDomain> {
  const r = await api<{ data: ApiDomain }>(p, 'GET', `/api/v1/domains/${id}`);
  expect(r.status, `GET dominio ${id}`).toBe(200);
  return r.json.data;
}

/**
 * Desactiva un dominio temporal (nunca uno sin el prefijo) y verifica `active: false` y que ya no sale en el listado
 * por defecto (solo activos).
 */
async function deactivateDomain(p: Page, id: string, name: string): Promise<void> {
  if (!name.startsWith(TEMP_PREFIX)) throw new Error(`Se intentó desactivar un dominio que no es temporal: ${name}`);
  const r = await api(p, 'PUT', `/api/v1/domains/${id}/activation`, { active: false });
  if (r.status !== 200) throw new Error(`No se pudo desactivar ${name}: HTTP ${r.status} ${JSON.stringify(r.json)}`);
  const after = await getDomain(p, id);
  if (after.active !== false) throw new Error(`${name} sigue activo tras desactivarlo`);
  const listed = await findDomains(p, name);
  if (listed.some((d) => d.id === id)) throw new Error(`${name} sigue apareciendo en el listado de dominios activos`);
}

/** Desactiva los dominios registrados y cualquier dominio ACTIVO con el prefijo temporal. */
async function deactivateTempDomains(p: Page): Promise<void> {
  const errors: string[] = [];
  for (const [id, name] of [...tempDomains]) {
    // El nombre pudo cambiar (edición): se usa el actual.
    const current = await api<{ data: ApiDomain }>(p, 'GET', `/api/v1/domains/${id}`);
    const realName = current.status === 200 ? current.json.data.name : name;
    try {
      await deactivateDomain(p, id, realName);
      tempDomains.delete(id);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  try {
    await deactivateLeftovers(p);
  } catch (e) {
    errors.push((e as Error).message);
  }
  if (errors.length) throw new Error(`Limpieza de dominios incompleta:\n${errors.join('\n')}`);
}

async function deactivateLeftovers(p: Page): Promise<void> {
  for (const d of (await findDomains(p, TEMP_PREFIX)).filter((d) => d.name.startsWith(TEMP_PREFIX))) {
    await deactivateDomain(p, d.id, d.name);
  }
}

/** Listado con todas las filas posibles en una página y la del dominio temporal visible. */
async function listWithDomain(p: Page): Promise<DomainsPage> {
  const list = new DomainsPage(p);
  await list.goto();
  await list.showMaxRows();
  await list.waitForRow(domainId, 20_000);
  return list;
}

// ────────────────────────────────────────────────────────────────────────────────
// Casos
// ────────────────────────────────────────────────────────────────────────────────

describe('Settings › Domains @core', () => {
  it('muestra el listado de dominios con sus columnas y el botón "Add Domain"', async () => {
    const list = new DomainsPage(page);
    await list.goto();
    expect(await list.title()).toBe(DOMAIN_TEXT.title);
    expect(await list.addButtonText()).toBe(DOMAIN_TEXT.addDomain);
    expect((await list.columnHeaders()).filter(Boolean)).toEqual(DOMAIN_TEXT.columns);
    expect((await list.rows()).length).toBeGreaterThan(0);
    expect(await list.pageSizeOptions()).toEqual(['10', '20', '30', '40', '50']);
  });

  it(`crea un dominio temporal ${TEMP_PREFIX}<ts> por UI`, async () => {
    const list = new DomainsPage(page);
    await list.goto();
    const form = await list.clickAddDomain();
    expect(await form.labels()).toEqual(['Domain Name', 'Domain Description']);
    expect(await form.submitText()).toBe('Save');
    expect(await form.isSubmitEnabled(), 'Save deshabilitado con el formulario vacío').toBe(false);

    await form.fill({ name: domain.name, description: domain.description });
    await resetTracking(page);
    await form.submit();

    const post = await waitForRequest(page, 'POST', /\/api\/v1\/domains\/?$/);
    // Registrar el id antes de cualquier expect: así se limpia aunque falle la verificación.
    const created = (await findDomains(page, domain.name)).find((d) => d.name === domain.name);
    if (created) {
      domainId = created.id;
      tempDomains.set(created.id, created.name);
    }
    expect(post.status, `POST dominio: ${post.resp}`).toBe(201);
    expect(JSON.parse(post.body ?? '{}')).toEqual({ domain: { name: domain.name, description: domain.description } });
    await waitForToast(page, DOMAIN_TEXT.created);
    await waitUntil(page, `location.pathname === '${DomainsPage.PATH}'`, 15_000);

    expect(created, 'el dominio creado aparece en la API').toBeDefined();
    expect(created).toMatchObject({ name: domain.name, description: domain.description, parentId: null, active: true });
  });

  it('el dominio creado aparece en el listado tras recargar', async () => {
    expect(domainId, 'requiere el dominio del caso anterior').not.toBe('');
    await page.reload();
    const list = await listWithDomain(page);
    const row = (await list.rows()).find((r) => r.id === domainId);
    expect(row).toMatchObject({ name: domain.name, description: domain.description });
  });

  it('edita nombre y descripción por UI desde el menú ⋮ y persiste tras recargar', async () => {
    expect(domainId, 'requiere el dominio del caso anterior').not.toBe('');
    const list = await listWithDomain(page);
    expect(await list.openRowMenu(domainId)).toEqual(['Edit']);
    const form: DomainFormPage = await list.editFromMenu(domainId);

    expect(await form.values()).toEqual({ name: domain.name, description: domain.description, active: true });
    expect(await form.submitText()).toBe('Update');
    expect(await form.isSubmitEnabled(), 'Update deshabilitado sin cambios').toBe(false);

    await form.fill({ name: domain.editedName, description: domain.editedDescription });
    tempDomains.set(domainId, domain.editedName);
    await resetTracking(page);
    await form.submit();

    const patch = await waitForRequest(page, 'PATCH', new RegExp(`/api/v1/domains/${domainId}$`));
    expect(patch.status, `PATCH dominio: ${patch.resp}`).toBe(200);
    expect(JSON.parse(patch.body ?? '{}')).toMatchObject({ name: domain.editedName, description: domain.editedDescription, active: true });
    await waitForToast(page, DOMAIN_TEXT.updated);

    // Persistencia: recargar la edición y el listado.
    await page.reload();
    await form.waitForEdit(domainId);
    expect(await form.values()).toEqual({ name: domain.editedName, description: domain.editedDescription, active: true });

    const reloaded = await listWithDomain(page);
    expect((await reloaded.rows()).find((r) => r.id === domainId)).toMatchObject({
      name: domain.editedName,
      description: domain.editedDescription,
    });
    expect(await getDomain(page, domainId)).toMatchObject({ name: domain.editedName, description: domain.editedDescription, active: true });
  });
});
