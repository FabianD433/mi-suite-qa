// Prueba de capacidad: N GET /environment-config/ en paralelo (por defecto 10, timeout 15 s). Solo lecturas.
// Uso: node Exploratory/knex-pool-probes/capacity-probe.mjs [--base=https://host] [--n=10]
const opt = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const BASE = opt('base', 'https://qaregression.datascend.net').replace(/\/$/, ''); const N = Number(opt('n', 10));
const one = async (i) => {
  const t0 = performance.now(); const start = new Date().toISOString().slice(11, 23);
  try {
    const res = await fetch(`${BASE}/api/v1/environment-config/`, { signal: AbortSignal.timeout(15000) });
    const text = await res.text(); let detail = '';
    if (!res.ok) { try { const j = JSON.parse(text); detail = j.type ? `${j.type}: ${j.message}` : j.message; } catch { detail = text.slice(0, 160); } }
    return { '#': i + 1, inicio: start, status: res.status, ms: Math.round(performance.now() - t0), detalle: detail };
  } catch (e) { return { '#': i + 1, inicio: start, status: 'ERROR', ms: Math.round(performance.now() - t0), detalle: `${e.name}: ${e.message}` }; }
};
console.log('start', new Date().toISOString(), BASE, `n=${N}`);
const t0 = performance.now();
const rows = await Promise.all(Array.from({ length: N }, (_, i) => one(i)));
const wall = Math.round(performance.now() - t0);
console.table(rows);
const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
const by = {}; for (const r of rows) by[r.status] = (by[r.status] ?? 0) + 1;
console.log(JSON.stringify({ status: by, min: ms[0], max: ms.at(-1), mediana: ms[Math.floor(ms.length / 2)], total: wall, knex: rows.some((r) => /Knex|pool/i.test(r.detalle)) }));
