/**
 * Page Object de la pantalla de login (`/auth/login`).
 *
 * Unifica los selectores del formulario (antes `SEL.email`, `SEL.password`, `SEL.submit`) y los
 * helpers `login` (tests/support/datascend.ts) y `attemptLogin` (tests/users/users.spec.ts).
 */
import { BASE_URL, credentials, evalJson, waitForStableLocation, waitUntil, type Page } from '../datascend';
import { AppShell } from './AppShell';

export const LOGIN_SEL = {
  email: 'input[name="email"]',
  password: 'input[name="password"]',
  submit: 'button[type="submit"]',
} as const;

export interface LoginAttempt {
  /** Ruta final tras el intento (sigue en `/auth/login` si se rechazó). */
  path: string;
  /** Toasts mostrados durante el intento (p. ej. el error de credenciales). */
  toasts: string[];
  /** ¿Se guardó un token de sesión? */
  token: boolean;
}

/**
 * Elementos de la pantalla de login (verificado en QA Regression, 2026-12-18): logo `img.auth-logo`, enlace de
 * recuperación `/auth/recover-password`, enlace de registro `/auth/register`, versión de la plataforma ("Version …")
 * e imagen lateral `img[alt="auth"]`.
 */
export interface LoginBranding {
  logo: boolean;
  recoverLink: string | null;
  registerLink: string | null;
  submit: string;
  version: string;
  sideImage: boolean;
  labels: string[];
}

/** Estado de validación de un campo del formulario: clase `is-invalid`, color del borde y texto de `.invalid-feedback`. */
export interface FieldValidation {
  invalid: boolean;
  borderColor: string;
  feedback: string;
}

export class LoginPage {
  static readonly SEL = LOGIN_SEL;
  static readonly PATH = '/auth/login';
  static readonly URL = `${BASE_URL}${LoginPage.PATH}`;

  constructor(private readonly page: Page) {}

  /** Abre el login y espera al formulario. */
  async goto(): Promise<void> {
    await this.page.go(LoginPage.URL);
    await this.waitForForm();
  }

  async waitForForm(timeout?: number): Promise<void> {
    await waitUntil(this.page, `document.querySelector('${LOGIN_SEL.email}')`, timeout);
  }

  /** Espera a que i18n resuelva las claves (antes el botón muestra "login.sign-in"). */
  async waitForTranslations(): Promise<void> {
    await waitUntil(this.page, `!/^login\\./.test(document.querySelector('${LOGIN_SEL.submit}')?.innerText ?? 'login.')`);
  }

  /** ¿Está en la pantalla de login con el formulario visible? */
  async isShown(): Promise<boolean> {
    return this.page.evaluate<boolean>(
      `location.pathname === '${LoginPage.PATH}' && !!document.querySelector('${LOGIN_SEL.submit}')`,
    );
  }

  /** Texto del botón de envío ("Sign In" / "Iniciar Sesión"). */
  async submitText(): Promise<string> {
    return this.page.find(LOGIN_SEL.submit).text();
  }

  /** Logo, enlaces, versión, imagen y etiquetas de la pantalla de login. */
  async branding(): Promise<LoginBranding> {
    return evalJson<LoginBranding>(
      this.page,
      `(() => { const form = document.querySelector('${LOGIN_SEL.submit}').closest('form');
        const visible = (img) => !!img && img.complete && img.naturalWidth > 0 && img.getBoundingClientRect().width > 0;
        return {
          logo: visible(document.querySelector('img.auth-logo')),
          recoverLink: form.querySelector('a[href="/auth/recover-password"]')?.innerText.trim() ?? null,
          registerLink: form.querySelector('a[href="/auth/register"]')?.innerText.trim() ?? null,
          submit: form.querySelector('${LOGIN_SEL.submit}').innerText.trim(),
          version: [...form.querySelectorAll('p')].map(p => p.innerText.trim()).find(t => /^Version /.test(t)) ?? '',
          sideImage: visible(document.querySelector('img[alt="auth"]')),
          labels: [...form.querySelectorAll('label')].map(l => l.innerText.trim()),
        }; })()`,
    );
  }

  /** Validación visible del campo `email` o `password`. */
  async fieldValidation(field: 'email' | 'password'): Promise<FieldValidation> {
    return evalJson<FieldValidation>(
      this.page,
      `(() => { const i = document.querySelector('${LOGIN_SEL[field]}');
        return { invalid: i.classList.contains('is-invalid'), borderColor: getComputedStyle(i).borderColor,
          feedback: i.parentElement.querySelector('.invalid-feedback')?.innerText.trim() ?? '' }; })()`,
    );
  }

  async fill(email: string, password: string): Promise<void> {
    await this.page.find(LOGIN_SEL.email).fill(email);
    await this.page.find(LOGIN_SEL.password).fill(password);
  }

  async submit(): Promise<void> {
    await this.page.find(LOGIN_SEL.submit).click();
  }

  /**
   * Inicia sesión (por defecto con la cuenta de QA del `.env`), espera a salir de `/auth/login` y a que
   * la ruta se estabilice: qa2 recarga el documento tras el login, y un `page.go` o `find` lanzado en
   * plena recarga falla con "Cannot find context with specified id" o agota su timeout.
   * No espera a que haya dominio seleccionado: para eso, `loggedInPage` (tests/support/session.ts).
   */
  async login(email = credentials().email, password = credentials().password): Promise<void> {
    await this.goto();
    await this.fill(email, password);
    await this.submit();
    // La lectura puede fallar si coincide con la recarga: se trata como "aún en /auth/login".
    await waitUntil(this.page, `!location.pathname.startsWith('${LoginPage.PATH}')`, 20_000);
    await waitForStableLocation(this.page);
  }

  /**
   * Intenta iniciar sesión sin asumir que funcionará (credenciales inválidas, usuario inactivo…).
   * Registra los toasts aunque se cierren solos y devuelve dónde terminó y si quedó sesión.
   */
  async attempt(email: string, password: string): Promise<LoginAttempt> {
    await this.goto();
    // Sin traducciones, los errores se muestran como claves ("login.failed").
    await this.waitForTranslations();
    await new AppShell(this.page).trackToasts();
    await this.fill(email, password);
    await this.submit();
    await waitUntil(
      this.page,
      `(window.__toasts ?? []).length > 0 || !location.pathname.startsWith('${LoginPage.PATH}')`,
      20_000,
    );
    await this.page.wait(1000);
    return evalJson<LoginAttempt>(
      this.page,
      `{ path: location.pathname, toasts: window.__toasts, token: !!localStorage.getItem('token') }`,
    );
  }
}
