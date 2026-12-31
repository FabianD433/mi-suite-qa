/**
 * DatAscend (QA Regression) – Integridad del esquema de Studio por API: relaciones, atributos, permisos y enlaces de archivos.
 *
 * Casos del Test Run "Regression Test - DatAscend V 1.6.0": TR0742, TR0743, TR0802, TR0908, TR1201, TR1436, TR1443 y TR1594.
 * Solo nightly (`@studio-schema`, con `DATASCEND_ALLOW_SCHEMA_CHANGES=true`): crea y borra entidades.
 *
 * Los casos manuales son de UI. Aquí se comprueba lo que guarda y rechaza el backend. Queda para E2E:
 *  - TR0742, TR0743 y TR0802: el aviso en el modal "Add Relation" y que "Continue" quede deshabilitado.
 *  - TR0908: que "Show as option", los filtros y el desplegable de columnas reflejen el cambio, y el aviso al borrar.
 *  - TR1436: los toggles de la pestaña Permissions. TR1443: el modal de confirmación y el formulario sin el campo.
 *  - TR1594: que la vista del registro pinte la imagen (cubierto en TR1587, entities-user-flows.spec.ts).
 *
 * Comportamiento verificado (2026-12-31):
 *  - 1:1 (TR1201): vincular a un segundo registro responde 200 y MUEVE el vínculo; el anterior queda sin él. Nunca hay dos dueños,
 *    tampoco con peticiones simultáneas. Lo que confunde es `<relación>_id`, que conserva el id anterior (BUG-18a): por eso aquí
 *    el vínculo se lee con `enriched=true`, desde el otro lado y con el filtro.
 *  - N:M (TR0743): la identidad de la relación incluye su nombre. Otra N:M entre las mismas entidades con otro nombre se acepta
 *    (200) y usa su propia tabla intermedia, así que los vínculos no se mezclan. En 1:N, otro nombre con las mismas claves da 400.
 *  - Permisos (TR1436): Studio usa `POST /entities/{id}/permissions`. Con `active: false` solo cambia el rol indicado, a diferencia
 *    de `POST /data-studio/{roleId}/permission` (BUG-16).
 *
 * DATOS: entidades `qa_api_ent_<ts>_*`, roles `qa_api_role_<ts>_*` y un usuario `qa_api_<ts>_*`. Todo se borra y se verifica en
 * `afterAll`. Si una ejecución se interrumpe, data-integrity.api.spec.ts barre esos mismos prefijos pasada una hora.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_URL, credentials } from '../support/datascend';
import { activeTargetEnv } from '../support/env';
import { loginWithRetry } from '../support/session';
import { deleteOrInactivateUser } from '../support/userFixtures';

const ENABLED = process.env.DATASCEND_ALLOW_SCHEMA_CHANGES === 'true' && activeTargetEnv() === 'qaregression';
const ACTIVE = 'version=active';
const stamp = Date.now();

type Data = Record<string, any>;
interface Res {
  status: number;
  json: any;
  text: string;
}
interface Relation {
  relationName: string;
  relationshipType: string;
  label: string;
  lEntity: string;
  lKey: string;
  localName: string;
  rEntity: string;
  rKey: string;
  foreignName: string;
  foreignLabel: string;
}

let token = '';
let domain = '';
/** Lo creado en esta ejecución, por borrar. */
const temp = { entities: new Map<string, string>(), roles: [] as string[], users: [] as string[], files: [] as { id: string; entity: string; record: string }[] };

// ── API ─────────────────────────────────────────────────────────────────────────

/** `as: ''` envía la petición sin sesión. */
async function call(method: string, path: string, body?: unknown, as = token): Promise<Res> {
  const res = await fetch(`${BASE_URL}/api/v1${path}`, {
    method,
    redirect: 'manual',
    headers: { ...(as ? { Authorization: `Bearer ${as}` } : {}), 'Content-Type': 'application/json', ...(domain ? { domain } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(180_000), // BUG-12: el alta de una entidad puede tardar ~125 s
  }).catch((e: Error) => {
    throw new Error(`${method} ${path}: ${e.message}`, { cause: e });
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

async function ok(what: string, request: Promise<Res>): Promise<any> {
  const r = await request;
  expect(r.status, `${what}: ${r.text.slice(0, 300)}`).toBeLessThan(300);
  return r.json?.data;
}
const first = (data: any) => [data].flat()[0];

const field = (name: string, type = 'string', extra: Data = {}) => ({ name, label: name, type, required: false, indexable: false, editable: true, comments: '', len: 0, size: 0, ...extra });

async function createEntity(key: string, extra: ReturnType<typeof field>[] = [], properties: Data = {}): Promise<string> {
  const name = `qa_api_ent_${stamp}_${key}`;
  temp.entities.set(name, '');
  const r = await call('POST', `/entities/?${ACTIVE}`, {
    object_name: name,
    object_label: name,
    listAs: ['title'],
    fields: [field('id', 'integer', { required: true, indexable: true, editable: false }), field('title', 'string', { required: true, indexable: true }), ...extra],
  });
  const id = (await ok('listar entidades', call('GET', `/entities/?${ACTIVE}`))).find((e: Data) => e.objectName === name)?.id ?? '';
  expect(id, `crear ${name}: ${r.status} ${r.text.slice(0, 200)}`).not.toBe('');
  temp.entities.set(name, id);
  if (Object.keys(properties).length) await ok('propiedades', update(id, { properties }));
  return id;
}
/** La petición que envía Studio al guardar el panel de la entidad. */
const update = (entity: string, body: Data) => call('PUT', `/entities/${entity}?${ACTIVE}`, body);
const fieldNames = async (entity: string): Promise<string[]> => (await ok('atributos', call('GET', `/entities/${entity}/fields?${ACTIVE}`))).map((f: Data) => f.name);

// ── Relaciones y vínculos ───────────────────────────────────────────────────────

const relation = (relationshipType: string, from: string, lKey: string, to: string, rKey: string, name: string): Relation => ({
  relationName: `${from}.${lKey}_${to}.${rKey}${relationshipType === 'many-to-many' ? `_${name}` : ''}`,
  relationshipType,
  label: name,
  lEntity: from,
  lKey,
  localName: name,
  rEntity: to,
  rKey,
  foreignName: `${name}_inv`,
  foreignLabel: `${name}_inv`,
  ...(relationshipType === 'many-to-many' ? { joinEntity: `qa_api_join_${stamp}_${name}`, joinLKey: 'id', joinRKey: 'id' } : {}),
});
const addRelations = (...data: Relation[]) => update(data[0].lEntity, { relationships: data.map((d) => ({ operation: 'add', data: d })) });
const relationsOf = async (entity: string): Promise<Relation[]> => ok('relaciones', call('GET', `/entities/${entity}/relationships?${ACTIVE}`));

const addRecord = async (entity: string, data: Data): Promise<string> => first(await ok(`alta de ${data.title}`, call('POST', `/entities/${entity}?${ACTIVE}`, data))).id;
const link = (id: string) => [{ record: { id }, operation: 'add' }];
const patch = (entity: string, id: string, data: Data, as?: string) => call('PATCH', `/entities/${entity}?${ACTIVE}&filter%5Bid%5D=${id}`, data, as);
const read = async (entity: string, id: string): Promise<Data> => first(await ok(`leer ${id}`, call('GET', `/entities/${entity}/${id}?${ACTIVE}&enriched=true`))).data;
/** Ids vinculados: la API devuelve un objeto si hay uno, una lista si hay varios y null si no hay. */
const linked = (data: Data, name: string): string[] => [data[name] ?? []].flat().map((r: Data) => r.id).sort();
/** Registros cuya relación `name` apunta a `target`, con el filtro de la tabla. */
const filterBy = async (entity: string, name: string, target: string): Promise<string[]> =>
  (await ok('filtrar', call('GET', `/entities/${entity}?${ACTIVE}&limit=50&page=1&key=${name}&operator=eq&value=${target}&condition=AND&open_parens=0&close_parens=0`))).map((r: Data) => r.id).sort();

// ── Limpieza ────────────────────────────────────────────────────────────────────

/** Un borrado fallido no detiene el resto; al final falla con la lista de lo que haya quedado, en una línea. */
async function cleanup(): Promise<void> {
  const left: string[] = [];
  const step = (what: string, fn: () => Promise<string | void>) =>
    fn().then(
      (problem) => void (problem && left.push(`${what}: ${problem.replace(/\s+/g, ' ').slice(0, 200)}`)),
      (e: Error) => void left.push(`${what}: ${e.message.replace(/\s+/g, ' ').slice(0, 200)}`),
    );
  const entities = async () => (await ok('listar entidades', call('GET', `/entities/?${ACTIVE}`))).filter((e: Data) => temp.entities.has(e.objectName)) as { id: string; objectName: string }[];

  for (const id of temp.users) {
    await step(`usuario ${id}`, async () => {
      const r = await deleteOrInactivateUser(id, { token });
      if (r.outcome === 'failed') return r.detail;
    });
  }
  for (const id of temp.roles) {
    await step(`rol ${id}`, async () => {
      const r = await call('DELETE', `/roles/${id}`);
      if ((await call('GET', `/roles/${id}`)).status !== 404) return `sigue existiendo (DELETE → ${r.status} ${r.text})`;
    });
  }
  // Antes que su registro y su entidad: después la API responde 409 y el archivo ya no se puede borrar.
  for (const { id, entity, record } of temp.files) {
    await step(`archivo ${id}`, async () => {
      if (record) await ok('vaciar el campo', patch(entity, record, { photo: null }));
      const r = await call('DELETE', `/files/${id}/discard`);
      if (r.status !== 204) return `${r.status} ${r.text}`;
    });
  }
  // Por nombre: así también se borra una entidad cuya alta respondió con error pero llegó a crearse.
  await step('registros', async () => {
    for (const { id } of await entities()) {
      for (const r of await ok('registros', call('GET', `/entities/${id}?${ACTIVE}&limit=500&page=1`))) await call('DELETE', `/entities/${id}/${r.id}?${ACTIVE}`);
    }
  });
  await step('entidades', async () => {
    const all = await entities();
    for (const e of all) await step(`entidad ${e.objectName}`, async () => void (await ok('borrar', call('DELETE', `/entities/?${ACTIVE}&entities=${e.id}`))));
    const rest = (await entities()).map((e) => e.objectName);
    const orphans = (await ok('objetos de permisos', call('GET', '/roles/objects'))).map((o: Data) => o.item).filter((item: string) => temp.entities.has(item));
    if (rest.length || orphans.length) return `quedan ${rest.join(', ')} · objetos de permisos ${orphans.join(', ')}`;
  });
  if (left.length) throw new Error(`Limpieza incompleta: ${left.join(' · ')}`);
}

// ────────────────────────────────────────────────────────────────────────────────

describe.skipIf(!ENABLED)('Studio por API · integridad de relaciones, permisos y archivos @studio-schema', () => {
  beforeAll(async () => {
    const { email, password } = credentials();
    token = await loginWithRetry(email, password);
    const me = await ok('perfil', call('GET', '/users/me'));
    domain = me.domains.find((d: Data) => d.active !== false && !d.name.startsWith('qa_'))?.id ?? '';
    expect(domain, 'dominio activo de la cuenta de QA').not.toBe('');
  }, 60_000);

  afterAll(async () => {
    if (token) await cleanup();
  }, 300_000);

  // ── Enlaces de archivos: primera parte ─────────────────────────────────────────

  /** Enlaces firmados de la imagen y cuándo se pidieron. Caducan mientras corren los demás casos. */
  const links = { fileId: '', urls: {} as Record<'view-url' | 'view' | 'download-url', string>, at: 0 };

  /** Pide los tres enlaces firmados de un archivo. `view` es la dirección de la imagen en la app, que redirige al firmado. */
  async function signedLinks(fileId: string): Promise<typeof links.urls> {
    const [view, download] = [await call('GET', `/files/${fileId}/view-url`), await call('GET', `/files/${fileId}/download-url`)];
    expect([view.status, download.status], 'pedir los enlaces').toEqual([200, 200]);
    const redirect = await fetch(`${BASE_URL}/api/v1/files/${fileId}/view`, { redirect: 'manual', headers: { Authorization: `Bearer ${token}`, domain } });
    expect(redirect.status, 'redirección de /view').toBe(302);
    return { 'view-url': view.json.url, view: redirect.headers.get('location') ?? '', 'download-url': download.json.url };
  }

  it('TR1594 – el enlace firmado de una imagen abre sin sesión, dura 5 minutos como máximo y no se puede alterar', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    // Sin historial: una revisión retendría para siempre el archivo (`DELETE /files/<id>/discard` → 409).
    const entity = await createEntity('files', [field('photo', 'image')], { revisionTracking: false });

    // Subida por partes, como hace el formulario.
    const sign = async (body: Data) => {
      const r = await call('POST', '/files/multipart/sign', body);
      expect(r.status, `firmar ${body.method}: ${r.text.slice(0, 200)}`).toBe(200);
      return r.json as { fileId: string; key: string; url: string; headers: Record<string, string> };
    };
    const init = await sign({ method: 'POST', entity_id: entity, field_name: 'photo', original_name: 'qa_api.png', content_type: 'image/png', expected_size_bytes: png.length });
    const file = { id: init.fileId, entity, record: '' };
    temp.files.push(file);
    const xml = await (await fetch(init.url, { method: 'POST', headers: init.headers })).text();
    const uploadId = xml.match(/<UploadId>(.*?)</)?.[1];
    expect(uploadId, xml.slice(0, 200)).toBeDefined();
    const part = await sign({ method: 'PUT', key: init.key, upload_id: uploadId, part_number: 1, part_length_bytes: png.length });
    const etag = (await fetch(part.url, { method: 'PUT', headers: part.headers, body: png })).headers.get('etag');
    const complete = await sign({ method: 'POST', key: init.key, upload_id: uploadId });
    const body = `<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>${etag}</ETag></Part></CompleteMultipartUpload>`;
    expect((await fetch(complete.url, { method: 'POST', headers: complete.headers, body })).status, 'completar la subida').toBe(200);
    await ok('confirmar', call('POST', `/files/multipart/${init.fileId}/confirm`));
    const record = await addRecord(entity, { title: 'qa_api_foto', photo: init.fileId });
    file.record = record;
    expect((await read(entity, record)).photo).toBe(init.fileId);

    const urls = await signedLinks(init.fileId);
    const at = Date.now();
    for (const [what, url] of Object.entries(urls)) {
      const seconds = Number(new URL(url).searchParams.get('X-Amz-Expires'));
      expect(seconds, `${what}: caducidad en segundos`).toBeGreaterThan(0);
      expect(seconds, `${what}: caducidad en segundos`).toBeLessThanOrEqual(300);
      const res = await fetch(url);
      expect([res.status, res.headers.get('content-type')], `${what} recién emitido, sin sesión`).toEqual([200, 'image/png']);
      expect(Buffer.from(await res.arrayBuffer()).equals(png), `${what}: contenido`).toBe(true);

      const longer = new URL(url);
      longer.searchParams.set('X-Amz-Expires', '86400');
      expect((await fetch(longer)).status, `${what} con la caducidad alterada`).toBe(403);
      const unsigned = new URL(url);
      unsigned.search = '';
      expect((await fetch(unsigned)).status, `${what} sin firma`).toBe(403);
    }
    for (const path of ['view', 'view-url', 'download', 'download-url']) expect((await call('GET', `/files/${init.fileId}/${path}`, undefined, '')).status, `/${path} sin sesión`).toBe(403);
    Object.assign(links, { fileId: init.fileId, urls, at });
  }, 300_000);

  // ── Relaciones ─────────────────────────────────────────────────────────────────

  describe('Relaciones duplicadas y atributo de origen', () => {
    let a = '';
    let b = '';
    let c = '';
    const schema = async () => ({ a: await relationsOf(a), b: await relationsOf(b), c: await relationsOf(c), fields: await fieldNames(a) });

    beforeAll(async () => {
      a = await createEntity('a', [field('origen')]);
      b = await createEntity('b');
      c = await createEntity('c');
    }, 600_000);

    /** El rechazo no cambia nada en ninguna de las entidades. */
    async function expectRejected(what: string, request: () => Promise<Res>, message: string): Promise<void> {
      const before = await schema();
      const r = await request();
      expect([r.status, r.json?.message], what).toEqual([400, message]);
      expect(await schema(), `${what}: el esquema no cambia`).toEqual(before);
    }
    const DUPLICATED = 'Relationship already exists between the entities';
    const SAME_SOURCE = 'A relationship with the same l_entity and l_key already exists';

    it('TR0742 – una relación 1:N repetida se rechaza, también con otro nombre, y la original sigue funcionando', async () => {
      const original = relation('one-to-many', a, 'id', b, 'padre_id', 'hijos');
      await ok('crear 1:N', addRelations(original));
      const [parent, child] = [await addRecord(a, { title: 'padre' }), await addRecord(b, { title: 'hijo' })];
      await ok('vincular', patch(b, child, { hijos_inv: link(parent) }));

      await expectRejected('idéntica', () => addRelations(original), DUPLICATED);
      await expectRejected('mismas claves, otro nombre', () => addRelations({ ...original, localName: 'hijos2', label: 'hijos2', foreignName: 'hijos2_inv', foreignLabel: 'hijos2_inv' }), DUPLICATED);
      expect(linked(await read(b, child), 'hijos_inv'), 'el vínculo sigue').toEqual([parent]);
      expect(await filterBy(b, 'hijos_inv', parent)).toEqual([child]);
    }, 120_000);

    it('TR0743 – una relación N:M repetida se rechaza, y la original sigue funcionando', async () => {
      const original = relation('many-to-many', a, 'id', b, 'id', 'varios');
      await ok('crear N:M', addRelations(original));
      const [left, right] = [await addRecord(a, { title: 'izquierda' }), await addRecord(b, { title: 'derecha' })];
      await ok('vincular', patch(a, left, { varios: link(right) }));

      await expectRejected('idéntica', () => addRelations(original), DUPLICATED);
      expect([linked(await read(a, left), 'varios'), linked(await read(b, right), 'varios_inv')], 'el vínculo sigue en los dos lados').toEqual([[right], [left]]);
    }, 120_000);

    it('TR0802 – un atributo que ya es origen de una relación no se puede reutilizar hacia otra entidad', async () => {
      // `origen` ya existía como atributo; `nuevo_id` lo crea la propia relación.
      for (const key of ['origen', 'nuevo_id']) {
        await ok(`crear M:1 desde ${key}`, addRelations(relation('many-to-one', a, key, b, 'id', `${key}_b`)));
        await expectRejected(`${key} hacia otra entidad`, () => addRelations(relation('many-to-one', a, key, c, 'id', `${key}_c`)), SAME_SOURCE);
      }
      // Las dos en la misma petición: es atómica, así que tampoco se guarda la primera.
      await expectRejected('en la misma petición', () => addRelations(relation('many-to-one', a, 'doble_id', b, 'id', 'doble_b'), relation('many-to-one', a, 'doble_id', c, 'id', 'doble_c')), SAME_SOURCE);
      expect(await relationsOf(c)).toEqual([]);
    }, 120_000);
  });

  describe('Cambios de esquema con registros vinculados', () => {
    let a = '';
    let b = '';
    let dueno: Relation;
    /** b1 y b2 son los destinos; a1 y a2 apuntan a b1 con las dos relaciones. */
    const id = { a1: '', a2: '', b1: '', b2: '' };

    beforeAll(async () => {
      a = await createEntity('links', [field('nota'), field('sobra')]);
      b = await createEntity('target');
      dueno = relation('many-to-one', a, 'dueno_id', b, 'id', 'dueno');
      await ok('crear relaciones', addRelations(dueno, relation('many-to-many', a, 'id', b, 'id', 'grupo')));
      for (const k of ['b1', 'b2'] as const) id[k] = await addRecord(b, { title: k });
      for (const k of ['a1', 'a2'] as const) {
        id[k] = await addRecord(a, { title: k, nota: `nota ${k}`, sobra: `sobra ${k}` });
        await ok('vincular', patch(a, id[k], { dueno: link(id.b1), grupo: link(id.b1) }));
      }
    }, 600_000);

    /** Vínculos de a1 y a2 vistos desde los dos lados y con el filtro. */
    async function expectLinksKept(): Promise<void> {
      const both = [id.a1, id.a2].sort();
      for (const k of ['a1', 'a2'] as const) {
        const data = await read(a, id[k]);
        expect([linked(data, 'dueno'), linked(data, 'grupo')], `vínculos de ${k}`).toEqual([[id.b1], [id.b1]]);
      }
      const target = await read(b, id.b1);
      expect([linked(target, 'dueno_inv'), linked(target, 'grupo_inv'), await filterBy(a, 'dueno', id.b1)], 'desde b1').toEqual([both, both, both]);
    }

    it('TR0908 – añadir un atributo y cambiar la etiqueta y el nombre de otro conserva los vínculos y los valores', async () => {
      await expectLinksKept();
      await ok('añadir', update(a, { fields: [{ operation: 'add', data: field('new_attribute', 'string', { label: 'New Attribute' }) }] }));
      await expectLinksKept();
      await ok('etiqueta', update(a, { fields: [{ operation: 'update', target: 'nota', data: field('nota', 'string', { label: 'Nota editada' }) }] }));
      await ok('nombre', update(a, { fields: [{ operation: 'update', target: 'nota', data: field('nota_final', 'string', { label: 'Nota editada' }) }] }));
      await expectLinksKept();

      const names = await fieldNames(a);
      expect(names).toEqual(expect.arrayContaining(['title', 'new_attribute', 'nota_final']));
      expect(names, 'el nombre anterior desaparece').not.toContain('nota');
      expect(await read(a, id.a1), 'el valor pasa al nombre nuevo').toMatchObject({ title: 'a1', nota_final: 'nota a1' });
      await ok('usar el atributo nuevo', patch(a, id.a1, { new_attribute: 'valor' }));
      expect(await read(a, id.a1)).toMatchObject({ new_attribute: 'valor' });
    }, 120_000);

    it('TR1443 – borrar un atributo lo quita del esquema y de los registros, y conserva los vínculos y los demás valores', async () => {
      const title = (await read(a, id.a2)).title;
      expect(await read(a, id.a2), 'control').toMatchObject({ sobra: 'sobra a2' });
      const before = await fieldNames(a);
      await ok('borrar', update(a, { fields: [{ operation: 'delete', target: 'sobra' }] }));

      expect(await fieldNames(a)).toEqual(before.filter((n) => n !== 'sobra'));
      for (const k of ['a1', 'a2'] as const) expect(await read(a, id[k]), k).not.toHaveProperty('sobra');
      expect((await read(a, id.a2)).title).toBe(title);
      await expectLinksKept();
    }, 120_000);

    it('TR1201 – tras pasar de M:1 a 1:1 se pueden crear vínculos y un registro nunca tiene dos dueños', async () => {
      await ok('cambiar a 1:1', update(a, { relationships: [{ operation: 'update', target: dueno.relationName, data: { ...dueno, relationshipType: 'one-to-one' } }] }));
      for (const e of [a, b]) expect((await relationsOf(e)).find((r) => r.localName === 'dueno')?.relationshipType).toBe('one-to-one');

      /** Dueños de `target` entre todos los registros de A, desde los dos lados y con el filtro. */
      const owners = async (target: string): Promise<string[]> => {
        const all: Data[] = await ok('listar', call('GET', `/entities/${a}?${ACTIVE}&limit=100&page=1`));
        const own: string[] = [];
        for (const r of all) if (linked(await read(a, r.id), 'dueno').includes(target)) own.push(r.id);
        expect([linked(await read(b, target), 'dueno_inv'), await filterBy(a, 'dueno', target)], 'los tres puntos de vista coinciden').toEqual([own.sort(), own.sort()]);
        return own;
      };
      expect(await owners(id.b1), 'el cambio de tipo limpia los vínculos').toEqual([]);

      await ok('a1 → b1', patch(a, id.a1, { dueno: link(id.b1) }));
      expect(await owners(id.b1), 'vínculo nuevo').toEqual([id.a1]);
      await ok('a2 → b1', patch(a, id.a2, { dueno: link(id.b1) }));
      expect(await owners(id.b1), 'pasa al segundo').toEqual([id.a2]);
      await ok('a1 → b1 por la clave', patch(a, id.a1, { dueno_id: id.b1 }));
      expect(await owners(id.b1), 'pasa al primero').toEqual([id.a1]);

      // Un alta desde el formulario, que envía `records/tree`.
      await ok('alta con b1', call('POST', '/entities/records/tree', { entity: a, record: { title: 'a3', dueno: link(id.b1) }, children: [] }));
      const [third] = await owners(id.b1);
      expect((await read(a, third)).title, 'pasa al registro nuevo').toBe('a3');

      // Dos a la vez: gana cualquiera de los dos, pero solo uno.
      for (let i = 0; i < 5; i++) {
        const both = await Promise.all([id.a1, id.a2].map((x) => patch(a, x, { dueno: link(id.b2) })));
        expect(both.map((r) => r.status).filter((s) => s >= 500), 'sin errores del servidor').toEqual([]);
        expect(await owners(id.b2), `simultáneas, intento ${i + 1}`).toHaveLength(1);
      }
    }, 180_000);
  });

  // ── Permisos ───────────────────────────────────────────────────────────────────

  it('TR1436 – quitar en Studio un permiso ya concedido corta el acceso del usuario al momento y no afecta a otro rol @security', async () => {
    const entity = await createEntity('perms', [field('nota')]);
    const record = await addRecord(entity, { title: 'qa_api_permisos', nota: 'inicial' });
    const createRole = async (key: string): Promise<string> => {
      const { id } = first(await ok('crear rol', call('POST', '/roles/', { item: `qa_api_role_${stamp}_${key}`, description: 'Temporal de la suite QA', dashboardCustomQuery: '' })));
      temp.roles.push(id);
      return id;
    };
    const [role, other] = [await createRole('revoked'), await createRole('other')];
    const [email, password] = [`qa_api_${stamp}_perms@yopmail.com`, `Qa!${stamp % 100000}xZ9`];
    const user = first(await ok('crear usuario', call('POST', '/users/', { firstName: 'QA', lastName: 'Permisos', email, password, active: true }))).id;
    temp.users.push(user);
    await ok('asignar dominio', call('POST', `/domains/${domain}/users/${user}`, {}));
    await ok('asignar rol', call('PUT', `/roles/${role}/users/${user}`, {}));
    const session = await loginWithRetry(email, password);

    const ACTIONS = ['Get', 'Create', 'Update', 'Delete'] as const;
    const actionIds = new Map<string, string>((await ok('acciones', call('GET', '/roles/actions'))).map((x: Data) => [x.item, x.id]));
    /** Lo que envía "Save" en la pestaña Permissions: la matriz de los dos roles. */
    const save = (granted: string[]) => {
      const row = (roleId: string, on: readonly string[]) => ACTIONS.map((x) => ({ roleId, actionId: actionIds.get(x), actionItem: x, active: on.includes(x) }));
      return ok('guardar permisos', call('POST', `/entities/${entity}/permissions?${ACTIVE}`, [...row(role, granted), ...row(other, ACTIONS)]));
    };
    const saved = async (roleId: string): Promise<string[]> =>
      (await ok('permisos', call('GET', `/entities/${entity}/permissions?${ACTIVE}`))).filter((p: Data) => p.roleId === roleId && p.active).map((p: Data) => p.actionItem).sort();
    /** Estado de cada operación con la misma sesión del usuario. */
    const access = async () => {
      const created = await call('POST', `/entities/${entity}?${ACTIVE}`, { title: 'qa_api_permisos_alta' }, session);
      // Se intenta borrar un registro desechable, para no perder el de la prueba.
      const disposable = await addRecord(entity, { title: 'qa_api_permisos_borrar' });
      return {
        Get: (await call('GET', `/entities/${entity}/${record}?${ACTIVE}`, undefined, session)).status,
        Create: created.status,
        Update: (await patch(entity, record, { nota: 'del usuario' }, session)).status,
        Delete: (await call('DELETE', `/entities/${entity}/${disposable}?${ACTIVE}`, undefined, session)).status,
      };
    };

    expect(await access(), 'sin permisos').toEqual({ Get: 403, Create: 403, Update: 403, Delete: 403 });
    await save([...ACTIONS]);
    expect(await access(), 'control: con todos').toEqual({ Get: 200, Create: 201, Update: 200, Delete: 200 });

    await ok('restaurar la nota', patch(entity, record, { nota: 'inicial' }));
    await save(['Get', 'Create']);
    expect(await saved(role)).toEqual(['Create', 'Get']);
    expect(await access(), 'sin Update ni Delete').toEqual({ Get: 200, Create: 201, Update: 403, Delete: 403 });
    expect((await read(entity, record)).nota, 'el registro no cambia').toBe('inicial');

    await save([]);
    expect(await saved(role)).toEqual([]);
    expect(await access(), 'sin ninguno').toEqual({ Get: 403, Create: 403, Update: 403, Delete: 403 });
    expect(await saved(other), 'el otro rol conserva los suyos').toEqual([...ACTIONS].sort());
  }, 300_000);

  // ── Enlaces de archivos: segunda parte (la última, para aprovechar la espera) ──

  it('TR1594 – pasados 5 minutos los mismos enlaces ya no abren la imagen, aunque el archivo sigue disponible', async () => {
    expect(links.at, 'requiere los enlaces del primer caso TR1594').toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, Math.max(0, links.at + 310_000 - Date.now())));
    for (const [what, url] of Object.entries(links.urls)) {
      const res = await fetch(url);
      expect(res.status, `${what} caducado`).toBe(403);
      expect(res.headers.get('content-type'), `${what}: no devuelve la imagen`).not.toContain('image');
      expect(await res.text(), `${what}: motivo`).toMatch(/expired/i);
    }
    // Control: lo que caduca es el enlace, no el archivo.
    for (const [what, url] of Object.entries(await signedLinks(links.fileId))) expect((await fetch(url)).status, `${what} nuevo`).toBe(200);
  }, 400_000);
});
