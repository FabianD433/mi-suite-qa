// Solo lectura: ¿existe qa_report_person? ¿responde el backend?
import { login, client } from './api.mjs';
const c = client(await login(), { domain: '2b0416b9-d1a0-4838-9c86-5e4d279fd2e6' });
const t0 = Date.now(); const r = await c.get('/entities/?version=active');
const all = r.json?.data ?? [];
const m = all.filter((e) => /report_person|QA Report Person/i.test(`${e.objectName} ${e.objectLabel}`));
console.log(JSON.stringify({ status: r.status, ms: Date.now() - t0, n: all.length, match: m.map((e) => ({ id: e.id, name: e.objectName, label: e.objectLabel })) }));
for (const e of m) { const t = await c.get(`/entities/${e.id}?version=active&page=1&limit=1`); console.log('tabla', e.id, t.status, t.text.slice(0, 160)); }
const me = await c.get('/users/me'); console.log('users/me', me.status);
