import { defineConfig } from 'vitest/config';
import { CiResultsReporter } from './tests/support/ci-results-reporter';

export default defineConfig({
  test: {
    include: ['tests/**/*.spec.ts'],
    // Antes de cada archivo E2E: idioma de la cuenta de QA en inglés (ver tests/support/e2e-setup.ts).
    setupFiles: ['./tests/support/e2e-setup.ts'],
    environment: 'node',
    // Pruebas E2E contra qa2: comparten la misma cuenta, así que van en serie.
    fileParallelism: false,
    // Runners de GitHub Actions: 2 vCPU. Un solo worker en CI garantiza un único Chromium a la vez aunque
    // se invoque Vitest sin `--no-file-parallelism`; en local, como mucho 2.
    maxWorkers: process.env.CI ? 1 : 2,
    sequence: { concurrent: false },
    testTimeout: 120_000,
    hookTimeout: 180_000,
    // Consola + reporte HTML de @vitest/ui. `singleFile`: un único <dir>/index.html autocontenido
    // (se abre directamente en el navegador, también al descargarlo como artifact de CI).
    // VITEST_HTML_DIR permite separar reportes por ejecución (CI: reports/api y reports/e2e).
    // Las capturas de tests E2E fallidos van a reports/screenshots/ (ver tests/support/datascend.ts).
    // VITEST_JSON_FILE agrega el JSON de resultados del resumen ejecutivo de CI ($GITHUB_STEP_SUMMARY).
    // Va aquí y no como `--reporter` por CLI: esos flags reemplazan esta lista y se perdería el HTML.
    reporters: [
      'default',
      ['html', { outputDir: process.env.VITEST_HTML_DIR || 'reports', singleFile: true }],
      ...(process.env.VITEST_JSON_FILE ? [new CiResultsReporter(process.env.VITEST_JSON_FILE)] : []),
    ],
  },
});
