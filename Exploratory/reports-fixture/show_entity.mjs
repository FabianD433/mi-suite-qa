import { login, client } from './api.mjs';
const c = client(await login(), { domain: '2b0416b9-d1a0-4838-9c86-5e4d279fd2e6' });
const e = ((await c.get('/entities/?version=active')).json?.data ?? []).find((x) => x.objectName === 'qa_report_person');
console.log(JSON.stringify({ id: e?.id, type: e?.type, objectName: e?.objectName, objectLabel: e?.objectLabel, listAs: e?.listAs, fields: e?.fields?.map((f) => ({ name: f.name, type: f.type, required: f.required })), relationships: e?.relationships }, null, 1));
