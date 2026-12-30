/**
 * Motor de Reports por API (`/api/v1/queries`): joins a copias de la misma entidad, permiso "solo propios", operadores,
 * agregaciones, variables, permisos y export CSV. Casos API-REP-* de docs/TEST_SUITES_STRATEGY.md (§4.4).
 *
 * Fixture estable (solo qaregression; NO se borra): entidad `QA Report Person` con las self-relations `father` y `mother`,
 * rol `QA Report OwnOnly` (Get Own + Create) y reporte `QA Report Fixture` (LEFT `@2` father, LEFT `@3` mother). Lo crea
 * `DATASCEND_ALLOW_SCHEMA_CHANGES=true node Exploratory/reports-fixture/setup.mjs`. Este spec NO cambia el esquema.
 *
 * Datos temporales, siempre con prefijo `qa_e2e_rc_<ts>`: registros en el fixture y en `testEntities().record` (que sí
 * tiene campos numéricos y de texto), reportes, un rol y dos usuarios. `afterAll` los borra y verifica que no quede nada.
 *
 * SR-BUG-02 (exploratorio de self-relations): con "solo propios", cada LEFT JOIN a una copia quitaba filas propias
 * (2 → 1 → 0). Corregido en qaregression el 2026-12-22; API-REP-02 es su regresión.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { activeTargetEnv, loadEnv, requireEnv, testEntities } from '../support/env';
import { loginWithRetry } from '../support/session';
import { cleanupStaleQaUsers, deleteOrInactivateUser } from '../support/userFixtures';
import { formatIssues } from './schemas/api.schemas';

loadEnv();

const BASE_URL = (process.env.DATASCEND_BASE_URL ?? 'https://qaregression.datascend.net').replace(/\/$/, '');
const PREFIX = 'qa_e2e_rc_';
const RUN = `${PREFIX}${Date.now()}`;
const FIXTURE = { entity: 'qa_report_person', report: 'QA Report Fixture', role: 'QA Report OwnOnly' };
/** Entidad con campos de texto y numéricos para operadores, agregaciones y variables. */
const SPRINT = testEntities().record;
const NUMBER = 'order';
/** Señales de un error crudo de la base de datos en la respuesta. */
const DB_LEAK = /syntax error|does not exist|GROUP BY clause|invalid input syntax|FROM-clause|relation "|select .* from/i;

const ExecuteSchema = z.object({
  error: z.literal(false),
  status: z.literal(200),
  message: z.string().min(1),
  data: z.array(z.object({ rows: z.array(z.record(z.string(), z.unknown())) })).length(1),
});

interface Res<T = any> {
  status: number;
  text: string;
  json: T;
}
interface Session {
  token: string;
  domain: string;
}
interface Join {
  type: 'LEFT' | 'INNER';
  alias?: string;
  alias2?: string;
  entity: string;
  field: string;
  entity2: string;
  field2: string;
}
interface Rule {
  id: string;
  field: string;
  operator: string;
  value: unknown;
  valueSource: 'value' | 'variable';
}
interface Output {
  field: string;
  returnAs: string;
}
interface Query {
  entity: string;
  joins?: Join[];
  match?: unknown;
  output: Output[];
}

async function call<T = any>(session: Partial<Session>, method: string, path: string, body?: unknown): Promise<Res<T>> {
  const res = await fetch(`${BASE_URL}/api/v1${path}`, {
    method,
    headers: {
      ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}),
      ...(session.domain ? { domain: session.domain } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  }).catch((e: Error) => {
    throw new Error(`${method} ${path}: ${e.message}`, { cause: e });
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, text, json };
}

const first = (r: Res) => (Array.isArray(r.json?.data) ? r.json.data[0] : r.json?.data);
const rule = (field: string, operator: string, value: unknown, valueSource: Rule['valueSource'] = 'value'): Rule => ({
  id: `${field}-${operator}`,
  field,
  operator,
  value,
  valueSource,
});
const all = (...rules: Rule[]) => ({ id: 'root', combinator: 'and', rules });
const direct = (field: string): Output => ({ field, returnAs: 'direct' });

// Solo qaregression tiene el fixture (docs/TEST_SUITES_STRATEGY.md, §3).
describe.skipIf(activeTargetEnv() !== 'qaregression')('Reports · motor por API @reports-critical', () => {
  let admin: Session;
  /** Usuario temporal con el rol del fixture ("Get Own" sobre QA Report Person). */
  let own: Session;
  /** Usuario temporal sin roles. */
  let nobody: Session;
  let ownId = '';
  let P = '';
  let fixtureReport = '';
  let fixtureRole = '';
  const users: string[] = [];
  const people: Record<string, string> = {};

  const name = (label: string) => `${RUN} ${label}`;
  /** Nombre sin el prefijo de la ejecución, para comparar filas de forma legible. */
  const short = (v: unknown) => (typeof v === 'string' ? v.replace(`${RUN} `, '') : v);

  async function createRecord(session: Session, entity: string, record: Record<string, unknown>): Promise<string> {
    const r = await call(session, 'POST', '/entities/records/tree', { entity, record, children: [] });
    expect(r.status, `crear registro: ${r.text.slice(0, 200)}`).toBe(201);
    return r.json.data.record.id;
  }
  const createReport = (q: Query, variables: unknown[] = []) =>
    call(admin, 'POST', '/queries', {
      name: `${RUN}_${Math.random().toString(36).slice(2, 8)}`,
      metadata: { live: false, description: '', hideHeader: false },
      queries: [
        {
          id: '1',
          name: 'Q',
          metadata: { type: 'table', width: 12, widget: { columns: [], idField: `${q.entity}.direct.id` } },
          jsonData: { joins: [], match: all(), defaultSortDirection: 'ASC', ...q },
        },
      ],
      variables,
    });
  const execute = (session: Session, reportId: string, extra = '') =>
    call(session, 'GET', `/queries/${reportId}/execute?limit=500&page=1&sorting=&sort_direction=&subQuery=0${extra}`);
  /** Guarda el reporte y lo ejecuta; devuelve las filas o falla con la respuesta. */
  async function rowsOf(session: Session, q: Query): Promise<Record<string, unknown>[]> {
    const saved = await createReport(q);
    expect(saved.status, `guardar reporte: ${saved.text.slice(0, 300)}`).toBe(201);
    return rows(await execute(session, first(saved).id));
  }
  function rows(r: Res): Record<string, unknown>[] {
    expect(r.status, `ejecutar reporte: ${r.text.slice(0, 300)}`).toBe(200);
    return r.json.data[0].rows;
  }
  /** Primer error al guardar o al ejecutar un reporte inválido. */
  async function rejection(q: Query): Promise<Res> {
    const saved = await createReport(q);
    return saved.status >= 300 ? saved : execute(admin, first(saved).id);
  }

  const join = (alias: string, field2: string, type: Join['type'] = 'LEFT', alias2?: string): Join => ({
    type,
    alias,
    ...(alias2 ? { alias2 } : {}),
    entity: P,
    field: 'id',
    entity2: P,
    field2,
  });
  const personMatch = () => all(rule(`${P}.deleted`, '=', false), rule(`${P}.name`, 'contains', RUN));
  /** `[persona, copia @2, copia @3]` ordenado por persona, solo con filas de esta ejecución. */
  const family = (list: Record<string, unknown>[], copies = ['@2', '@3']) =>
    list
      .filter((r) => String(r[`${P}.direct.name`]).startsWith(RUN))
      .map((r) => ['', ...copies].map((c) => short(r[`${P}${c}.direct.name`])))
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  const named = async (path: string, key: string) =>
    ((await call(admin, 'GET', `${path}?limit=500&page=1`)).json.data as Record<string, any>[]).filter((x) => String(x[key]).startsWith(PREFIX));
  const recordsOf = async (entity: string, field: string, text: string) => {
    const r = await call(admin, 'GET', `/entities/${entity}?version=active&limit=100&page=1&key=${field}&operator=lk&value=${encodeURIComponent(text)}&condition=AND&open_parens=0&close_parens=0`);
    expect(r.status, 'listar registros').toBe(200);
    return r.json.data as { id: string; data: Record<string, any> }[];
  };
  /** Borra reportes, registros y roles temporales que cumplan `mine` (por el timestamp del nombre). */
  async function removeTemp(mine: (value: string) => boolean): Promise<void> {
    for (const q of await named('/queries', 'name')) if (mine(q.name)) await call(admin, 'DELETE', `/queries/${q.id}`);
    for (const [entity, field] of [[P, 'name'], [SPRINT.id, SPRINT.textField]]) {
      for (const r of await recordsOf(entity, field, PREFIX)) {
        if (mine(String(r.data[field]))) await call(admin, 'DELETE', `/entities/${entity}?version=active&filter%5Bid%5D=${r.id}`);
      }
    }
    for (const role of await named('/roles/', 'item')) if (mine(role.item)) await call(admin, 'DELETE', `/roles/${role.id}`);
  }
  async function createUser(label: string): Promise<{ id: string; session: Session }> {
    const email = `${RUN}_${label}@yopmail.com`;
    const password = `Qa!${Math.random().toString(36).slice(2, 10)}A9`;
    const r = await call(admin, 'POST', '/users/', { firstName: 'QA', lastName: `Reports ${label}`, email, password, active: true });
    expect(r.status, `crear usuario: ${r.text.slice(0, 200)}`).toBe(201);
    const id = first(r).id as string;
    users.push(id);
    expect((await call(admin, 'POST', `/domains/${admin.domain}/users/${id}`, {})).status, 'asignar dominio').toBe(200);
    return { id, session: { token: await loginWithRetry(email, password), domain: admin.domain } };
  }

  beforeAll(async () => {
    const token = await loginWithRetry(requireEnv('DATASCEND_EMAIL'), requireEnv('DATASCEND_PASSWORD'));
    const domains = (await call({ token }, 'GET', '/domains/?limit=100&page=1')).json.data as { id: string; name: string; active: boolean }[];
    const domain = domains.find((d) => d.name === 'Multiplied' && d.active);
    expect(domain, 'dominio "Multiplied" activo').toBeDefined();
    admin = { token, domain: domain!.id };

    const missing = 'falta el fixture: DATASCEND_ALLOW_SCHEMA_CHANGES=true node Exploratory/reports-fixture/setup.mjs';
    const entity = (await call(admin, 'GET', '/entities/?version=active')).json.data.find((e: any) => e.objectName === FIXTURE.entity);
    expect(entity?.relationships.map((r: any) => [r.localName, r.relationshipType, r.acyclic]).sort(), missing).toEqual([
      ['father', 'many-to-one', true],
      ['mother', 'many-to-one', true],
    ]);
    P = entity.id;
    fixtureReport = (await call(admin, 'GET', '/queries?limit=500&page=1')).json.data.find((q: any) => q.name === FIXTURE.report)?.id;
    fixtureRole = (await call(admin, 'GET', '/roles/?limit=500&page=1')).json.data.find((r: any) => r.item === FIXTURE.role)?.id;
    expect([fixtureReport, fixtureRole], missing).toEqual([expect.any(String), expect.any(String)]);

    // Restos de ejecuciones abortadas hace más de una hora.
    await removeTemp((v) => Number(v.slice(PREFIX.length).match(/^\d+/)?.[0] ?? Infinity) < Date.now() - 3_600_000);
    await cleanupStaleQaUsers({ token });

    const [ownUser, plainUser] = [await createUser('own'), await createUser('nobody')];
    ownId = ownUser.id;
    own = ownUser.session;
    nobody = plainUser.session;
    expect((await call(admin, 'PUT', `/roles/${fixtureRole}/users/${ownId}`, {})).status, 'asignar rol').toBe(200);

    // Admin: Kid → Fa → GP por father, y Kid → Mo por mother. Propios: OwnA → GP (ajeno) y OwnB → OwnA (propio).
    const link = (label: string) => [{ record: { id: people[label] }, operation: 'add' }];
    const add = async (s: Session, label: string, relations: Record<string, unknown> = {}) => {
      people[label] = await createRecord(s, P, { name: name(label), ...relations });
    };
    await add(admin, 'GP');
    await add(admin, 'Mo');
    await add(admin, 'Fa', { father: link('GP') });
    await add(admin, 'Kid', { father: link('Fa'), mother: link('Mo') });
    await add(admin, 'Del');
    expect((await call(admin, 'DELETE', `/entities/${P}?version=active&filter%5Bid%5D=${people.Del}`)).status, 'soft delete').toBe(200);
    await add(own, 'OwnA', { father: link('GP') });
    await add(own, 'OwnB', { father: link('OwnA') });

    // S1..S3 con order 10, 20 y 30; S4 sin order.
    for (const [label, order, status] of [['S1', 10, 'Backlog'], ['S2', 20, 'Backlog'], ['S3', 30, 'In progress'], ['S4', undefined, 'In progress']]) {
      await createRecord(admin, SPRINT.id, { [SPRINT.textField]: name(String(label)), [NUMBER]: order, [SPRINT.statusField]: status });
    }
  });

  afterAll(async () => {
    if (!admin) return;
    try {
      if (P) await removeTemp((v) => v.startsWith(RUN));
    } finally {
      for (const id of users) expect((await deleteOrInactivateUser(id, { token: admin.token })).outcome, 'usuario temporal').not.toBe('failed');
    }
    if (!P) return;
    const mine = (list: Record<string, any>[], key: string) => list.filter((x) => String(x[key]).startsWith(RUN)).map((x) => x[key]);
    expect(mine(await named('/queries', 'name'), 'name'), 'reportes sin borrar').toEqual([]);
    expect(mine(await named('/roles/', 'item'), 'item'), 'roles sin borrar').toEqual([]);
    expect(await recordsOf(P, 'name', RUN), 'registros del fixture sin borrar').toEqual([]);
    expect(await recordsOf(SPRINT.id, SPRINT.textField, RUN), 'registros temporales sin borrar').toEqual([]);
  });

  const EVERYONE = [
    ['Fa', 'GP', null],
    ['GP', null, null],
    ['Kid', 'Fa', 'Mo'],
    ['Mo', null, null],
    ['OwnA', 'GP', null],
    ['OwnB', 'OwnA', null],
  ];

  it('API-REP-01 – ejecutar el reporte del fixture devuelve 200 con el esquema esperado y filas', async () => {
    const r = await execute(admin, fixtureReport);
    expect(r.status, r.text.slice(0, 200)).toBe(200);
    const parsed = ExecuteSchema.safeParse(r.json);
    expect(parsed.success, parsed.success ? '' : formatIssues(parsed.error)).toBe(true);
    expect(rows(r).length).toBeGreaterThanOrEqual(EVERYONE.length);
  });

  it('API-REP-02 – SR-BUG-02: con "solo propios", los LEFT a @2 y @3 conservan las filas propias y no muestran datos ajenos', async () => {
    const base = { entity: P, match: personMatch() };
    const names = [direct(`${P}.name`)];
    expect(family(await rowsOf(own, { ...base, joins: [join('2', 'father')], output: [...names, direct(`${P}@2.name`)] }), ['@2']), 'LEFT father').toEqual([
      ['OwnA', null],
      ['OwnB', 'OwnA'],
    ]);

    const both = await execute(own, fixtureReport);
    expect(rows(both), 'LEFT father + LEFT mother: solo sus 2 filas').toHaveLength(2);
    expect(family(rows(both))).toEqual([
      ['OwnA', null, null],
      ['OwnB', 'OwnA', null],
    ]);
    expect(both.text, 'nombre del padre ajeno').not.toContain(name('GP'));
    expect(both.text, 'id del padre ajeno').not.toContain(people.GP);
  });

  it('API-REP-03 – con "solo propios", un reporte sin joins y su CSV solo traen los registros propios', async () => {
    const saved = await createReport({ entity: P, match: all(rule(`${P}.deleted`, '=', false)), output: [direct(`${P}.name`)] });
    const id = first(saved).id;
    expect(rows(await execute(own, id)).map((r) => short(r[`${P}.direct.name`])).sort()).toEqual(['OwnA', 'OwnB']);
    const csv = await call(own, 'GET', `/queries/${id}/export?subQuery=0`);
    expect(csv.status, csv.text.slice(0, 200)).toBe(200);
    expect(csv.text.trim().split(/\r?\n/).slice(1).map(short).sort()).toEqual(['OwnA', 'OwnB']);
  });

  it('API-REP-04 – LEFT devuelve todas las filas base; INNER, solo las que tienen coincidencia', async () => {
    const run = async (type: Join['type'], fields: string[]) => {
      const joins = fields.map((f, i) => join(String(i + 2), f, type));
      const output = ['', ...joins.map((j) => `@${j.alias}`)].map((c) => direct(`${P}${c}.name`));
      return family(await rowsOf(admin, { entity: P, joins, match: personMatch(), output }), joins.map((j) => `@${j.alias}`));
    };
    expect(await run('LEFT', ['father'])).toEqual(EVERYONE.map(([who, father]) => [who, father]));
    expect(await run('INNER', ['father'])).toEqual([['Fa', 'GP'], ['Kid', 'Fa'], ['OwnA', 'GP'], ['OwnB', 'OwnA']]);
    expect(await run('INNER', ['father', 'mother'])).toEqual([['Kid', 'Fa', 'Mo']]);
  });

  it('API-REP-05 – las copias @2 (father) y @3 (mother) de la misma entidad se resuelven por separado', async () => {
    expect(family(rows(await execute(admin, fixtureReport)))).toEqual(EVERYONE);
  });

  it('API-REP-06 – un join de dos niveles (alias2) resuelve el abuelo a partir de la copia del padre', async () => {
    const list = await rowsOf(admin, {
      entity: P,
      joins: [join('2', 'father'), join('3', 'father', 'LEFT', '2')],
      match: personMatch(),
      output: ['', '@2', '@3'].map((c) => direct(`${P}${c}.name`)),
    });
    expect(family(list)).toEqual([
      ['Fa', 'GP', null],
      ['GP', null, null],
      ['Kid', 'Fa', 'GP'],
      ['Mo', null, null],
      ['OwnA', 'GP', null],
      ['OwnB', 'OwnA', 'GP'],
    ]);
  });

  it('API-REP-07 – TR1022: la regla "deleted = false" excluye los registros con soft delete', async () => {
    const byDeleted = async (deleted: boolean) =>
      family(await rowsOf(admin, { entity: P, match: all(rule(`${P}.deleted`, '=', deleted), rule(`${P}.name`, 'contains', RUN)), output: [direct(`${P}.name`)] }), []).flat();
    expect(await byDeleted(false)).toEqual(EVERYONE.map(([who]) => who));
    expect(await byDeleted(true)).toEqual(['Del']);
  });

  const text = `${SPRINT.id}.${SPRINT.textField}`;
  const number = `${SPRINT.id}.${NUMBER}`;
  const mineSprint = rule(text, 'contains', RUN);

  it.each<[string, string, unknown, string[]]>([
    ['contains', text, 'S1', ['S1']],
    ['doesNotContain', text, 'S1', ['S2', 'S3', 'S4']],
    ['between', number, '10,20', ['S1', 'S2']],
    ['null', number, '', ['S4']],
    ['notNull', number, '', ['S1', 'S2', 'S3']],
    ['<', number, 20, ['S1']],
    ['>=', number, 20, ['S2', 'S3']],
    ['in', number, ['10', '30'], ['S1', 'S3']],
  ])('API-REP-08 – operador "%s" (TR1020/1025/1032/1033/1042/1110/1340)', async (operator, field, value, expected) => {
    const list = await rowsOf(admin, { entity: SPRINT.id, match: all(mineSprint, rule(field, operator, value)), output: [direct(text)] });
    expect(list.map((r) => short(r[`${SPRINT.id}.direct.${SPRINT.textField}`])).sort()).toEqual(expected);
  });

  it('API-REP-09 – SR-BUG-11: un operador no soportado o reglas mal combinadas responden 400 al guardar, sin error de BD', async () => {
    for (const [label, match] of [
      ['operador', all(mineSprint, rule(number, 'is not null', ''))],
      ['sin combinator', { rules: [mineSprint, rule(number, '<', 20)] }],
    ] as const) {
      const r = await createReport({ entity: SPRINT.id, match, output: [direct(text)] });
      expect(r.status, `${label}: ${r.text.slice(0, 200)}`).toBe(400);
      expect(r.text, label).toContain('Invalid jsonData.match');
      expect(r.text, label).not.toMatch(DB_LEAK);
    }
  });

  const sum = (field: string): Output => ({ field, returnAs: 'sum' });
  const INVALID: [string, () => Query][] = [
    ['un campo inexistente', () => ({ entity: SPRINT.id, match: all(mineSprint, rule(`${SPRINT.id}.qa_no_existe`, '=', 1)), output: [direct(text)] })],
    ['sumar sin agrupar el campo directo', () => ({ entity: SPRINT.id, match: all(mineSprint), output: [direct(text), sum(number)] })],
    ['sumar un campo de texto', () => ({ entity: SPRINT.id, match: all(mineSprint), output: [sum(text)] })],
  ];

  // SR-BUG-11, parte pendiente (qaregression, 2026-12-22): el árbol de reglas ya se valida al guardar, pero estos casos
  // llegan a PostgreSQL y el 422 devuelve su mensaje crudo (nombres de tablas, columnas y valores). Al corregirse, el test
  // fallará: cambiar `it.fails` por `it`.
  it.fails.each(INVALID)('API-REP-09 – SR-BUG-11: %s no expone el error crudo de la base de datos', async (_label, query) => {
    expect((await rejection(query())).text).not.toMatch(DB_LEAK);
  });

  it('API-REP-10 – TR1227/1228: agrega y agrupa bien; sin agrupar o sobre texto responde 4xx', async () => {
    const withOrder = all(mineSprint, rule(number, 'notNull', ''));
    const kinds = ['sum', 'avg', 'min', 'max', 'count'];
    const [totals, ...rest] = await rowsOf(admin, { entity: SPRINT.id, match: withOrder, output: kinds.map((returnAs) => ({ field: number, returnAs })) });
    expect(rest).toEqual([]);
    expect(kinds.map((k) => Number(totals[`${SPRINT.id}.${k}.${NUMBER}`]))).toEqual([60, 20, 10, 30, 3]);

    const grouped = await rowsOf(admin, { entity: SPRINT.id, match: withOrder, output: [{ field: `${SPRINT.id}.${SPRINT.statusField}`, returnAs: 'group' }, sum(number)] });
    expect(grouped.map((r) => Number(r[`${SPRINT.id}.sum.${NUMBER}`]))).toEqual([30, 30]);

    for (const [label, query] of INVALID.slice(1)) {
      const { status } = await rejection(query());
      expect(status, label).toBeGreaterThanOrEqual(400);
      expect(status, label).toBeLessThan(500);
    }
  });

  it('API-REP-11 – TR1350/1351: un reporte sobre User no deja leer, filtrar, agregar ni unir "password"', async () => {
    const user = (await call(admin, 'GET', '/entities/?version=active')).json.data.find((e: any) => e.objectName === 'user').id as string;
    const visible = direct(`${user}.first_name`);
    expect((await rowsOf(admin, { entity: user, output: [visible] })).length, 'control: User sí se puede reportar').toBeGreaterThan(0);

    const password = `${user}.password`;
    const toUser: Join = { type: 'LEFT', entity: user, field: 'id', entity2: SPRINT.id, field2: 'created_by' };
    for (const [label, query] of [
      ['columna', { entity: user, output: [direct(password)] }],
      ['regla', { entity: user, match: all(rule(password, 'contains', '$2')), output: [visible] }],
      ['agregación', { entity: user, output: [{ field: password, returnAs: 'max' }] }],
      ['join', { entity: SPRINT.id, joins: [toUser], match: all(mineSprint), output: [direct(password)] }],
    ] as [string, Query][]) {
      const r = await createReport(query);
      expect(r.status, `${label}: ${r.text.slice(0, 200)}`).toBe(422);
      expect(r.json.message, label).toContain('Field "password" is not allowed');
    }
  });

  it('API-REP-12 – TR1362: un reporte asignado a dos roles del usuario aparece una sola vez en su listado', async () => {
    const role = first(await call(admin, 'POST', '/roles/', { item: RUN, description: 'Temporal de QA', dashboardCustomQuery: fixtureReport }));
    expect((await call(admin, 'PUT', `/roles/${role.id}/users/${ownId}`, {})).status).toBe(200);
    try {
      const me = (await call(own, 'GET', '/users/me')).json.data;
      expect(me.roles.map((r: any) => [r.name, r.dashboardCustomQuery]).sort(), 'los dos roles tienen el mismo reporte').toEqual(
        [[FIXTURE.role, fixtureReport], [RUN, fixtureReport]].sort(),
      );
      const list = await call(own, 'GET', '/queries?limit=500&page=1');
      expect(list.status).toBe(200);
      expect(list.json.data.filter((q: any) => q.id === fixtureReport)).toHaveLength(1);
    } finally {
      await call(admin, 'DELETE', `/roles/${role.id}/users/${ownId}`);
    }
  });

  it('API-REP-13 – sin permiso de Custom queries: listar, leer, ejecutar y exportar responden 403', async () => {
    for (const path of ['/queries?limit=10&page=1', `/queries/${fixtureReport}`, `/queries/${fixtureReport}/execute?limit=10&page=1&subQuery=0`, `/queries/${fixtureReport}/export?subQuery=0`]) {
      const r = await call(nobody, 'GET', path);
      expect(r.status, path).toBe(403);
      expect(r.text, path).not.toContain(RUN);
    }
  });

  // El valor por defecto y las expresiones (Today, primer y último día del mes) los resuelve el frontend: por API solo
  // se comprueba que el valor enviado filtra y que cambiarlo cambia el resultado (TR1323). TR1319–1321 van por E2E.
  it('API-REP-14 – TR1323: el valor enviado en una variable filtra el reporte, y cambiarlo cambia el resultado', async () => {
    const saved = await createReport(
      { entity: SPRINT.id, match: all(mineSprint, rule(number, '=', '{{qa_num}}', 'variable')), output: [direct(text)] },
      [{ name: 'qa_num', label: 'QA Number', type: 'number', defaultValue: 10 }],
    );
    expect(saved.status, saved.text.slice(0, 200)).toBe(201);
    for (const [value, expected] of [[10, 'S1'], [30, 'S3']] as const) {
      const list = rows(await execute(admin, first(saved).id, `&variables%5Bqa_num%5D=${value}`));
      expect(list.map((r) => short(r[`${SPRINT.id}.direct.${SPRINT.textField}`])), `qa_num=${value}`).toEqual([expected]);
    }
  });

  it('TR1576 – CSV injection: los valores que empiezan por = + - @ se exportan escapados', async () => {
    const values = ['=1+1', '+1', '-1', '@SUM(1)'].map((v) => `${v} ${RUN}_csv`);
    const ids: string[] = [];
    for (const v of values) ids.push(await createRecord(admin, P, { name: v }));
    try {
      const saved = await createReport({ entity: P, match: all(rule(`${P}.name`, 'contains', `${RUN}_csv`)), output: [direct(`${P}.name`)] });
      const csv = await call(admin, 'GET', `/queries/${first(saved).id}/export?subQuery=0`);
      expect(csv.status, csv.text.slice(0, 200)).toBe(200);
      expect(csv.text.trim().split(/\r?\n/).slice(1).sort()).toEqual(values.map((v) => `'${v}`).sort());
    } finally {
      for (const id of ids) await call(admin, 'DELETE', `/entities/${P}?version=active&filter%5Bid%5D=${id}`);
    }
  });
});
