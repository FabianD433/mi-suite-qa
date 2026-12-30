/**
 * DatAscend (QA Regression) – Entities: relaciones entre registros (Fase 10, bloque P1). Casos TR0847–0849, TR0877, TR0891,
 * TR0896, TR0901, TR0941–0945 y TR1470 del Test Run "Regression Test - DatAscend V 1.6.0".
 *
 * Cada caso hace el flujo en la UI y comprueba por API los dos lados de la relación, y que los demás datos no cambien.
 *
 * CAMBIA EL ESQUEMA del ambiente: solo corre con `DATASCEND_ALLOW_SCHEMA_CHANGES=true` y contra QA Regression. Solo lleva
 * `@studio-schema`, así que corre en nightly y no en el push a `main`.
 *
 * Datos: tres entidades temporales `qa_e2e_rr_{a,b,c}_<ts>`, creadas por API esperando a que cada POST termine (BUG-12). Cada
 * test crea sus propios registros `qa_rr_<caso>_*`. Al terminar se borran registros y entidades, y se comprueba por API que
 * no queden entidades ni objetos de permisos. Relaciones:
 *  - A ↔ B, M:M: pestaña "Tags" en A y "Posts" en B.
 *  - C → A y C → B, M:1: "Rel A" y "Rel B" en C; pestañas "Children A" en A y "Children B" en B (1:M).
 *  - C → B, 1:1: "One B" en C y "One C" en B.
 *
 * Diferencias entre los pasos del CSV y la app, verificadas el 2026-12-30:
 *  - El alta usa `POST /entities/records/tree` y abre la vista del registro, no el listado. La edición usa PATCH, no PUT.
 *  - "Edit" y "Remove" están en el menú ⋮ de la fila, no en botones.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, startBrowser, waitUntil, type Browser, type Page } from '../support/datascend';
import { activeTargetEnv } from '../support/env';
import { TRACK_SCRIPT, resetTracking, trackedRequests, waitForRequest, waitForToast, type TrackedRequest } from '../support/network';
import { EntityRecordsPage, RECORDS_TEXT } from '../support/pages/EntityRecordsPage';
import { DISCARD_PROMPT, RecordRelationsPage, type RelatedRow, type RowState } from '../support/pages/RecordRelationsPage';
import { loggedInPage } from '../support/session';

const ENABLED = process.env.DATASCEND_ALLOW_SCHEMA_CHANGES === 'true' && activeTargetEnv() === 'qaregression';

/** Únicas entidades que este spec puede borrar. */
const TEMP_ENTITY = /^qa_e2e_rr_[abc]_(\d{13})$/;
/** Las de otra ejecución solo se borran pasado este tiempo, para no romper una que esté en curso. */
const STALE_MS = 60 * 60_000;
const stamp = Date.now();

/**
 * La app avisa con `beforeunload` si se abandona un formulario con cambios, y eso aborta la navegación del test. Se
 * neutraliza solo en este spec. Debe registrarse antes que el de la app.
 */
const NO_UNLOAD_PROMPT = `window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true);`;

type Key = 'a' | 'b' | 'c';
type Data = Record<string, unknown>;
interface Entity {
  id: string;
  objectName: string;
}
interface ApiRecord {
  id: string;
  data: Data;
}
interface Res<T = any> {
  status: number;
  json: T;
  text: string;
}

let b: Browser;
let page: Page;
let token = '';
let domain = '';
let rel: RecordRelationsPage;
const ids = {} as Record<Key, string>;
const ui = {} as Record<Key, EntityRecordsPage>;

/**
 * Lo que observa cada test normal y comprueba después su `it.fails`. Un `it.fails` pasa con CUALQUIER error, así que solo
 * contiene la aserción del defecto. Si falta el dato (el test normal falló antes o no se ejecutó), termina sin error y
 * Vitest lo marca en rojo, en vez de darlo por bueno por otro motivo.
 */
const observed: { listColumns?: string[]; staleKey?: unknown; enrichedChildren?: string[]; linkedChildren?: string[]; originEditDisabled?: boolean; partial?: { parents: number; children: string[] } } = {};

// ── API (desde Node: no depende del navegador, tampoco en la limpieza) ───────────

const ACTIVE = 'version=active';

async function call<T = any>(method: string, path: string, body?: unknown): Promise<Res<T>> {
  const res = await fetch(`${BASE_URL}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', domain },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(240_000), // BUG-12: el alta de una entidad puede tardar ~125 s
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* body no JSON */
  }
  return { status: res.status, json, text };
}

async function ok<T = any>(what: string, request: Promise<Res<T>>): Promise<T> {
  const r = await request;
  expect(r.status, `${what}: ${r.text.slice(0, 300)}`).toBeLessThan(300);
  return r.json;
}

const listEntities = async (): Promise<Entity[]> => (await ok('listar entidades', call('GET', `/entities/?${ACTIVE}`))).data;

async function createEntity(key: Key): Promise<string> {
  const name = `qa_e2e_rr_${key}_${stamp}`;
  const field = (n: string, label: string, type: string, required: boolean, editable = true) => ({ name: n, label, type, required, indexable: required, editable, comments: '', len: 0, size: 0 });
  const r = await call('POST', `/entities/?${ACTIVE}`, {
    object_name: name,
    object_label: labelOf(key),
    listAs: ['title'],
    fields: [field('id', 'id', 'integer', true, false), field('title', 'Title', 'string', true), field('note', 'Note', 'string', false)],
  });
  const id = (await listEntities()).find((e) => e.objectName === name)?.id ?? '';
  expect(id, `crear ${name}: ${r.status} ${r.text.slice(0, 200)}`).not.toBe('');
  await ok(`la tabla de ${name} existe`, call('GET', `/entities/${id}?${ACTIVE}&page=1&limit=1`));
  return id;
}

const labelOf = (key: Key) => `QA RR ${key.toUpperCase()} ${stamp}`;

interface Relation {
  type: 'many-to-many' | 'many-to-one' | 'one-to-one';
  from: Key;
  to: Key;
  key: string;
  name: string;
  label: string;
  foreignName: string;
  foreignLabel: string;
}
const RELATIONS: Relation[] = [
  { type: 'many-to-many', from: 'a', to: 'b', key: 'id', name: 'tags', label: 'Tags', foreignName: 'posts', foreignLabel: 'Posts' },
  { type: 'many-to-one', from: 'c', to: 'a', key: 'rel_a_id', name: 'rel_a', label: 'Rel A', foreignName: 'children_a', foreignLabel: 'Children A' },
  { type: 'many-to-one', from: 'c', to: 'b', key: 'rel_b_id', name: 'rel_b', label: 'Rel B', foreignName: 'children_b', foreignLabel: 'Children B' },
  { type: 'one-to-one', from: 'c', to: 'b', key: 'one_b_id', name: 'one_b', label: 'One B', foreignName: 'one_c', foreignLabel: 'One C' },
];

const addRelation = (r: Relation) =>
  ok(
    `crear la relación ${r.label}`,
    call('PUT', `/entities/${ids[r.from]}?${ACTIVE}`, {
      relationships: [
        {
          operation: 'add',
          data: {
            relationName: `${ids[r.from]}.${r.key}_${ids[r.to]}.id`,
            relationshipType: r.type,
            label: r.label,
            lEntity: ids[r.from],
            lKey: r.key,
            localName: r.name,
            rEntity: ids[r.to],
            rKey: 'id',
            foreignName: r.foreignName,
            foreignLabel: r.foreignLabel,
            ...(r.type === 'many-to-many' ? { joinEntity: `qa_e2e_rr_ab_${stamp}`, joinLKey: 'id', joinRKey: 'id' } : {}),
          },
        },
      ],
    }),
  );

/** Alta de un registro por API. `note` sirve para comprobar que las operaciones de relación no tocan otros datos. */
async function addRecord(key: Key, title: string): Promise<string> {
  const r = await ok(`alta de ${title}`, call('POST', `/entities/${ids[key]}?${ACTIVE}`, { title, note: `nota ${title}` }));
  return r.data[0].id;
}

/** Datos guardados del registro, sin resolver sus relaciones. */
const read = async (key: Key, id: string): Promise<Data> => (await ok(`leer ${id}`, call('GET', `/entities/${ids[key]}/${id}?${ACTIVE}`))).data[0].data;

/** Ids relacionados en `field`, ordenados. La API devuelve un objeto si hay uno, una lista si hay varios y nada si no hay. */
async function related(key: Key, id: string, field: string): Promise<string[]> {
  const data: Data = (await ok(`leer ${id}`, call('GET', `/entities/${ids[key]}/${id}?${ACTIVE}&enriched=true`))).data[0].data;
  return [data[field] ?? []].flat().map((r) => (r as { id: string }).id).sort();
}

/** Hijos 1:M de un registro de A, con el mismo filtro que usa la pestaña "Children A". */
async function childrenOfA(id: string): Promise<string[]> {
  const r = await ok('hijos', call('GET', `/entities/${ids.c}?${ACTIVE}&page=1&limit=100&key=rel_a&operator=eq&value=${id}&condition=AND&open_parens=0&close_parens=0`));
  return (r.data as ApiRecord[]).map((x) => x.id).sort();
}

/** Registros de la entidad cuyo título empieza por `prefix`. */
async function byPrefix(key: Key, prefix: string): Promise<ApiRecord[]> {
  const r = await ok('listar registros', call('GET', `/entities/${ids[key]}?${ACTIVE}&page=1&limit=500`));
  return (r.data as ApiRecord[]).filter((x) => String(x.data.title).startsWith(prefix));
}

const expectIntact = async (key: Key, id: string, title: string) =>
  expect(await read(key, id), `los datos de ${title} no cambian`).toMatchObject({ title, note: `nota ${title}` });

// ── Limpieza ────────────────────────────────────────────────────────────────────

const mine = (name: string) => {
  const ts = Number(name.match(TEMP_ENTITY)?.[1] ?? NaN);
  return ts === stamp || Date.now() - ts > STALE_MS;
};

/** Borra registros y entidades temporales y comprueba que no queden entidades ni objetos de permisos huérfanos. */
async function cleanup(): Promise<void> {
  // C guarda las claves hacia A y B: primero sus registros.
  const temp = (await listEntities()).filter((e) => mine(e.objectName)).sort((x, y) => y.objectName.localeCompare(x.objectName));
  for (const e of temp) {
    const list = await call('GET', `/entities/${e.id}?${ACTIVE}&page=1&limit=500`);
    for (const r of list.json?.data ?? []) await call('DELETE', `/entities/${e.id}/${r.id}?${ACTIVE}`);
  }
  for (const e of temp) {
    const del = await call('DELETE', `/entities/?${ACTIVE}&entities=${e.id}`);
    if (del.status !== 200) console.warn(`[entities-relations] DELETE ${e.objectName} → ${del.status} ${del.text.slice(0, 200)}`);
  }
  expect((await listEntities()).map((e) => e.objectName).filter(mine), 'entidades temporales sin borrar').toEqual([]);
  for (const e of temp) expect((await call('GET', `/entities/${e.id}/fields?${ACTIVE}`)).status, `${e.objectName} borrada`).toBe(404);
  const objects = (await ok('objetos de permisos', call('GET', '/roles/objects'))).data as { item: string }[];
  expect(objects.map((o) => o.item).filter(mine), 'objetos de permisos huérfanos').toEqual([]);
}

// ── UI ──────────────────────────────────────────────────────────────────────────

const rows = (state: RowState, ...recordIds: string[]): RelatedRow[] => recordIds.map((id) => ({ id, state }));
const sorted = (list: RelatedRow[]) => list.sort((x, y) => (x.id < y.id ? -1 : 1));

/** Abre la edición desde el listado (como el usuario) y espera a que cargue el registro. */
async function openEdit(key: Key, id: string, title: string): Promise<void> {
  await ui[key].goto();
  await ui[key].openEdit(id);
  await waitUntil(page, `document.querySelector('.main-content [name="title"]')?.value === ${JSON.stringify(title)}`, 20_000);
  await rel.settle();
}

async function openTab(key: Key, id: string, title: string, tab: string): Promise<void> {
  await openEdit(key, id, title);
  await rel.open(tab);
}

async function openCreate(key: Key, title: string): Promise<void> {
  await ui[key].goto();
  await ui[key].clickAdd();
  await rel.settle();
  await ui[key].fillText('title', title);
}

const writes = async (): Promise<TrackedRequest[]> => (await trackedRequests(page)).filter((r) => r.method !== 'GET');

/** "Update": comprueba que se envíe un único PATCH con 200 y el aviso de éxito. */
async function update(key: Key): Promise<void> {
  await resetTracking(page);
  await ui[key].update();
  const patch = await waitForRequest(page, 'PATCH', new RegExp(`/api/v1/entities/${ids[key]}\\?`));
  expect(patch.status, `PATCH: ${patch.resp}`).toBe(200);
  await waitForToast(page, RECORDS_TEXT.updated);
  expect((await writes()).map((r) => r.method), 'una única escritura').toEqual(['PATCH']);
}

/** "Add": comprueba que se envíe un único POST con 201 y el aviso de éxito. Devuelve el id y los datos de la respuesta. */
async function submit(key: Key): Promise<{ id: string; data: Data }> {
  await resetTracking(page);
  const id = await ui[key].submit();
  const post = await waitForRequest(page, 'POST', /\/api\/v1\/entities\/records\/tree$/);
  expect(post.status, `POST: ${post.resp}`).toBe(201);
  await waitForToast(page, RECORDS_TEXT.created);
  expect((await writes()).map((r) => r.method), 'una única escritura').toEqual(['POST']);
  // `resp` se trunca a 2000 caracteres: solo se interpreta en altas sin hijos.
  const data = post.resp && post.resp.length < 2000 ? JSON.parse(post.resp).data.record.data : {};
  return { id, data };
}

// ────────────────────────────────────────────────────────────────────────────────

describe.skipIf(!ENABLED)('Entities · relaciones entre registros @studio-schema', () => {
  beforeAll(async () => {
    b = await startBrowser();
    page = await loggedInPage(b, { initScript: `${NO_UNLOAD_PROMPT}\n${TRACK_SCRIPT}` });
    token = await page.evaluate<string>(`localStorage.getItem('token')`);
    domain = await page.evaluate<string>(
      `(() => { let d = localStorage.getItem('selectedDomain'); try { const j = JSON.parse(d); d = j?.id ?? j?.value ?? j; } catch {} return d ?? ''; })()`,
    );
    expect([token, domain].every(Boolean), 'token y dominio de la sesión').toBe(true);
    await cleanup(); // restos de ejecuciones interrumpidas
    for (const key of ['a', 'b', 'c'] as const) {
      ids[key] = await createEntity(key);
      ui[key] = new EntityRecordsPage(page, ids[key], labelOf(key));
    }
    // Una por una: cada PUT reescribe la definición de la entidad.
    for (const r of RELATIONS) await addRelation(r);
    rel = new RecordRelationsPage(page);
  }, 600_000);

  afterAll(async () => {
    try {
      if (token) await cleanup();
    } finally {
      await b?.stop();
    }
  }, 300_000);

  // ── Campos de relación (M:1) ───────────────────────────────────────────────────

  it('TR0847 – el alta con dos campos de relación guarda los dos vínculos y el listado muestra sus nombres', async () => {
    const [a1, b1] = [await addRecord('a', 'qa_rr_847_a'), await addRecord('b', 'qa_rr_847_b')];
    await openCreate('c', 'qa_rr_847_c');
    await ui.c.pickRelated('rel_a', 'qa_rr_847_a');
    await ui.c.pickRelated('rel_b', 'qa_rr_847_b');
    expect([await ui.c.relatedLabel('rel_a'), await ui.c.relatedLabel('rel_b')]).toEqual(['qa_rr_847_a', 'qa_rr_847_b']);
    const { id, data } = await submit('c');
    expect(data, 'la respuesta incluye los ids').toMatchObject({ rel_a: a1, rel_b: b1 });

    await ui.c.goto();
    expect(await ui.c.rowByColumn(id)).toMatchObject({ Title: 'qa_rr_847_c', 'Rel A': 'qa_rr_847_a', 'Rel B': 'qa_rr_847_b' });
    expect([await related('c', id, 'rel_a'), await related('c', id, 'rel_b')]).toEqual([[a1], [b1]]);
    expect([await related('a', a1, 'children_a'), await related('b', b1, 'children_b')], 'lado inverso').toEqual([[id], [id]]);
    await expectIntact('a', a1, 'qa_rr_847_a');
    await expectIntact('b', b1, 'qa_rr_847_b');
  });

  it('TR0848 – cambiar una relación de un registro la sustituye y conserva la otra y los demás datos', async () => {
    const [a1, b1, b2] = [await addRecord('a', 'qa_rr_848_a'), await addRecord('b', 'qa_rr_848_b1'), await addRecord('b', 'qa_rr_848_b2')];
    const c1 = await addRecord('c', 'qa_rr_848_c');
    const link = (id: string) => [{ record: { id }, operation: 'add' }];
    await ok('vincular', call('PATCH', `/entities/${ids.c}?${ACTIVE}&filter%5Bid%5D=${c1}`, { rel_a: link(a1), rel_b: link(b1) }));
    expect([await related('c', c1, 'rel_a'), await related('c', c1, 'rel_b')], 'estado inicial').toEqual([[a1], [b1]]);

    await openEdit('c', c1, 'qa_rr_848_c');
    expect([await ui.c.relatedLabel('rel_a'), await ui.c.relatedLabel('rel_b')], 'valores cargados').toEqual(['qa_rr_848_a', 'qa_rr_848_b1']);
    await ui.c.pickRelated('rel_b', 'qa_rr_848_b2');
    expect([await ui.c.relatedLabel('rel_a'), await ui.c.relatedLabel('rel_b')]).toEqual(['qa_rr_848_a', 'qa_rr_848_b2']);
    await update('c');

    await ui.c.goto();
    expect(await ui.c.rowByColumn(c1)).toMatchObject({ 'Rel A': 'qa_rr_848_a', 'Rel B': 'qa_rr_848_b2' });
    expect([await related('c', c1, 'rel_a'), await related('c', c1, 'rel_b')]).toEqual([[a1], [b2]]);
    expect([await related('b', b1, 'children_b'), await related('b', b2, 'children_b')], 'lado inverso: sale de B1 y entra en B2').toEqual([[], [c1]]);
    await expectIntact('c', c1, 'qa_rr_848_c');
  });

  it('TR0849 – el alta sin relaciones guarda null en las dos y el listado las muestra vacías', async () => {
    await openCreate('c', 'qa_rr_849_c');
    expect([await ui.c.relatedLabel('rel_a'), await ui.c.relatedLabel('rel_b')], 'sin valor').toEqual(['', '']);
    const { id, data } = await submit('c');
    expect(data, 'null explícito en la respuesta').toMatchObject({ title: 'qa_rr_849_c', rel_a: null, rel_b: null });
    expect(await read('c', id), 'null guardado').toMatchObject({ title: 'qa_rr_849_c', rel_a: null, rel_b: null });

    await ui.c.goto();
    expect(await ui.c.rowByColumn(id)).toMatchObject({ Title: 'qa_rr_849_c', 'Rel A': '', 'Rel B': '' });
  });

  // ── 1:M y 1:1 ──────────────────────────────────────────────────────────────────

  it('TR0877 – 1:M: agregar dos hijos existentes desde el padre los vincula, y otro hijo no se ve afectado', async () => {
    const a1 = await addRecord('a', 'qa_rr_877_a');
    const [c1, c2, other] = [await addRecord('c', 'qa_rr_877_c1'), await addRecord('c', 'qa_rr_877_c2'), await addRecord('c', 'qa_rr_877_otro')];
    await openTab('a', a1, 'qa_rr_877_a', 'Children A');
    expect([await rel.rows(), await rel.canSearch(), await rel.canCreate()], 'pestaña vacía, con buscador y "+"').toEqual([[], true, true]);
    await rel.addExisting('qa_rr_877_c1');
    expect(await rel.rows()).toEqual(rows('added', c1));
    await rel.addExisting('qa_rr_877_c2');
    expect(await rel.rows()).toEqual(sorted(rows('added', c1, c2)));
    expect([await related('c', c1, 'rel_a'), await related('c', c2, 'rel_a')], 'nada se guarda antes de "Update"').toEqual([[], []]);
    await update('a');

    await openEdit('a', a1, 'qa_rr_877_a');
    expect(await rel.counter('Children A')).toBe(2);
    await rel.open('Children A');
    expect(await rel.rows(), 'persisten al reabrir').toEqual(sorted(rows('saved', c1, c2)));
    expect(await childrenOfA(a1)).toEqual([c1, c2].sort());
    expect([await related('c', c1, 'rel_a'), await related('c', c2, 'rel_a'), await related('c', other, 'rel_a')]).toEqual([[a1], [a1], []]);
    for (const [id, title] of [[c1, 'qa_rr_877_c1'], [c2, 'qa_rr_877_c2'], [other, 'qa_rr_877_otro']]) await expectIntact('c', id, title);
    [observed.linkedChildren, observed.enrichedChildren] = [[c1, c2].sort(), await related('a', a1, 'children_a')];
  });

  // BUG-18b (tests/APIs/BACKEND_BUGS_REPORT.md; 2026-12-30): vincular desde el padre guarda `rel_a` en el hijo, pero no su
  // clave `rel_a_id`, y la lectura del padre con `enriched=true` no devuelve esos hijos. Vinculando desde el hijo (TR0847) o
  // al crearlos juntos (TR1470) sí. Cuando se corrija, este test fallará: cambiar `it.fails` por `it`.
  it.fails('TR0877b – la API devuelve los hijos al leer el padre con enriched=true (BUG-18b: hoy no los incluye)', () => {
    if (observed.enrichedChildren === undefined) return;
    expect(observed.enrichedChildren).toEqual(observed.linkedChildren);
  });

  it('TR0891 – 1:1: se asigna un único registro y, al asignarlo a otro, deja de estar en el anterior', async () => {
    const [b1, b2] = [await addRecord('b', 'qa_rr_891_b1'), await addRecord('b', 'qa_rr_891_b2')];
    const [c1, c2] = [await addRecord('c', 'qa_rr_891_c1'), await addRecord('c', 'qa_rr_891_c2')];

    // Asignación: el control solo guarda un valor; elegir otro sustituye al anterior.
    await openEdit('c', c1, 'qa_rr_891_c1');
    expect(await ui.c.relatedLabel('one_b'), 'empieza vacío').toBe('');
    await ui.c.pickRelated('one_b', 'qa_rr_891_b2');
    await ui.c.pickRelated('one_b', 'qa_rr_891_b1');
    expect(await ui.c.relatedLabel('one_b'), 'un solo valor').toBe('qa_rr_891_b1');
    await update('c');
    expect([await related('c', c1, 'one_b'), await related('b', b1, 'one_c'), await related('b', b2, 'one_c')]).toEqual([[b1], [c1], []]);

    // Reasignación: B1 pasa de C1 a C2.
    await openEdit('c', c2, 'qa_rr_891_c2');
    await ui.c.pickRelated('one_b', 'qa_rr_891_b1');
    await update('c');
    expect([await related('c', c1, 'one_b'), await related('c', c2, 'one_b'), await related('b', b1, 'one_c')], 'B1 solo está en C2').toEqual([[], [b1], [c2]]);
    await ui.c.goto();
    expect([(await ui.c.rowByColumn(c1))?.['One B'], (await ui.c.rowByColumn(c2))?.['One B']], 'listado').toEqual(['', 'qa_rr_891_b1']);
    await expectIntact('c', c1, 'qa_rr_891_c1');
    await expectIntact('b', b1, 'qa_rr_891_b1');
    observed.staleKey = (await read('c', c1)).one_b_id ?? null;
  });

  // BUG-18a (tests/APIs/BACKEND_BUGS_REPORT.md; 2026-12-30): al reasignar B1, `one_b` de C1 queda en null, pero su clave
  // `one_b_id` sigue apuntando a B1. Cuando se corrija, este test fallará: cambiar `it.fails` por `it`.
  it.fails('TR0891b – la reasignación 1:1 también vacía la clave del registro anterior (BUG-18a: hoy conserva el id)', () => {
    if (observed.staleKey === undefined) return;
    expect(observed.staleKey).toBeNull();
  });

  // ── M:M ────────────────────────────────────────────────────────────────────────

  it('TR0941 / TR0943 – M:M: asociar un registro existente persiste y se ve desde los dos lados', async () => {
    const [a1, b1, b2] = [await addRecord('a', 'qa_rr_941_a1'), await addRecord('b', 'qa_rr_941_b1'), await addRecord('b', 'qa_rr_941_b2')];
    await openTab('a', a1, 'qa_rr_941_a1', 'Tags');
    expect(await rel.rows()).toEqual([]);
    await rel.addExisting('qa_rr_941_b1');
    expect(await rel.rows(), 'pendiente de guardar').toEqual(rows('added', b1));
    await update('a');
    // `update()` vuelve en cuanto cambia la ruta: la tabla carga después.
    await ui.a.waitForLoaded();
    await waitUntil(page, `document.querySelector('.main-content [id="row-${a1}"]')`, 15_000);
    observed.listColumns = await ui.a.columns();

    await openTab('a', a1, 'qa_rr_941_a1', 'Tags');
    expect(await rel.rows(), 'persiste al reabrir').toEqual(rows('saved', b1));
    await openTab('b', b1, 'qa_rr_941_b1', 'Posts');
    expect(await rel.rows(), 'TR0943: B1 muestra A1').toEqual(rows('saved', a1));

    expect([await related('a', a1, 'tags'), await related('b', b1, 'posts'), await related('b', b2, 'posts')]).toEqual([[b1], [a1], []]);
    await expectIntact('a', a1, 'qa_rr_941_a1');
    await expectIntact('b', b1, 'qa_rr_941_b1');
  });

  // PENDIENTE de confirmar con producto (qaregression, 2026-12-30): TR0941, TR0942 y TR0944 piden que el listado muestre la
  // columna de la relación M:M. Ni está en la tabla ni la ofrecen "Show Columns" o el layout Table. Si es por diseño, quitar
  // este test y corregir los casos; si se añade la columna, fallará: cambiar `it.fails` por `it`.
  it.fails('TR0941b – el listado muestra una columna con la relación M:M (pendiente de confirmar: hoy no existe)', () => {
    if (observed.listColumns === undefined) return;
    expect(observed.listColumns).toContain('Tags');
  });

  it('TR0942 – M:M: asociar varios registros en la misma edición los guarda todos', async () => {
    const a2 = await addRecord('a', 'qa_rr_942_a2');
    const [b2, b3] = [await addRecord('b', 'qa_rr_942_b2'), await addRecord('b', 'qa_rr_942_b3')];
    await openTab('a', a2, 'qa_rr_942_a2', 'Tags');
    await rel.addExisting('qa_rr_942_b2');
    await rel.addExisting('qa_rr_942_b3');
    expect(await rel.rows()).toEqual(sorted(rows('added', b2, b3)));
    await update('a');

    await openEdit('a', a2, 'qa_rr_942_a2');
    expect(await rel.counter('Tags')).toBe(2);
    await rel.open('Tags');
    expect(await rel.rows(), 'persisten al reabrir').toEqual(sorted(rows('saved', b2, b3)));
    expect(await related('a', a2, 'tags')).toEqual([b2, b3].sort());
    expect([await related('b', b2, 'posts'), await related('b', b3, 'posts')]).toEqual([[a2], [a2]]);
    await expectIntact('a', a2, 'qa_rr_942_a2');
  });

  it('TR0944 / TR0945 – M:M: desvincular un registro lo quita de los dos lados, sin borrarlo ni tocar los demás vínculos', async () => {
    const [a1, a2] = [await addRecord('a', 'qa_rr_944_a1'), await addRecord('a', 'qa_rr_944_a2')];
    const [b2, b3] = [await addRecord('b', 'qa_rr_944_b2'), await addRecord('b', 'qa_rr_944_b3')];
    // B2 también está en A1: ese vínculo debe sobrevivir.
    for (const id of [a1, a2]) {
      const tags = [b2, b3].map((x) => ({ record: { id: x }, operation: 'add' }));
      await ok('vincular', call('PATCH', `/entities/${ids.a}?${ACTIVE}&filter%5Bid%5D=${id}`, { tags }));
    }
    expect([await related('a', a2, 'tags'), await related('b', b2, 'posts')], 'estado inicial').toEqual([[b2, b3].sort(), [a1, a2].sort()]);

    await openTab('a', a2, 'qa_rr_944_a2', 'Tags');
    expect(await rel.rows()).toEqual(sorted(rows('saved', b2, b3)));
    await rel.remove(b2);
    expect(await rel.rows(), 'B2 en rojo hasta guardar').toEqual(sorted([...rows('removed', b2), ...rows('saved', b3)]));
    await update('a');

    await openTab('a', a2, 'qa_rr_944_a2', 'Tags');
    expect(await rel.rows(), 'B2 ya no está').toEqual(rows('saved', b3));
    await openTab('b', b2, 'qa_rr_944_b2', 'Posts');
    expect(await rel.rows(), 'TR0945: B2 ya no muestra A2, pero sí A1').toEqual(rows('saved', a1));

    expect([await related('a', a2, 'tags'), await related('a', a1, 'tags')]).toEqual([[b3], [b2, b3].sort()]);
    expect([await related('b', b2, 'posts'), await related('b', b3, 'posts')]).toEqual([[a1], [a1, a2].sort()]);
    await expectIntact('b', b2, 'qa_rr_944_b2');
    await expectIntact('a', a2, 'qa_rr_944_a2');
  });

  // ── Recursión en formularios anidados ──────────────────────────────────────────

  it('TR0896 – M:M: desde el formulario anidado de B no se puede volver a editar el registro A de origen', async () => {
    const [a1, b1] = [await addRecord('a', 'qa_rr_896_a'), await addRecord('b', 'qa_rr_896_b')];
    await ok('vincular', call('PATCH', `/entities/${ids.a}?${ACTIVE}&filter%5Bid%5D=${a1}`, { tags: [{ record: { id: b1 }, operation: 'add' }] }));
    await openTab('a', a1, 'qa_rr_896_a', 'Tags');
    await rel.editRelated(b1, 'qa_rr_896_b');
    const path = [`Edit - ${labelOf('a')} (qa_rr_896_a)`, `Edit - ${labelOf('b')} (qa_rr_896_b)`];
    expect(await rel.breadcrumb(), 'ruta de edición').toEqual(path);
    await rel.open('Posts');
    expect(await rel.rows(), 'muestra el registro de origen').toEqual(rows('saved', a1));

    await rel.openMenu(a1);
    observed.originEditDisabled = await rel.isActionDisabled('Edit');
    await rel.clickAction('Edit').catch(() => undefined); // si algún día está deshabilitado, el clic puede rechazarse
    await page.wait(1_500);
    expect(await rel.breadcrumb(), 'no se abre un tercer nivel').toEqual(path);
    expect(await rel.rows(), 'sigue en la pestaña de B').toEqual(rows('saved', a1));
    expect([await related('a', a1, 'tags'), await related('b', b1, 'posts')], 'el vínculo no cambia').toEqual([[b1], [a1]]);
  });

  // BUG de UI (qaregression, 2026-12-30): "Edit" no hace nada sobre el registro de origen, pero se ve igual que una opción
  // activa. TR0896 pide que se vea deshabilitada. Cuando se corrija, este test fallará: cambiar `it.fails` por `it`.
  it.fails('TR0896b – "Edit" se ve deshabilitado en el registro de origen (BUG: hoy parece activo y no responde)', () => {
    if (observed.originEditDisabled === undefined) return;
    expect(observed.originEditDisabled).toBe(true);
  });

  it('TR0901 – M:M: al crear B desde el alta de A no se puede iniciar otra alta de A', async () => {
    await openCreate('a', 'qa_rr_901_a');
    await rel.open('Tags');
    expect(await rel.canCreate(), 'control: el primer nivel tiene "+"').toBe(true);
    await rel.startCreate();
    expect(await rel.breadcrumb(), 'formulario anidado').toEqual([labelOf('a'), labelOf('b')]);
    // Control: otra pestaña del mismo formulario anidado sí tiene "+".
    await rel.open('Children B');
    expect(await rel.canCreate(), 'control: "Children B" tiene "+"').toBe(true);
    await rel.open('Posts');
    expect(await rel.canCreate(), 'sin "+" para crear otro A').toBe(false);
    expect(await byPrefix('a', 'qa_rr_901_'), 'no se guarda nada').toEqual([]);
  });

  // ── Integridad de la transacción ───────────────────────────────────────────────

  it('TR1470 – los hijos nuevos son temporales: al cancelar o salir no queda nada y al guardar se crean con su padre', async () => {
    const children = ['qa_rr_1470_c1', 'qa_rr_1470_c2'];
    const saved = async () => [(await byPrefix('a', 'qa_rr_1470_')).length, (await byPrefix('c', 'qa_rr_1470_')).length];
    const fill = async () => {
      await openCreate('a', 'qa_rr_1470_a');
      await resetTracking(page);
      await rel.open('Children A');
      for (const title of children) await rel.createRelated(title);
      expect((await rel.rows()).map((r) => r.state), 'hijos temporales').toEqual(['created', 'created']);
      expect(await writes(), 'no se envía nada').toEqual([]);
      expect(await saved()).toEqual([0, 0]);
    };

    // Cancelar.
    await fill();
    const prompts: string[] = [];
    page.onDialog((d) => {
      prompts.push(d.message());
      void d.accept();
    });
    try {
      await rel.cancel();
      await waitUntil(page, `location.pathname === ${JSON.stringify(ui.a.path)}`, 15_000);
    } finally {
      page.removeAllListeners('dialog');
    }
    expect(prompts, 'avisa de los cambios sin guardar').toEqual([DISCARD_PROMPT]);
    expect(await writes(), 'cancelar no envía nada').toEqual([]);
    expect(await saved(), 'tras cancelar').toEqual([0, 0]);

    // Salir de la página sin guardar (equivale a cerrar la pestaña).
    await fill();
    await ui.a.goto();
    expect(await saved(), 'tras salir').toEqual([0, 0]);

    // Control: al guardar se crean el padre y sus dos hijos, una sola vez.
    await fill();
    const { id } = await submit('a');
    expect(await saved(), 'tras guardar').toEqual([1, 2]);
    const created = await byPrefix('c', 'qa_rr_1470_');
    expect(created.map((r) => r.data.title).sort()).toEqual(children);
    expect(await related('a', id, 'children_a')).toEqual(created.map((r) => r.id).sort());
  }, 180_000);

  it('TR1470 (API) – si un hijo no es válido, el guardado se rechaza entero y no quedan huérfanos', async () => {
    // La UI no deja añadir un hijo sin título: se fuerza con el mismo cuerpo que envía el formulario.
    const child = (record: Data) => ({ entity: ids.c, record: { id: crypto.randomUUID(), ...record }, linkToParent: { field: 'rel_a', operation: 'add' }, children: [] });
    const save = (name: string, ...children: ReturnType<typeof child>[]) => call('POST', '/entities/records/tree', { entity: ids.a, record: { title: `${name}_a` }, children });

    const control = await save('qa_rr_1470ok', child({ title: 'qa_rr_1470ok_c' }));
    expect(control.status, `control: ${control.text.slice(0, 200)}`).toBe(201);
    expect([(await byPrefix('a', 'qa_rr_1470ok')).length, (await byPrefix('c', 'qa_rr_1470ok')).length]).toEqual([1, 1]);

    const r = await save('qa_rr_1470ko', child({ title: 'qa_rr_1470ko_valido' }), child({ note: 'sin título' }));
    expect([r.status, r.json?.message]).toEqual([400, 'The field title is required']);
    const [parents, valid] = [await byPrefix('a', 'qa_rr_1470ko'), await byPrefix('c', 'qa_rr_1470ko')];
    observed.partial = { parents: parents.length, children: valid.map((x) => String(x.data.title)) };
    // Huérfano: un hijo válido sin padre. Con todo revertido o con el guardado parcial del CSV no hay ninguno.
    for (const x of valid) expect(await related('c', x.id, 'rel_a'), 'hijo con su padre').toEqual(parents.map((p) => p.id));
    const untitled = (await ok('listar C', call('GET', `/entities/${ids.c}?${ACTIVE}&page=1&limit=500`))).data as ApiRecord[];
    expect(untitled.filter((x) => !x.data.title), 'el hijo inválido no se guarda').toEqual([]);
  });

  // PENDIENTE de confirmar con producto (qaregression, 2026-12-30): el último paso de TR1470 pide conservar el padre y los
  // hijos válidos. La API lo revierte todo, y así lo documenta su OpenAPI ("rolled back if any record fails"). Si manda la
  // OpenAPI, quitar este test y corregir el caso; si manda el caso, al cambiarlo fallará: cambiar `it.fails` por `it`.
  it.fails('TR1470b – con un hijo inválido se guardan el padre y los hijos válidos (pendiente de confirmar: hoy se revierte todo)', () => {
    if (observed.partial === undefined) return;
    expect(observed.partial).toEqual({ parents: 1, children: ['qa_rr_1470ko_valido'] });
  });
});
