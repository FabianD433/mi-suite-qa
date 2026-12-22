/**
 * DatAscend (qa2) – Login
 * Los casos de Settings › Profile Preferences viven en tests/settings/settings.spec.ts.
 * TR1429 y TR1426 vienen del Test Run de QA Touch "Regression Test - DatAscend V 1.6.0" (módulo Auth).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { credentials, newIsolatedPage, startBrowser, waitUntil, type Browser } from './support/datascend';
import { TRACK_SCRIPT, resetTracking, trackedRequests } from './support/network';
import { LoginPage } from './support/pages/LoginPage';

/** Textos de la pantalla de login (en), verificados en QA Regression el 2026-12-18. */
const LOGIN_TEXT = {
  submit: 'Sign In',
  recoverLink: 'Forgot Password?',
  registerLink: 'Click here to register.',
  loginError: 'Login error. Please verify your information and try again.',
  invalidEmail: 'Please provide a valid email address.',
};

/** Ejemplos de TR1426. */
const INVALID_EMAILS = ['test@.com', 'test @domain.com', 'test@domain.com.'];

let b: Browser;

beforeAll(async () => {
  b = await startBrowser();
});

afterAll(async () => {
  await b?.stop();
});

describe('Login @core', () => {
  it('@smoke inicia sesión con credenciales válidas y redirige al dashboard', async () => {
    const { page } = await newIsolatedPage(b);
    await new LoginPage(page).login();
    expect(await page.url()).toContain('/dashboard');
    expect(await page.evaluate<boolean>(`!!localStorage.getItem('token')`)).toBe(true);
  });

  it('rechaza un usuario inexistente y permanece en /auth/login', async () => {
    const { page } = await newIsolatedPage(b);
    const loginPage = new LoginPage(page);
    await loginPage.waitForForm();
    await page.evaluate(`(() => {
      const send = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function (...a) {
        this.addEventListener('load', () => { if (this.responseURL.includes('/users/login')) window.__loginStatus = this.status; });
        return send.apply(this, a);
      };
    })()`);
    // Usuario inexistente a propósito: no suma intentos fallidos a la cuenta real.
    await loginPage.fill(`no-existe-${Date.now()}@example.com`, 'Incorrecta123!');
    await loginPage.submit();
    await waitUntil(page, 'window.__loginStatus');
    const status = await page.evaluate<number>('window.__loginStatus');

    expect(status).toBeGreaterThanOrEqual(400);
    expect(status).toBeLessThan(500);
    expect(await page.url()).toContain('/auth/login');
    expect(await page.evaluate<string | null>(`localStorage.getItem('token')`)).toBeFalsy();
  });

  // TR1429 (QA Touch v1.6.0): la API ya se cubre en critical-endpoints ("password incorrecta → 401"); aquí, la UI.
  // Usa la cuenta de QA con una contraseña errónea, igual que la suite de API a diario: un único intento por corrida.
  it('TR1429 – contraseña incorrecta: sigue en el login con sus elementos y muestra "Login error…" sin sesión', async () => {
    const { page } = await newIsolatedPage(b, TRACK_SCRIPT);
    const loginPage = new LoginPage(page);
    await loginPage.waitForForm();
    await loginPage.waitForTranslations();
    expect(await loginPage.branding()).toEqual({
      logo: true,
      recoverLink: LOGIN_TEXT.recoverLink,
      registerLink: LOGIN_TEXT.registerLink,
      submit: LOGIN_TEXT.submit,
      version: expect.stringMatching(/^Version \S+/),
      sideImage: true,
      labels: ['Email', 'Password'],
    });

    const attempt = await loginPage.attempt(credentials().email, `Wrong-${Date.now()}!`);
    expect(attempt).toEqual({ path: LoginPage.PATH, toasts: [LOGIN_TEXT.loginError], token: false });
    const login = (await trackedRequests(page)).filter((r) => r.method === 'POST' && r.url.endsWith('/api/v1/users/login'));
    expect(login.map((r) => r.status), 'un único POST de login, rechazado con 401').toEqual([401]);
  });

  // TR1426: la validación es del cliente (no se envía el login). La API, en cambio, responde 401 a un email mal formado
  // (BUG-04a, `it.fails` en tests/APIs/critical-endpoints.api.spec.ts): ese defecto no afecta a la UI.
  it('TR1426 – email con formato inválido: borde rojo y "Please provide a valid email address." sin enviar el login', async () => {
    const { page } = await newIsolatedPage(b, TRACK_SCRIPT);
    const loginPage = new LoginPage(page);
    await loginPage.waitForForm();
    await loginPage.waitForTranslations();
    await resetTracking(page);

    // Solo la contraseña: el email vacío se marca al enviar.
    await page.find(LoginPage.SEL.password).fill('Whatever-123!');
    await loginPage.submit();
    await waitUntil(page, `document.querySelector('${LoginPage.SEL.email}').classList.contains('is-invalid')`);
    expect((await loginPage.fieldValidation('email')).feedback).toBe(LOGIN_TEXT.invalidEmail);

    for (const email of INVALID_EMAILS) {
      await page.find(LoginPage.SEL.email).fill(email);
      await loginPage.submit();
      await page.wait(800);
      const v = await loginPage.fieldValidation('email');
      expect(v, `email "${email}"`).toMatchObject({ invalid: true, feedback: LOGIN_TEXT.invalidEmail });
      const [r, g, bl] = v.borderColor.match(/\d+/g)!.map(Number);
      expect(r > g && r > bl, `borde rojo con "${email}" (${v.borderColor})`).toBe(true);
      expect(await page.evaluate<string>('location.pathname')).toBe(LoginPage.PATH);
    }
    expect((await trackedRequests(page)).filter((r) => r.url.includes('/users/login')), 'no se envía ningún login').toEqual([]);
    expect(await page.evaluate<string | null>(`localStorage.getItem('token')`)).toBeFalsy();
  });

  it('la API de login responde 404 para un usuario inexistente', async () => {
    // Comportamiento actual de DatAscend (POST /api/v1/users/login):
    //   - email no registrado            → 404
    //   - email registrado + clave mala  → 401 "login.mismatch"
    // Este test acepta el 404 como comportamiento esperado de la API.
    // Nota de seguridad: al distinguir 404/401 la API permite saber qué emails están registrados
    // (enumeración de usuarios); queda documentado como riesgo conocido, no se valida aquí.
    // Se prueba solo por API y con un email inexistente para no sumar intentos fallidos a la cuenta real.
    const { page } = await newIsolatedPage(b);
    const status = await page.evaluate<number>(`fetch('/api/v1/users/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'no-existe-${Date.now()}@example.com', password: 'Incorrecta123!' }),
    }).then(r => r.status)`);
    expect(status).toBe(404);
  });
});
