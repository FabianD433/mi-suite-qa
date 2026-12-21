// Solo lectura: entidades más recientes.
import { login, client } from './api.mjs';
const c = client(await login(), { domain: '2b0416b9-d1a0-4838-9c86-5e4d279fd2e6' });
const all = (await c.get('/entities/?version=active')).json?.data ?? [];
console.log('keys', Object.keys(all[0] ?? {}).join(','));
const k = ['createdAt', 'created_at', 'updatedAt'].find((x) => all[0]?.[x]);
const s = k ? [...all].sort((a, b) => String(b[k]).localeCompare(String(a[k]))) : all.slice(-8).reverse();
for (const e of s.slice(0, 8)) console.log(e.id, e.name, '|', e.label, '|', e[k] ?? '', '| type', e.type ?? e.entityType ?? '');
