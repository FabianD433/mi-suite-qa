/**
 * Reporter de Vitest que exporta los resultados de la corrida a JSON para el resumen ejecutivo de CI
 * (`$GITHUB_STEP_SUMMARY`, ver .github/workflows/qa-suite.yml). Se activa con `VITEST_JSON_FILE`.
 *
 * Por qué no el reporter `json` nativo: reporta un `it.fails` (defecto conocido que sigue fallando) como
 * "passed", igual que un test normal. Aquí se separa usando `testCase.options.fails`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import type { Reporter, TestModule } from 'vitest/node';

type Outcome = 'passed' | 'failed' | 'expectedFail' | 'skipped';

export interface CiTestResult {
  file: string;
  name: string;
  outcome: Outcome;
  durationMs: number | null;
  error: string | null;
}

export interface CiResults {
  generatedAt: string;
  totals: Record<Outcome | 'total', number>;
  tests: CiTestResult[];
  /** Errores fuera de un test: imports rotos, hooks beforeAll/afterAll, errores no manejados. */
  errors: { file: string; message: string }[];
}

const firstLine = (message: string | undefined) => (message ?? '').split('\n')[0].slice(0, 300);

export class CiResultsReporter implements Reporter {
  constructor(private readonly outputFile: string) {}

  onTestRunEnd(testModules: ReadonlyArray<TestModule>, unhandledErrors: ReadonlyArray<{ message?: string }>): void {
    const tests: CiTestResult[] = [];
    const errors: CiResults['errors'] = unhandledErrors.map((e) => ({ file: '(global)', message: firstLine(e.message) }));

    for (const mod of testModules) {
      const file = relative(process.cwd(), mod.moduleId).replace(/\\/g, '/');
      for (const e of mod.errors()) errors.push({ file, message: firstLine(e.message) });
      for (const suite of mod.children.allSuites()) {
        for (const e of suite.errors()) errors.push({ file, message: `${suite.fullName}: ${firstLine(e.message)}` });
      }
      for (const test of mod.children.allTests()) {
        const result = test.result();
        let outcome: Outcome;
        if (result.state === 'failed') outcome = 'failed'; // incluye un it.fails que empezó a pasar
        else if (result.state === 'passed') outcome = test.options.fails ? 'expectedFail' : 'passed';
        else outcome = 'skipped'; // skip, todo, skipIf o no ejecutado
        tests.push({
          file,
          name: test.fullName,
          outcome,
          durationMs: test.diagnostic()?.duration ?? null,
          error: result.state === 'failed' ? firstLine(result.errors?.[0]?.message) : null,
        });
      }
    }

    const count = (o: Outcome) => tests.filter((t) => t.outcome === o).length;
    const results: CiResults = {
      generatedAt: new Date().toISOString(),
      totals: { total: tests.length, passed: count('passed'), failed: count('failed'), expectedFail: count('expectedFail'), skipped: count('skipped') },
      tests,
      errors,
    };
    mkdirSync(dirname(this.outputFile), { recursive: true });
    writeFileSync(this.outputFile, JSON.stringify(results, null, 2));
  }
}
