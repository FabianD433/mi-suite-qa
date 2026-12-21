// Solo lectura: estado actual de qaregression para el fixture.
import { login, client, BASE } from './api.mjs';
const c = client(await login());
const out = { base: BASE };
const users = await c.get('/users/?limit=200&page=1');
const all = users.json?.data ?? [];
out.users = { status: users.status, total: users.json?.pagination?.recordsTotal ?? all.length, listed: all.length, active: all.filter((u) => u.active).length,
  qaOwn: all.filter((u) => /qa.?report.?own|ownonly/i.test(`${u.email} ${u.firstName} ${u.lastName}`)).map((u) => ({ id: u.id, email: u.email, active: u.active })) };
const inactive = await c.get('/users/?limit=200&page=1&key=active&operator=eq&value=false');
out.usersInactive = { status: inactive.status, n: (inactive.json?.data ?? []).length };
const ents = (await c.get('/entities/?version=active')).json?.data ?? [];
out.entities = { n: ents.length, match: ents.filter((e) => /qa_report_person|QA Report Person/i.test(`${e.name} ${e.label}`)).map((e) => ({ id: e.id, name: e.name, label: e.label, fields: e.fields?.map((f) => `${f.name}:${f.type}:${f.required}`), rels: e.relationships?.map((r) => `${r.localName}/${r.foreignName}/${r.relationshipType}/acyclic=${r.acyclic}`) })) };
const roles = (await c.get('/roles/?limit=200&page=1')).json?.data ?? [];
out.roles = { n: roles.length, match: roles.filter((r) => /QA Report/i.test(r.item)).map((r) => ({ id: r.id, item: r.item, dash: r.dashboardCustomQuery })), sampleKeys: Object.keys(roles[0] ?? {}) };
const qs = await c.get('/queries?limit=200&page=1');
const ql = qs.json?.data ?? [];
out.queries = { status: qs.status, n: ql.length, match: ql.filter((q) => /QA Report Fixture/i.test(q.name)).map((q) => ({ id: q.id, name: q.name })), sampleKeys: Object.keys(ql[0] ?? {}) };
out.domains = ((await c.get('/domains/?limit=50&page=1')).json?.data ?? []).map((d) => ({ id: d.id, name: d.name ?? d.item, parent: d.parentId ?? d.parent, active: d.active, root: d.root ?? d.isRoot }));
const me = (await c.get('/users/me')).json?.data; out.me = { id: me?.id, email: me?.email, domains: me?.domains ?? me?.domainIds };
const acts = (await c.get('/roles/actions')).json?.data ?? []; out.actions = acts.map((a) => a.item);
const objs = (await c.get('/roles/objects')).json?.data ?? []; out.objects = objs.filter((o) => /custom|quer|report|entity$|^user$|notification/i.test(o.item)).map((o) => o.item);
console.log(JSON.stringify(out, null, 1));
