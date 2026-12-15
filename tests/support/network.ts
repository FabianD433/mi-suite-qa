/**
 * Registro de peticiones y toasts en el navegador, compartido por los specs nuevos de Settings
 * (domains.spec.ts, role-assignments.spec.ts).
 *
 * `TRACK_SCRIPT` se inyecta como init script del contexto (`loggedInPage(b, { initScript: TRACK_SCRIPT })`),
 * así que se ejecuta en cada documento, también tras una recarga. Registra en `window.__reqs` las peticiones a
 * `/api/` (XHR y fetch) con método, URL, status (0 mientras está pendiente; -1 si se abortó o falló la red), cuerpo enviado y, en escrituras
 * por XHR, la respuesta truncada; y en `window.__toasts` todos los toasts mostrados, aunque se cierren solos
 * antes de que el test los lea. Es el mismo esquema que usan roles.spec.ts y users.spec.ts (que conservan su
 * propia copia): los Page Objects que esperan "sin listado pendiente" leen `window.__reqs` con ese formato.
 */
import { evalJson, waitUntil, type Page } from './datascend';

export interface TrackedRequest {
  method: string;
  url: string;
  status: number;
  body: string | null;
  /** Respuesta (solo escrituras por XHR, truncada a 2000 caracteres). */
  resp?: string;
}

export const TRACK_SCRIPT = `(() => {
  if (window.__qaTrack) return;
  window.__qaTrack = true;
  window.__reqs = [];
  window.__toasts = [];
  const skip = (u) => !u.includes('/api/') || /notifications|ai-assistant/.test(u);
  const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u, ...r) { this.__m = String(m).toUpperCase(); this.__u = String(u); return open.call(this, m, u, ...r); };
  XMLHttpRequest.prototype.send = function (body) {
    if (!skip(this.__u)) {
      const rec = { method: this.__m, url: this.__u.replace(location.origin, ''), status: 0, body: typeof body === 'string' ? body : null };
      window.__reqs.push(rec);
      this.addEventListener('loadend', () => {
        // Abortada o fallida (status 0): -1 para no confundirla con una petición pendiente.
        rec.status = this.status || -1;
        if (rec.method !== 'GET') { try { rec.resp = String(this.responseText ?? '').slice(0, 2000); } catch {} }
      });
    }
    return send.call(this, body);
  };
  const f = window.fetch;
  window.fetch = async (input, init = {}) => {
    const url = String(input?.url ?? input);
    if (skip(url)) return f(input, init);
    const rec = { method: String(init.method || input?.method || 'GET').toUpperCase(), url: url.replace(location.origin, ''), status: 0,
      body: typeof init.body === 'string' ? init.body : null };
    window.__reqs.push(rec);
    try {
      const r = await f(input, init);
      rec.status = r.status;
      return r;
    } catch (e) {
      rec.status = -1;
      throw e;
    }
  };
  new MutationObserver(() => {
    for (const t of document.querySelectorAll('.Toastify__toast')) {
      const text = t.innerText.trim();
      if (text && t.__seen !== text) { t.__seen = text; window.__toasts.push(text); }
    }
  }).observe(document, { subtree: true, childList: true, characterData: true });
})();`;

/** Garantiza que el documento actual registra peticiones y toasts (idempotente). */
export const ensureTracking = (page: Page) => page.evaluate(TRACK_SCRIPT);

/** Vacía el registro de peticiones y toasts y retira los toasts visibles. */
export const resetTracking = (page: Page) =>
  page.evaluate(`window.__reqs = []; window.__toasts = []; document.querySelectorAll('.Toastify__toast').forEach(t => t.remove())`);

export const trackedRequests = (page: Page) => evalJson<TrackedRequest[]>(page, 'window.__reqs ?? []');

export const trackedToasts = (page: Page) => evalJson<string[]>(page, 'window.__toasts ?? []');

/** Espera a que termine una petición `method` cuya URL cumpla `url` y devuelve la última que coincide. */
export async function waitForRequest(page: Page, method: string, url: RegExp, timeout = 20_000): Promise<TrackedRequest> {
  await waitUntil(page, `(window.__reqs ?? []).some(r => r.method === '${method}' && ${url}.test(r.url) && r.status !== 0)`, timeout).catch(async () => {
    const seen = (await trackedRequests(page).catch(() => [])).map((r) => `${r.method} ${r.url} → ${r.status}`);
    throw new Error(`No terminó ninguna petición ${method} ${url}. Registradas:\n${seen.join('\n')}`);
  });
  return (await trackedRequests(page)).filter((r) => r.method === method && url.test(r.url)).at(-1)!;
}

/** Espera a que se haya mostrado un toast con exactamente ese texto. */
export async function waitForToast(page: Page, text: string, timeout = 15_000): Promise<void> {
  await waitUntil(page, `(window.__toasts ?? []).includes(${JSON.stringify(text)})`, timeout).catch(async () => {
    throw new Error(`No se mostró el toast "${text}". Toasts: ${JSON.stringify(await trackedToasts(page).catch(() => []))}`);
  });
}
