/**
 * Setup de Vitest (`setupFiles` en vitest.config.mts) que corre antes de cada archivo de test.
 *
 * En los specs E2E deja el idioma de la cuenta de QA en inglés antes de cualquier login, también en los
 * que inician sesión con `LoginPage` sin pasar por `loggedInPage` (dashboard, login, notifications,
 * settings). Ver `ensureAccountLanguage` en tests/support/session.ts. Los specs de API (tests/APIs) no
 * dependen del idioma de la UI: se omiten.
 */
import { beforeAll, expect } from 'vitest';

beforeAll(async () => {
  const testPath = (expect.getState().testPath ?? '').replace(/\\/g, '/');
  if (testPath.includes('/tests/APIs/')) return;
  const { ensureAccountLanguage } = await import('./session');
  await ensureAccountLanguage('en');
});
