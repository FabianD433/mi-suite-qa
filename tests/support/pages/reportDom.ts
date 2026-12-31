/**
 * Utilidades DOM compartidas por los Page Objects del Report Builder (ReportBuilderPage, ReportSectionDialog,
 * ReportVariableDialog) y de Studio (StudioPage, StudioEntityPanel, StudioRelationshipDialog, StudioPermissionsTab).
 * Muchos de esos controles no tienen id ni testid: se localizan por texto o por posición, se marcan con un atributo
 * temporal y se pulsan con un clic real de Vibium (evento de usuario).
 */
import { waitUntil, waitUntilClickable, type Page } from '../datascend';

/**
 * Marca con `data-qa-mark="<tag>"` el elemento que devuelve `expression` (JS evaluado en la página) y devuelve su
 * selector. Falla con `description` si no existe.
 */
export async function markElement(page: Page, expression: string, description: string, tag = '1'): Promise<string> {
  const found = await page.evaluate<boolean>(`(() => {
    document.querySelectorAll('[data-qa-mark="${tag}"]').forEach(e => e.removeAttribute('data-qa-mark'));
    const el = (${expression});
    if (!el) return false;
    el.setAttribute('data-qa-mark', '${tag}');
    return true;
  })()`);
  if (!found) throw new Error(`No se encontró ${description}`);
  return `[data-qa-mark="${tag}"]`;
}

/** Expresión JS: primer botón visible dentro de `scope` con ese texto exacto. */
export const buttonByText = (scope: string, text: string) =>
  `[...document.querySelectorAll('${scope} button')].find(b => b.innerText.trim() === ${JSON.stringify(text)} && b.getClientRects().length > 0)`;

/**
 * Pulsa (clic real) el elemento que devuelve `expression`. Algunos formularios (p. ej. Attributes de Studio) recrean sus
 * botones en cada render: si eso ocurre entre la marca y el clic, el elemento sigue en pantalla pero sin la marca. Se
 * vuelve a marcar y se reintenta, hasta 30 s en total. Solo se reintentan errores previos al envío del clic ("element not
 * found" y "… check failed" de Vibium), así que nunca se pulsa dos veces.
 */
export async function clickElement(page: Page, expression: string, description: string): Promise<void> {
  const end = Date.now() + 30_000;
  for (;;) {
    const sel = await markElement(page, expression, description);
    try {
      await waitUntilClickable(page, sel);
      await page.find(sel, { timeout: 5_000 }).click({ timeout: 5_000 });
      return;
    } catch (e) {
      const message = (e as Error).message;
      const notSent =
        /element not found|check failed/.test(message) ||
        (message.startsWith('Timeout esperando') && (await page.evaluate<boolean>(`!document.querySelector('${sel}')`)));
      if (!notSent || Date.now() > end) throw e;
    }
  }
}

/** Pulsa el botón visible con ese texto dentro de `scope`. */
export async function clickButton(page: Page, scope: string, text: string): Promise<void> {
  await clickElement(page, buttonByText(scope, text), `el botón "${text}"`);
}

/**
 * Pulsa `expression` y reintenta (hasta `attempts` veces) mientras `done` no se cumpla: en el builder algunos clics
 * se pierden, sobre todo justo después de guardar o mientras el formulario se re-renderiza.
 */
export async function clickUntil(page: Page, expression: string, done: string, description: string, attempts = 4): Promise<void> {
  for (let i = 1; ; i++) {
    await clickElement(page, expression, description);
    const ok = await waitUntil(page, done, 4_000).then(
      () => true,
      () => false,
    );
    if (ok) return;
    if (i >= attempts) throw new Error(`${description}: el clic no surtió efecto tras ${attempts} intentos`);
  }
}

/**
 * Elige la opción `label` de un `<select>` (por su texto visible) y espera a que quede seleccionada. Reintenta si el
 * cambio se pierde por un re-render.
 */
export async function selectByLabel(page: Page, selectSelector: string, label: string): Promise<void> {
  const value = await page.evaluate<string | null>(
    `[...(document.querySelector('${selectSelector}')?.options ?? [])].find(o => o.text.trim() === ${JSON.stringify(label)})?.value ?? null`,
  );
  if (value === null) {
    const options = await page.evaluate<string>(`[...(document.querySelector('${selectSelector}')?.options ?? [])].map(o => o.text.trim()).join(' | ')`);
    throw new Error(`El select ${selectSelector} no tiene la opción "${label}". Opciones: ${options}`);
  }
  await selectByValue(page, selectSelector, value);
}

/** Elige la opción con ese `value` de un `<select>` y espera a que quede seleccionada (con reintentos). */
export async function selectByValue(page: Page, selectSelector: string, value: string): Promise<void> {
  const check = `document.querySelector('${selectSelector}')?.value === ${JSON.stringify(value)}`;
  for (let i = 1; ; i++) {
    await page.find(selectSelector).selectOption(value);
    const ok = await waitUntil(page, check, 3_000).then(
      () => true,
      () => false,
    );
    if (ok) return;
    if (i >= 3) throw new Error(`No se pudo elegir "${value}" en ${selectSelector}`);
  }
}

/** Marca o desmarca una casilla (`selector` CSS) con un clic real y verifica el estado; reintenta si el clic se pierde. */
export async function setCheckbox(page: Page, selector: string, on: boolean): Promise<void> {
  const checked = `!!document.querySelector('${selector}')?.checked`;
  for (let i = 1; (await page.evaluate<boolean>(checked)) !== on; i++) {
    if (i > 3) throw new Error(`No se pudo ${on ? 'marcar' : 'desmarcar'} ${selector}`);
    await clickElement(page, `document.querySelector('${selector}')`, `la casilla ${selector}`);
    await waitUntil(page, `${checked} === ${on}`, 3_000).catch(() => undefined);
  }
}

/** Texto de la opción seleccionada de un `<select>` ('' si no hay). */
export function selectedLabel(page: Page, selectSelector: string): Promise<string> {
  return page.evaluate<string>(`(() => { const s = document.querySelector('${selectSelector}'); return s?.selectedOptions?.[0]?.text.trim() ?? ''; })()`);
}
