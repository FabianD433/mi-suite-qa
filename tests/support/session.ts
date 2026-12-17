/**
 * Sesión E2E compartida: página con sesión iniciada y cliente HTTP que usa el token de esa sesión.
 *
 * Consolida las copias que estaban duplicadas en los specs:
 * - `api()` — users.spec.ts y notifications.spec.ts (idénticas).
 * - `loggedInPage()` — settings.spec.ts y users.spec.ts.
 */
import { BASE_URL, credentials, newIsolatedPage, waitForStableLocation, waitUntil, type Browser, type Page, type Preferences } from './datascend';
import { LoginPage } from './pages/LoginPage';

/**
 * Deja la preferencia de idioma de la cuenta de QA (`.env`) en `language` antes de que la suite E2E abra
 * sesiones. Las aserciones de texto de la UI están en inglés, y la app aplica el idioma guardado en el
 * perfil al iniciar sesión: si alguien lo cambió a mano en el ambiente (pasó en QA Regression), la
 * primera corrida fallaría en cascada.
 *
 * Va por API, sin navegador, con la misma petición que hace la pantalla Profile al guardar: `PUT /users/{id}`
 * con el perfil completo de `GET /users/profile` y solo `preferences.language` cambiado (`PATCH
 * /users/profile` no existe: 404). Si ya está en ese idioma, no escribe nada. Se ejecuta una vez por
 * archivo de test (ver tests/support/e2e-setup.ts y `loggedInPage`). El login va por `loginWithRetry`
 * (5xx transitorios y colisión de sesión, BUG-11), y la operación completa se reintenta con pausa porque el
 * login puede devolver de forma intermitente tokens inutilizables (BUG-05, tests/APIs/BACKEND_BUGS_REPORT.md).
 */
export function ensureAccountLanguage(language: Preferences['language'] = 'en'): Promise<void> {
  languageEnsured ??= (async () => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await setAccountLanguage(language);
      } catch (e) {
        lastError = e;
        if (attempt < 3) {
          console.warn(`[session] idioma de la cuenta, intento ${attempt}/3: ${String(e)}; reintentando`);
          await backoff();
        }
      }
    }
    languageEnsured = undefined; // que el siguiente archivo lo vuelva a intentar
    throw new Error(`No se pudo dejar el idioma de la cuenta en "${language}": ${String(lastError)}`);
  })();
  return languageEnsured;
}

let languageEnsured: Promise<void> | undefined;

/** 5xx que se reintentan en el login: colisión de sesión (BUG-11, siempre 500) y fallos de gateway. */
const RETRYABLE_LOGIN_STATUS = [500, 502, 503, 504];

/**
 * Pausa aleatoria de 2–4 s. Debe superar el segundo: BUG-11 ocurre cuando dos logins de la misma cuenta
 * caen en el mismo segundo (mismo JWT → viola `u_session_at` / `u_session_rt` en "dasec"."session"). El
 * componente aleatorio evita que dos clientes que chocaron vuelvan a reintentar a la vez.
 */
const backoff = () => new Promise<void>((r) => setTimeout(r, 2_000 + Math.random() * 2_000));

/**
 * `POST /users/login` por API con hasta `attempts` intentos (3) y backoff de 2–4 s ante HTTP 500/502/503/504
 * o error de red. Cualquier otro estado (p. ej. 401 por credenciales) falla enseguida. Devuelve el
 * access token. En el log solo aparecen el estado y un extracto del body de error, nunca credenciales ni tokens.
 */
export async function loginWithRetry(email: string, password: string, attempts = 3): Promise<string> {
  for (let i = 1; ; i++) {
    let status: number | 'red';
    let detail = '';
    try {
      const res = await fetch(`${BASE_URL}/api/v1/users/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const text = await res.text();
      let token: string | undefined;
      try {
        token = JSON.parse(text)?.accessToken;
      } catch {
        /* body no JSON */
      }
      if (res.ok && token) return token;
      status = res.status;
      if (!RETRYABLE_LOGIN_STATUS.includes(res.status)) throw new Error(`login → ${res.status}`);
      detail = /u_session_(at|rt)/.test(text) ? ' (colisión de sesión, BUG-11)' : ` · ${text.slice(0, 200)}`;
    } catch (e) {
      if ((e as Error).message.startsWith('login →')) throw e;
      status = 'red';
      detail = ` (${(e as Error).message})`;
    }
    if (i >= attempts) throw new Error(`login → ${status} tras ${attempts} intentos${detail}`);
    console.warn(`[session] login intento ${i}/${attempts}: ${status}${detail}; reintentando en 2–4 s`);
    await backoff();
  }
}

async function setAccountLanguage(language: Preferences['language']): Promise<void> {
  const { email, password } = credentials();
  const token = await loginWithRetry(email, password);
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  const readProfile = async (): Promise<Record<string, unknown> & { id: string; preferences: Preferences }> => {
    const res = await fetch(`${BASE_URL}/api/v1/users/profile`, { headers });
    const profile = (await res.json().catch(() => null))?.data?.[0];
    if (!res.ok || !profile?.id || !profile.preferences) throw new Error(`GET /users/profile → ${res.status}`);
    return profile;
  };

  const profile = await readProfile();
  if (profile.preferences.language === language) return;

  console.warn(`[session] la cuenta de QA tenía el idioma "${profile.preferences.language}": se cambia a "${language}"`);
  const put = await fetch(`${BASE_URL}/api/v1/users/${profile.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ ...profile, preferences: { ...profile.preferences, language } }),
  });
  if (!put.ok) throw new Error(`PUT /users/{id} → ${put.status}: ${(await put.text()).slice(0, 200)}`);
  const after = (await readProfile()).preferences.language;
  if (after !== language) throw new Error(`tras el PUT el idioma sigue en "${after}"`);
}

export interface ApiResponse<T> {
  status: number;
  json: T;
}

/**
 * Petición a la API desde el navegador, con el token y el dominio de la sesión (el token no sale
 * del navegador). Devuelve el status y el cuerpo (JSON si se puede parsear; si no, el texto).
 * `opts.domain` sustituye al dominio seleccionado en la página (`localStorage.selectedDomain`): útil cuando el
 * recurso vive en un dominio concreto y la página puede tener otro seleccionado.
 */
export async function api<T = unknown>(
  page: Page,
  method: string,
  path: string,
  body?: unknown,
  opts: { domain?: string } = {},
): Promise<ApiResponse<T>> {
  const raw = await page.evaluate<string>(
    `(async () => {
      let domain = ${opts.domain ? JSON.stringify(opts.domain) : `localStorage.getItem('selectedDomain')`};
      try { const d = JSON.parse(domain); domain = d?.id ?? d?.value ?? d; } catch {}
      const r = await fetch(${JSON.stringify(path)}, {
        method: ${JSON.stringify(method)},
        headers: { Authorization: 'Bearer ' + localStorage.getItem('token'), 'Content-Type': 'application/json', ...(domain ? { domain } : {}) },
        ${body === undefined ? '' : `body: ${JSON.stringify(JSON.stringify(body))},`}
      });
      const text = await r.text();
      let json = null; try { json = JSON.parse(text); } catch { json = text; }
      return JSON.stringify({ status: r.status, json });
    })()`,
  );
  return JSON.parse(raw) as ApiResponse<T>;
}

/**
 * Espera al fin de las redirecciones y recargas de la app: lecturas consecutivas idénticas de `location.pathname`
 * (separadas 1 s) con `document.readyState === 'complete'`. Una lectura que falla por recarga del documento
 * ("Cannot find context with specified id", ~1 de cada 4 logins en qa2) reinicia el contador.
 * Ver `waitForStableLocation` (tests/support/datascend.ts).
 */
export async function waitForStablePath(page: Page, timeout = 15_000): Promise<void> {
  await waitForStableLocation(page, timeout);
}

/**
 * Carga `path` (ruta + query) y verifica que la navegación ocurrió: justo después del login,
 * `page.go` puede perderse frente a la redirección de la app, así que se reintenta hasta 3 veces.
 */
export async function navigate(page: Page, path: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await page.go(`${BASE_URL}${path}`);
    try {
      await waitUntil(page, `location.pathname + location.search === ${JSON.stringify(path)}`, 5_000);
      return;
    } catch (e) {
      if (attempt >= 3) throw e;
    }
  }
}

export interface LoggedInPageOptions {
  /** Credenciales (por defecto, la cuenta de QA del `.env`). */
  email?: string;
  password?: string;
  /** Script que se inyecta en cada documento del contexto (p. ej. registro de peticiones/toasts). */
  initScript?: string;
}

/**
 * Página en un contexto aislado (cookies/localStorage propios) con sesión iniciada y la app lista:
 * en `/dashboard`, con dominio seleccionado y sin redirecciones pendientes. Tras el login la app
 * redirige de forma asíncrona y, con qa2 lento, puede tardar; navegar antes puede perderse.
 */
export async function loggedInPage(b: Browser, opts: LoggedInPageOptions = {}): Promise<Page> {
  // Solo la cuenta de QA: los usuarios temporales y el "usuario nuevo" (TC1580) conservan su idioma.
  if (!opts.email) await ensureAccountLanguage('en');
  let lastError: unknown;
  for (let attempt = 1; attempt <= LOGIN_ATTEMPTS; attempt++) {
    const { ctx, page } = await newIsolatedPage(b, opts.initScript);
    try {
      await new LoginPage(page).login(opts.email, opts.password);
      await waitForDashboardWithDomain(page);
      await waitForStablePath(page);
      return page;
    } catch (e) {
      lastError = e;
      const state = await describeSession(page);
      console.warn(`[session] loggedInPage intento ${attempt}/${LOGIN_ATTEMPTS} falló (${String(e).slice(0, 160)}); estado: ${state}`);
      await ctx.close().catch(() => {});
    }
  }
  throw lastError;
}

const LOGIN_ATTEMPTS = 3;
const DASHBOARD_READY = `location.pathname.startsWith('/dashboard') && localStorage.getItem('selectedDomain')`;

/**
 * Tras el login la app pasa por `/dashboard` y elige un dominio por su cuenta (el primero ACTIVO de
 * `/users/me`, p. ej. "Manzanares Group"), lo guarda en `localStorage.selectedDomain` y redirige a
 * `/dashboard/<id>` (~2 s en QA Regression). En corridas largas de CI esa elección puede no llegar:
 * `/users/me` acumula los `qa_e2e_domain_*` que deja cada corrida de Domains (no se pueden borrar, solo
 * desactivar), el backend responde lento o la app queda en `/dashboard` sin dominio. Para no agotar el
 * timeout sin más, se espera un margen y, si no hay dominio, se elige el mismo que elegiría la app
 * (primer dominio activo, priorizando los que no son temporales de la suite) y se recarga `/dashboard`.
 */
async function waitForDashboardWithDomain(page: Page): Promise<void> {
  const ok = await waitUntil(page, DASHBOARD_READY, 25_000).then(() => true, () => false);
  if (ok) return;

  // Sin sesión no hay nada que rescatar: que el llamador reintente el login completo.
  const hasToken = await page.evaluate<boolean>(`!!localStorage.getItem('token')`).catch(() => false);
  if (!hasToken) throw new Error('el login no dejó token de sesión');

  const domain = await pickDefaultDomain(page);
  if (!domain) throw new Error('GET /users/me no devolvió ningún dominio activo');
  console.warn(`[session] la app no seleccionó dominio tras el login: se fija "${domain.name}" (${domain.id})`);
  await page.evaluate(`localStorage.setItem('selectedDomain', ${JSON.stringify(domain.id)})`);
  await page.go(`${BASE_URL}/dashboard`);
  await waitUntil(page, DASHBOARD_READY, 20_000);
}

interface UserDomain {
  id: string;
  name: string;
  active?: boolean;
}

async function pickDefaultDomain(page: Page): Promise<UserDomain | undefined> {
  // `api()` envía el dominio solo si existe; aquí aún no lo hay. Reintenta por BUG-05 / backend lento.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await api<{ data?: { domains?: UserDomain[] } }>(page, 'GET', '/api/v1/users/me').catch(() => undefined);
    const domains = (res?.status === 200 && res.json?.data?.domains) || [];
    const active = domains.filter((d) => d.active !== false);
    if (active.length) return active.find((d) => !d.name.startsWith('qa_e2e_')) ?? active[0];
    await page.wait(2000);
  }
  return undefined;
}

async function describeSession(page: Page): Promise<string> {
  return page
    .evaluate<string>(
      `JSON.stringify({ path: location.pathname, token: !!localStorage.getItem('token'), domain: localStorage.getItem('selectedDomain') })`,
    )
    .catch((e) => `(no legible: ${String(e).slice(0, 80)})`);
}
