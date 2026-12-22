/**
 * DatAscend (QA Regression) – Left Menu › Entities › Data Management (registros de una entidad por UI)
 * Casos del Test Run de QA Touch "Regression Test - DatAscend V 1.6.0": TR0857 (alta), TR1195 (edición), TR0869 (borrado)
 * y TR0872 (aislamiento por dominio).
 *
 * Usa la entidad de pruebas "Sprint M" (`testEntities().record`, sección "Project M" del menú lateral) y solo registros
 * temporales `qa_e2e_rec_<ts>_*`: no cambia el esquema, así que corre siempre (a diferencia de studio.spec.ts). Los
 * selectores y flujos están descritos en tests/support/pages/EntityRecordsPage.ts.
 *
 * TR0872: la app aísla los registros por dominio (cabecera `domain`): un registro creado en un dominio no aparece en
 * el listado de otro y su GET por id responde 404 desde el otro dominio. Se verifica con el selector "Domains:" de la
 * cabecera entre dos dominios del usuario de QA. El caso original no detalla pasos (solo el login); no se cubre la
 * herencia padre → hijo.
 * TR1195: no se verifica la parte de notificaciones (solo aplica cuando edita alguien distinto del propietario).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startBrowser, type Browser, type Page } from '../support/datascend';
import { testEntities } from '../support/env';
import { TRACK_SCRIPT, resetTracking, trackedRequests, waitForRequest, waitForToast } from '../support/network';
import { AppShell } from '../support/pages/AppShell';
import { EntityRecordsPage, RECORDS_TEXT } from '../support/pages/EntityRecordsPage';
import { FilterDrawer } from '../support/pages/FilterDrawer';
import { api, loggedInPage } from '../support/session';

const PREFIX = 'qa_e2e_rec_';
/** Sección del menú lateral donde está la entidad de pruebas (QA Regression). */
const SIDEBAR_SECTION = 'Project M';

interface Domain {
  id: string;
  name: string;
}

describe('Entities › registros por UI (Sprint M, registros temporales) @core', () => {
  const entity = testEntities().record;
  const stamp = Date.now();
  let b: Browser;
  let page: Page;
  let recs: EntityRecordsPage;
  let entityLabel = '';
  /** Registros creados, con el dominio en el que viven (para borrarlos con la cabecera correcta). */
  const created = new Map<string, string>();
  let home: Domain = { id: '', name: '' };
  let recordId = '';
  const title = `${PREFIX}${stamp}_ui`;

  const recordsUrl = (filter?: unknown) =>
    `/api/v1/entities/${entity.id}?version=active&limit=50&page=1${filter ? `&filter=${encodeURIComponent(JSON.stringify(filter))}` : ''}`;

  async function apiRecord(id: string, domain: string) {
    return api<{ data: { id: string; data: Record<string, unknown>; domain: string }[] }>(
      page,
      'GET',
      `/api/v1/entities/${entity.id}/${id}?version=active`,
      undefined,
      { domain },
    );
  }

  async function createViaApi(text: string, domain: string): Promise<string> {
    const r = await api<{ data: { id: string }[] }>(page, 'POST', `/api/v1/entities/${entity.id}?version=active`, { [entity.textField]: text }, { domain });
    expect(r.status, `crear registro: ${JSON.stringify(r.json).slice(0, 200)}`).toBe(201);
    created.set(r.json.data[0].id, domain);
    return r.json.data[0].id;
  }

  /** Deja en la tabla solo el registro con ese título (filtro "Title" = valor), para no depender de la paginación. */
  async function showOnly(text: string): Promise<void> {
    const drawer = new FilterDrawer(page);
    await drawer.addCondition({ field: 'Title', value: text, input: { name: entity.textField } });
    await drawer.apply();
    await page.wait(1500);
  }

  async function currentDomainId(): Promise<string> {
    return page.evaluate<string>(
      `(() => { let d = localStorage.getItem('selectedDomain'); try { const j = JSON.parse(d); d = j?.id ?? j?.value ?? j; } catch {} return d ?? ''; })()`,
    );
  }

  /** Borra los temporales de ejecuciones anteriores (prefijo) en los dominios del selector. */
  async function sweep(domains: string[]): Promise<void> {
    for (const d of domains) {
      const r = await api<{ data: { id: string; data: Record<string, string> }[] }>(
        page,
        'GET',
        recordsUrl([{ key: entity.textField, operator: 'like', value: PREFIX }]),
        undefined,
        { domain: d },
      );
      for (const rec of r.json?.data ?? []) {
        if (String(rec.data?.[entity.textField] ?? '').startsWith(PREFIX)) {
          await api(page, 'DELETE', `/api/v1/entities/${entity.id}/${rec.id}?version=active`, undefined, { domain: d });
        }
      }
    }
  }

  beforeAll(async () => {
    b = await startBrowser();
    page = await loggedInPage(b, { initScript: TRACK_SCRIPT });
    const entities = await api<{ data: { id: string; objectLabel: string }[] }>(page, 'GET', '/api/v1/entities/?version=active');
    entityLabel = entities.json.data.find((e) => e.id === entity.id)?.objectLabel ?? '';
    expect(entityLabel, `la entidad ${entity.id} existe`).not.toBe('');
    recs = new EntityRecordsPage(page, entity.id, entityLabel);
    home.id = await currentDomainId();
    expect(home.id, 'dominio seleccionado tras el login').not.toBe('');
  });

  afterAll(async () => {
    if (page) {
      for (const [id, domain] of created) {
        await api(page, 'DELETE', `/api/v1/entities/${entity.id}/${id}?version=active`, undefined, { domain }).catch(() => undefined);
      }
      await sweep([...new Set([home.id, ...created.values()])].filter(Boolean)).catch(() => undefined);
    }
    await b?.stop();
  });

  it('@smoke TR0857 – menú lateral → listado → "Add": el alta envía un POST, confirma con toast y la fila aparece en el listado', async () => {
    await new AppShell(page).goToSidebarItem(SIDEBAR_SECTION, entityLabel);
    await recs.waitForLoaded();
    home.name = await new AppShell(page).currentDomain();
    expect(home.name, 'el listado muestra el selector de dominio').not.toBe('');
    // El caso contempla ambos estados: lista vacía ("No data found") o cabeceras con filas. Ambos con "Add <Entidad>".
    const cols = await recs.columns();
    if (cols.length) expect(cols).toEqual(expect.arrayContaining(['ID', 'Title']));
    else expect(await page.evaluate<string>(`document.querySelector('.main-content').innerText`)).toContain('No data found');
    expect(await recs.hasAddButton()).toBe(true);

    await recs.clickAdd();
    expect(await recs.formLabels()).toEqual(expect.arrayContaining(['Title', 'Status']));
    expect(
      await page.evaluate<string[]>(`[...document.querySelectorAll('.main-content form button')].map(b => b.innerText.trim()).filter(t => t === 'Add' || t === 'Cancel')`),
    ).toEqual(['Add', 'Cancel']);

    await recs.fillText(entity.textField, title);
    await resetTracking(page);
    recordId = await recs.submit();
    created.set(recordId, home.id);
    const post = (await trackedRequests(page)).filter((r) => r.method === 'POST' && /\/api\/v1\/entities\//.test(r.url));
    expect(post.map((r) => r.status), 'un único POST de alta').toEqual([201]);
    expect(post[0].body ?? '').toContain(title);
    await waitForToast(page, RECORDS_TEXT.created);
    expect(await recs.viewText(title)).toContain(title);

    await recs.goto();
    await showOnly(title);
    expect(await recs.rowByColumn(recordId)).toMatchObject({ ID: recordId, Title: title });
    expect((await apiRecord(recordId, home.id)).json.data[0]).toMatchObject({ id: recordId, domain: home.id, data: { [entity.textField]: title } });
  });

  it('TR1195 – "Edit" carga el registro, "Update" envía el PATCH, confirma y el listado muestra el valor nuevo', async () => {
    expect(recordId, 'requiere el registro de TR0857').not.toBe('');
    const edited = { title: `${title}_edited`, order: '7' };
    await recs.goto();
    await showOnly(title);
    await recs.openEdit(recordId);
    expect(await recs.fieldValue(entity.textField)).toBe(title);
    expect(await recs.isUpdateEnabled(), '"Update" deshabilitado sin cambios').toBe(false);

    await recs.fillText(entity.textField, edited.title);
    await recs.fillText('order', edited.order);
    expect(await recs.isUpdateEnabled()).toBe(true);
    await resetTracking(page);
    await recs.update();
    const patch = await waitForRequest(page, 'PATCH', new RegExp(`/api/v1/entities/${entity.id}\\?.*filter%5Bid%5D=${recordId}`));
    expect(patch.status, `PATCH: ${patch.resp?.slice(0, 200)}`).toBe(200);
    expect(JSON.parse(patch.body ?? '{}')).toMatchObject({ [entity.textField]: edited.title, order: edited.order });
    await waitForToast(page, RECORDS_TEXT.updated);

    await recs.waitForLoaded();
    await showOnly(edited.title);
    expect(await recs.rowByColumn(recordId)).toMatchObject({ Title: edited.title, Order: edited.order });
    expect((await apiRecord(recordId, home.id)).json.data[0].data).toMatchObject({ [entity.textField]: edited.title, order: 7 });
  });

  it('TR0869 – "Delete" pide confirmación; al confirmar envía un único DELETE, confirma y la fila desaparece', async () => {
    expect(recordId, 'requiere el registro de TR0857').not.toBe('');
    // Título actual por API: si TR1195 falló antes de guardar, el registro conserva el original.
    const current = String((await apiRecord(recordId, home.id)).json.data[0].data[entity.textField]);
    await recs.goto();
    await showOnly(current);
    expect(await recs.openRowMenu(recordId)).toEqual(['View', 'Edit', 'Revisions History', 'Delete']);
    await page.keyboard.press('Escape').catch(() => undefined);

    expect(await recs.openDeleteModal(recordId)).toEqual({
      title: RECORDS_TEXT.deleteTitle,
      body: RECORDS_TEXT.deleteBody,
      buttons: expect.arrayContaining(['Delete', 'Cancel']),
    });
    await resetTracking(page);
    const states = await recs.confirmDelete();
    expect(states, 'el botón "Delete" se deshabilita tras el clic').toContain(true);
    await waitForToast(page, RECORDS_TEXT.deleted);
    const deletes = (await trackedRequests(page)).filter((r) => r.method === 'DELETE');
    expect(deletes.map((r) => r.status), 'un único DELETE').toEqual([200]);
    expect(deletes[0].url).toContain(`filter%5Bid%5D=${recordId}`);

    await page.wait(1000);
    expect(await recs.hasRow(recordId), 'la fila desaparece').toBe(false);
    expect((await apiRecord(recordId, home.id)).status).toBe(404);
    created.delete(recordId);
  });

  it('@security TR0872 – cada dominio del selector de la cabecera solo muestra sus propios registros', async () => {
    const shell = new AppShell(page);
    await recs.goto();
    const options = await shell.domainOptions();
    const domains = await api<{ data: { id: string; name: string; active: boolean }[] }>(page, 'GET', '/api/v1/domains/?limit=100&page=1');
    const otherName = options.find((n) => n !== home.name && domains.json.data.some((d) => d.name === n && d.active));
    expect(otherName, `otro dominio en el selector (${options.join(', ')})`).toBeDefined();
    const other: Domain = { id: domains.json.data.find((d) => d.name === otherName)!.id, name: otherName! };

    const mine = await createViaApi(`${PREFIX}${stamp}_home`, home.id);
    const theirs = await createViaApi(`${PREFIX}${stamp}_other`, other.id);
    expect((await apiRecord(mine, other.id)).status, 'el registro de un dominio no existe desde otro').toBe(404);
    expect((await apiRecord(theirs, home.id)).status).toBe(404);

    try {
      await recs.goto();
      await showOnly(`${PREFIX}${stamp}_home`);
      expect(await recs.hasRow(mine)).toBe(true);
      await recs.goto();
      await showOnly(`${PREFIX}${stamp}_other`);
      expect(await recs.hasRow(theirs), `"${other.name}" no se ve en "${home.name}"`).toBe(false);

      await shell.switchDomain(other.name, other.id);
      await recs.waitForLoaded();
      await showOnly(`${PREFIX}${stamp}_other`);
      expect(await recs.hasRow(theirs), `tras cambiar a "${other.name}"`).toBe(true);
      await recs.goto();
      await showOnly(`${PREFIX}${stamp}_home`);
      expect(await recs.hasRow(mine), `"${home.name}" no se ve en "${other.name}"`).toBe(false);
    } finally {
      await recs.goto().catch(() => undefined);
      await shell.switchDomain(home.name, home.id).catch(() => undefined);
    }
  });
});
