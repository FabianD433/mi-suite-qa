// Fixture estable de Reports en qaregression (idempotente: reutiliza lo que ya exista, nunca duplica).
//   DATASCEND_ALLOW_SCHEMA_CHANGES=true node Exploratory/reports-fixture/setup.mjs
// Sin DATASCEND_ALLOW_SCHEMA_CHANGES=true no crea la entidad ni las relaciones: se detiene antes de cambiar el esquema.
// Crea/reutiliza: entidad QA Report Person (+ father/mother many-to-one self, Hierarchy ON), rol QA Report OwnOnly,
// usuario OwnOnly (credenciales a .env: QA_OWN_EMAIL / QA_OWN_PASS) y reporte QA Report Fixture (LEFT @2 father, @3 mother).
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { API, BASE, ENV, HERE, ROOT, client, login, sleep } from './api.mjs';

const ENTITY = { name: 'qa_report_person', label: 'QA Report Person' };
const ROLE = 'QA Report OwnOnly';
const USER_EMAIL = 'qa-report-ownonly@yopmail.com';
const REPORT = 'QA Report Fixture';
const DOMAIN = '2b0416b9-d1a0-4838-9c86-5e4d279fd2e6'; // "Multiplied" (raíz, activo)
const RELS = [
  { localName: 'father', label: 'Father', foreignName: 'children_as_father', foreignLabel: 'Children as father' },
  { localName: 'mother', label: 'Mother', foreignName: 'children_as_mother', foreignLabel: 'Children as mother' },
];

if (!BASE.includes('qaregression')) throw new Error('Este fixture es solo para qaregression');
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const must = (r, what, ok = [200, 201]) => { if (!ok.includes(r.status)) throw new Error(`${what} → ${r.status} ${r.text?.slice(0, 300)}`); return r; };
const admin = client(await login(), { domain: DOMAIN });
const actions = { created: [], reused: [] };
const SCHEMA_OK = [process.env.DATASCEND_ALLOW_SCHEMA_CHANGES, ENV.DATASCEND_ALLOW_SCHEMA_CHANGES].find((v) => v !== undefined) === 'true';
const requireSchemaGate = (what) => { if (!SCHEMA_OK) throw new Error(`${what} cambia el esquema: ejecutar con DATASCEND_ALLOW_SCHEMA_CHANGES=true`); };
const mark = (kind, id, created) => (created ? actions.created : actions.reused).push(`${kind}:${id}`);

// ── 1. Entidad ────────────────────────────────────────────────────────────────────────────────
const findEntity = async () => ((await admin.get('/entities/?version=active')).json?.data ?? []).find((e) => e.objectName === ENTITY.name);
let ent = await findEntity();
if (!ent) {
  requireSchemaGate('Crear la entidad');
  log('POST entidad (BUG-12: puede tardar ~125 s y acabar en 524; se espera hasta el final)');
  const body = {
    object_name: ENTITY.name, object_label: ENTITY.label, listAs: ['name'],
    fields: [
      { name: 'id', label: 'id', type: 'integer', required: true, indexable: true, editable: false, comments: 'Default Id field', len: 0, size: 0 },
      { name: 'name', label: 'Name', type: 'string', required: true, indexable: true, editable: true, comments: '', len: 0, size: 0 },
    ],
  };
  const t0 = Date.now();
  const status = await admin.post('/entities/?version=active', body, { timeout: 240_000 }).then((r) => `${r.status} ${r.text.slice(0, 150)}`, (e) => `error de red: ${e.message}`);
  log(`POST entidad → ${status} en ${Math.round((Date.now() - t0) / 1000)} s`);
  for (let i = 0; i < 20 && !(ent = await findEntity()); i++) await sleep(3000);
  if (!ent) throw new Error('La entidad no apareció en GET /entities/');
  mark('entity', ent.id, true);
} else mark('entity', ent.id, false);
const P = ent.id;
must(await admin.get(`/entities/${P}?version=active&page=1&limit=1`), 'tabla física de la entidad');
const nameField = ent.fields.find((f) => f.name === 'name');
if (!nameField || nameField.type !== 'string' || !nameField.required) throw new Error(`campo name inesperado: ${JSON.stringify(nameField)}`);
log('entidad OK', P);

// ── 1b. Auto-relaciones many-to-one con Hierarchy (acyclic) ───────────────────────────────────
const missing = RELS.filter((r) => !(ent.relationships ?? []).some((x) => x.localName === r.localName));
if (missing.length) {
  requireSchemaGate(`Crear las relaciones ${missing.map((r) => r.localName).join(', ')}`);
  const relationships = missing.map((r) => ({
    operation: 'add',
    data: { relationName: `${P}.${r.localName}_${P}.id`, relationshipType: 'many-to-one', lEntity: P, lKey: r.localName, localName: r.localName, label: r.label, rEntity: P, rKey: 'id', foreignName: r.foreignName, foreignLabel: r.foreignLabel, acyclic: true },
  }));
  must(await admin.put(`/entities/${P}?version=active`, { relationships }, { timeout: 120_000 }), 'PUT relaciones');
  log('relaciones creadas:', missing.map((r) => r.localName).join(', '));
}
ent = await findEntity();
for (const r of RELS) {
  const x = ent.relationships.find((y) => y.localName === r.localName);
  if (!x || x.relationshipType !== 'many-to-one' || x.foreignName !== r.foreignName || x.lEntity !== P || x.rEntity !== P) throw new Error(`relación ${r.localName} inesperada: ${JSON.stringify(x)}`);
  if (x.acyclic !== true) throw new Error(`relación ${r.localName} sin Hierarchy (acyclic=${x.acyclic})`);
  mark(`relation(${r.localName})`, x.relationName ?? r.localName, missing.includes(r));
}
log('relaciones OK (acyclic=true)');

// ── 3. Reporte (antes del rol, para poder asignarlo como Home Report) ──────────────────────────
const reportBody = {
  name: REPORT,
  metadata: { live: false, description: 'Fixture estable de @reports-critical (no borrar). Base QA Report Person, LEFT @2 father, LEFT @3 mother.', hideHeader: false },
  queries: [{
    id: '1',
    name: 'People',
    metadata: { type: 'table', width: 12, widget: { columns: [], idField: `${P}.direct.id` } },
    jsonData: {
      entity: P,
      joins: [
        { type: 'LEFT', alias: '2', entity: P, field: 'id', entity2: P, field2: 'father' },
        { type: 'LEFT', alias: '3', entity: P, field: 'id', entity2: P, field2: 'mother' },
      ],
      match: { id: 'root', combinator: 'and', rules: [{ id: 'not-deleted', field: `${P}.deleted`, value: false, operator: '=', valueSource: 'value' }] },
      output: [
        { field: `${P}.name`, returnAs: 'direct' }, { field: `${P}@2.name`, returnAs: 'direct' }, { field: `${P}@3.name`, returnAs: 'direct' },
        { field: `${P}.id`, returnAs: 'recordLink' }, { field: `${P}@2.id`, returnAs: 'recordLink' }, { field: `${P}@3.id`, returnAs: 'recordLink' },
      ],
      defaultSortDirection: 'ASC',
    },
  }],
  variables: [],
};
const findReport = async () => ((await admin.get('/queries?limit=500&page=1')).json?.data ?? []).filter((q) => q.name === REPORT);
let reps = await findReport();
if (reps.length > 1) throw new Error(`Hay ${reps.length} reportes "${REPORT}": revisar a mano`);
let R = reps[0]?.id;
if (!R) {
  const r = must(await admin.post('/queries', reportBody), 'POST reporte');
  R = r.json?.data?.id ?? r.json?.data?.[0]?.id ?? (await findReport())[0]?.id;
  if (!R) throw new Error(`id del reporte no encontrado: ${r.text.slice(0, 200)}`);
  mark('report', R, true);
} else mark('report', R, false);
log('reporte OK', R);

// ── 2. Rol y permisos ─────────────────────────────────────────────────────────────────────────
const findRole = async () => ((await admin.get('/roles/?limit=500&page=1')).json?.data ?? []).filter((r) => r.item === ROLE);
let roles = await findRole();
if (roles.length > 1) throw new Error(`Hay ${roles.length} roles "${ROLE}"`);
let role = roles[0];
if (!role) {
  const r = must(await admin.post('/roles/', { item: ROLE, description: 'Fixture de @reports-critical: Get Own y Create sobre QA Report Person + lectura de Reports (no borrar)', dashboardCustomQuery: R }), 'POST rol');
  role = r.json.data[0];
  mark('role', role.id, true);
} else mark('role', role.id, false);
if (role.dashboardCustomQuery !== R) {
  must(await admin.put(`/roles/${role.id}`, { item: role.item, description: role.description, dashboardCustomQuery: R }), 'PUT rol (Home Report)');
  log('Home Report del rol = fixture');
}
const acts = (await admin.get('/roles/actions')).json.data;
const A = (n) => acts.find((a) => a.item === n)?.id ?? (() => { throw new Error(`acción ${n}`); })();
let objs = [];
for (let i = 0; i < 10; i++) { objs = (await admin.get('/roles/objects')).json.data; if (objs.some((o) => o.item === ENTITY.name)) break; await sleep(3000); }
const O = (n) => objs.find((o) => o.item === n)?.id ?? (() => { throw new Error(`objeto de permisos ${n} no existe`); })();
const PERMS = [[ENTITY.name, ['Get Own', 'Create']], ['custom_queries', ['Get']], ['entity', ['Get']], ['user', ['Get Own', 'Update Own']], ['notification', ['Get Own']]];
const permissions = PERMS.flatMap(([o, as]) => as.map((a) => ({ actionId: A(a), objectId: O(o), active: true, allowed: true })));
must(await admin.post(`/data-studio/${role.id}/permission`, { permissions }), 'POST permisos del rol');
const permCheck = {};
for (const [o] of PERMS) {
  const r = await admin.get(`/data-studio/${role.id}/permission/${O(o)}`);
  permCheck[o] = r.status === 200 ? (Array.isArray(r.json?.data) ? r.json.data : [r.json?.data]).filter((p) => p?.allowed !== false && p?.active !== false).map((p) => acts.find((a) => a.id === (p.actionId ?? p.action_id))?.item ?? p.action ?? JSON.stringify(p).slice(0, 60)) : `${r.status}`;
}
log('rol OK', role.id, JSON.stringify(permCheck));

// ── 2b. Usuario OwnOnly ───────────────────────────────────────────────────────────────────────
const envNow = readFileSync(resolve(ROOT, '.env'), 'utf8');
const findUser = async () => ((await admin.get(`/users/?limit=50&page=1&key=email&operator=eq&value=${encodeURIComponent(USER_EMAIL)}`)).json?.data ?? [])[0]
  ?? ((await admin.get(`/users/?limit=50&page=1&key=active&operator=eq&value=false`)).json?.data ?? []).find((u) => u.email === USER_EMAIL);
let user = await findUser();
let password = ENV.QA_OWN_PASS;
if (!user) {
  password = `QaRep!${randomBytes(6).toString('hex')}A9`;
  const r = must(await admin.post('/users/', { firstName: 'QA Report', lastName: 'OwnOnly', email: USER_EMAIL, password, active: true }), 'POST usuario');
  user = { id: r.json?.data?.id ?? r.json?.data?.[0]?.id, email: USER_EMAIL, active: true };
  if (!user.id) throw new Error(`id de usuario no encontrado: ${r.text.slice(0, 200)}`);
  mark('user', user.id, true);
  if (!/^QA_OWN_EMAIL=/m.test(envNow)) appendFileSync(resolve(ROOT, '.env'), `${envNow.endsWith('\n') ? '' : '\n'}# Fixture de Reports en qaregression (usuario OwnOnly). No commitear.\nQA_OWN_EMAIL=${USER_EMAIL}\nQA_OWN_PASS=${password}\n`);
  log('credenciales guardadas en .env (QA_OWN_EMAIL / QA_OWN_PASS)');
} else {
  mark('user', user.id, false);
  if (!password) throw new Error('El usuario ya existe pero .env no tiene QA_OWN_PASS: resetear su contraseña a mano');
  if (user.active === false) throw new Error('El usuario OwnOnly existe pero está inactivo');
}
const ud = await admin.get(`/users-data/${user.id}/domains`);
if (!(ud.json?.data ?? []).includes(DOMAIN)) must(await admin.post(`/domains/${DOMAIN}/users/${user.id}`, {}), 'asignar dominio');
const ur = await admin.get(`/users-data/${user.id}/roles`);
const hasRole = JSON.stringify(ur.json?.data ?? []).includes(role.id);
if (!hasRole) must(await admin.put(`/roles/${role.id}/users/${user.id}`, {}), 'asignar rol');
log('usuario OK', user.id);

// ── 4. Verificación: execute 200 (admin y OwnOnly) ────────────────────────────────────────────
const exec = `/queries/${R}/execute?limit=100&page=1&sorting=&sort_direction=&subQuery=0`;
const ea = await admin.get(exec);
await sleep(2000);
const own = client(await login(USER_EMAIL, password), { domain: DOMAIN });
const eo = await own.get(exec);
const rows = (e) => (e.status === 200 ? e.json?.data?.[0]?.rows?.length ?? e.json?.data?.length : null);
const me = (await own.get('/users/me')).json?.data;
const verify = {
  adminExecute: { status: ea.status, rows: rows(ea), columns: Object.keys(ea.json?.data?.[0]?.rows?.[0] ?? {}) },
  ownExecute: { status: eo.status, rows: rows(eo), body: eo.status === 200 ? undefined : eo.text.slice(0, 200) },
  ownMe: { roles: (me?.roles ?? me?.permissions?.roles ?? []).map?.((r) => r.item ?? r) },
};
log('verificación', JSON.stringify(verify));

const fixture = {
  environment: 'qaregression', baseUrl: BASE, createdAt: new Date().toISOString(), domainId: DOMAIN,
  entity: { id: P, name: ENTITY.name, label: ENTITY.label, relations: RELS.map((r) => ({ localName: r.localName, foreignName: r.foreignName, type: 'many-to-one', acyclic: true })) },
  role: { id: role.id, item: ROLE, homeReport: R, permissions: Object.fromEntries(PERMS) },
  user: { id: user.id, email: USER_EMAIL, passwordEnv: 'QA_OWN_PASS' },
  report: { id: R, name: REPORT, joins: ['LEFT @2 father', 'LEFT @3 mother'], columns: [`${P}.direct.name`, `${P}@2.direct.name`, `${P}@3.direct.name`] },
  permCheck, verify, actions,
};
writeFileSync(resolve(HERE, 'fixture.json'), JSON.stringify(fixture, null, 2));
console.log(JSON.stringify({ ...fixture, permCheck: undefined }, null, 1));
