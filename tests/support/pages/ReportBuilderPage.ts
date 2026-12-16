/**
 * Page Object del Report Builder: `/settings/reports/create` y `/settings/reports/<id>/edit`.
 *
 * Verificado en QA Regression (2026-12-15), con `createReport` / `addSection` de `pages/reports/ReportsPage.ts`
 * (automation-datascend) como referencia:
 *  - Formulario `form.report-container`: Name (`input[name="name"]`, obligatorio), Description
 *    (`input[name="metadata.description"]`), interruptores `metadata.hideHeader` y `metadata.live`.
 *  - Tarjeta "Filters" con "Add Variable +" (abre ReportVariableDialog). Cada variable añadida se muestra como
 *    `label[for="variables[i].name"]` (etiqueta, botones Edit/Delete) seguida de un input de solo lectura con el valor
 *    por defecto y el placeholder `<nombre>:<tipo>`.
 *  - "Add Section" añade una tarjeta `.report-section` (Name, View `select[name="type"]`, Size `select[name="width"]`
 *    2–12, acciones Duplicate / Edit ⚙ / Delete). ⚙ abre ReportSectionDialog.
 *  - Save (`button[type=submit]`): crea con `POST /api/v1/queries` (201, toast "Report saved successfully",
 *    la URL pasa a `/settings/reports/<id>/edit`) o actualiza con `PUT /api/v1/queries/<id>`.
 *    El reporte es una "custom query": `queries[]` son las secciones y `variables[]` los filtros.
 */
import { evalJson, waitUntil, waitUntilClickable, type Page } from '../datascend';
import { resetTracking, waitForRequest, type TrackedRequest } from '../network';
import { navigate } from '../session';
import { buttonByText, clickElement, clickUntil, markElement, selectByValue, selectedLabel } from './reportDom';
import { ReportSectionDialog } from './ReportSectionDialog';
import { ReportVariableDialog, type ReportVariableInput } from './ReportVariableDialog';

const FORM = 'form.report-container';
const SECTION = '.report-section';

export type SectionType = 'table' | 'counter' | 'bar' | 'pie' | 'editableCard' | 'iframe';

export const SECTION_TYPE_LABEL: Record<SectionType, string> = {
  table: 'Table',
  counter: 'Counter',
  bar: 'Bar Chart',
  pie: 'Pie Chart',
  editableCard: 'Editable Card',
  iframe: 'Embedded Page',
};

export interface SectionInput {
  name: string;
  type: SectionType;
  /** Columnas de la rejilla (2–12). */
  width?: number;
}

export interface VariableRow {
  label: string;
  /** Placeholder `<nombre>:<tipo>`. */
  placeholder: string;
  value: string;
}

export const BUILDER_SEL = {
  form: FORM,
  name: `${FORM} input[name="name"]`,
  description: `${FORM} input[name="metadata.description"]`,
  hideHeader: `${FORM} input[name="metadata.hideHeader"]`,
  live: `${FORM} input[name="metadata.live"]`,
  save: `${FORM} button[type="submit"]`,
  section: SECTION,
  variableLabel: `${FORM} label[for^="variables"]`,
} as const;

export const BUILDER_TEXT = {
  saved: 'Report saved successfully',
} as const;

export class ReportBuilderPage {
  static readonly SEL = BUILDER_SEL;

  constructor(private readonly page: Page) {}

  async gotoCreate(): Promise<void> {
    await navigate(this.page, '/settings/reports/create');
    await this.waitForLoaded();
  }

  async gotoEdit(id: string): Promise<void> {
    await navigate(this.page, `/settings/reports/${id}/edit`);
    await this.waitForLoaded();
    // En edición el nombre llega por API después del primer render.
    await waitUntil(this.page, `document.querySelector('${BUILDER_SEL.name}')?.value !== ''`, 20_000);
    await this.page.wait(800);
  }

  async waitForLoaded(): Promise<void> {
    await waitUntil(this.page, `document.querySelector('${BUILDER_SEL.name}') && !!(${buttonByText(FORM, 'Add Section')})`, 20_000);
    await this.page.wait(800);
  }

  // ── Metadatos ──────────────────────────────────────────────────────────────────

  async setName(name: string): Promise<void> {
    await this.page.find(BUILDER_SEL.name).fill(name);
  }

  async name(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${BUILDER_SEL.name}')?.value ?? ''`);
  }

  async setDescription(text: string): Promise<void> {
    await this.page.find(BUILDER_SEL.description).fill(text);
  }

  async description(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${BUILDER_SEL.description}')?.value ?? ''`);
  }

  // ── Variables (tarjeta Filters) ────────────────────────────────────────────────

  /** Pulsa "Add Variable +" y devuelve el modal abierto. */
  async openAddVariable(): Promise<ReportVariableDialog> {
    const dialog = new ReportVariableDialog(this.page);
    await clickUntil(this.page, buttonByText(FORM, 'Add Variable +'), `document.querySelector('${ReportVariableDialog.SEL.name}')`, '"Add Variable +"');
    await dialog.waitForOpen();
    return dialog;
  }

  /** Añade una variable completa (modal → Continue). */
  async addVariable(v: ReportVariableInput): Promise<void> {
    const dialog = await this.openAddVariable();
    await dialog.fill(v);
    await dialog.submit();
    await waitUntil(this.page, `[...document.querySelectorAll('${BUILDER_SEL.variableLabel} span[title]')].some(s => s.innerText.trim() === ${JSON.stringify(v.label)})`, 10_000);
  }

  /** Variables mostradas en "Filters": etiqueta, placeholder `<nombre>:<tipo>` y valor por defecto. */
  async variables(): Promise<VariableRow[]> {
    return evalJson<VariableRow[]>(
      this.page,
      `[...document.querySelectorAll('${BUILDER_SEL.variableLabel}')].map(l => {
        const input = l.parentElement?.querySelector('input');
        return { label: l.querySelector('span[title]')?.innerText.trim() ?? '', placeholder: input?.placeholder ?? '', value: input?.value ?? '' };
      })`,
    );
  }

  /** Abre el modal de edición (⚙) de la variable con esa etiqueta. */
  async openEditVariable(label: string): Promise<ReportVariableDialog> {
    const btn = `[...document.querySelectorAll('${BUILDER_SEL.variableLabel}')].find(l => l.querySelector('span[title]')?.innerText.trim() === ${JSON.stringify(label)})?.querySelector('button[title="Edit"]')`;
    await clickUntil(this.page, btn, `document.querySelector('${ReportVariableDialog.SEL.name}')`, `Edit de la variable ${label}`);
    const dialog = new ReportVariableDialog(this.page);
    await dialog.waitForOpen();
    return dialog;
  }

  // ── Secciones ──────────────────────────────────────────────────────────────────

  async sectionCount(): Promise<number> {
    return this.page.evaluate<number>(`document.querySelectorAll('${SECTION}').length`);
  }

  private sectionExpr(index: number): string {
    return `document.querySelectorAll('${SECTION}')[${index}]`;
  }

  /** "Add Section" y rellena la tarjeta nueva. Devuelve su índice. */
  async addSection(s: SectionInput): Promise<number> {
    const count = await this.sectionCount();
    await clickUntil(this.page, buttonByText(FORM, 'Add Section'), `document.querySelectorAll('${SECTION}').length === ${count + 1}`, '"Add Section"');
    await this.setSection(count, s);
    return count;
  }

  /**
   * Cambia tipo, ancho y nombre de la tarjeta `index`. El nombre va al final: cambiar el View re-renderiza la tarjeta
   * y puede devolver el Name a su valor anterior (en CI quedó '' y el Save no se habilitaba). Tras escribirlo se
   * comprueba que el valor sigue en el DOM después de una pausa, y se reescribe si se perdió.
   */
  async setSection(index: number, s: SectionInput): Promise<void> {
    const card = this.sectionExpr(index);
    const typeSel = await markElement(this.page, `${card}?.querySelector('select[name="type"]')`, `el tipo de la sección ${index}`, 'sec-type');
    await selectByValue(this.page, typeSel, s.type);
    if (s.width) {
      const widthSel = await markElement(this.page, `${card}?.querySelector('select[name="width"]')`, `el tamaño de la sección ${index}`, 'sec-width');
      await selectByValue(this.page, widthSel, String(s.width));
    }
    await this.page.wait(300);
    const nameValue = `${card}?.querySelector('input[name="name"]')?.value`;
    for (let i = 1; ; i++) {
      const nameSel = await markElement(this.page, `${card}?.querySelector('input[name="name"]')`, `el nombre de la sección ${index}`, 'sec-name');
      await this.page.find(nameSel).fill(s.name);
      const ok = await waitUntil(this.page, `${nameValue} === ${JSON.stringify(s.name)}`, 3_000).then(
        () => true,
        () => false,
      );
      // Estable: sigue ahí tras el siguiente render.
      if (ok) {
        await this.page.wait(400);
        if ((await this.page.evaluate<string>(`${nameValue} ?? ''`)) === s.name) return;
      }
      if (i >= 3) {
        throw new Error(`El nombre de la sección ${index} no se mantuvo ("${await this.page.evaluate<string>(`${nameValue} ?? ''`)}" en vez de "${s.name}")`);
      }
    }
  }

  /** Nombre, tipo (texto visible) y ancho de cada tarjeta. */
  async sections(): Promise<{ name: string; view: string; size: string }[]> {
    const n = await this.sectionCount();
    const out: { name: string; view: string; size: string }[] = [];
    for (let i = 0; i < n; i++) {
      const card = this.sectionExpr(i);
      const name = await this.page.evaluate<string>(`${card}?.querySelector('input[name="name"]')?.value ?? ''`);
      const typeSel = await markElement(this.page, `${card}?.querySelector('select[name="type"]')`, `el tipo de la sección ${i}`, 'sec-type');
      const widthSel = await markElement(this.page, `${card}?.querySelector('select[name="width"]')`, `el tamaño de la sección ${i}`, 'sec-width');
      out.push({ name, view: await selectedLabel(this.page, typeSel), size: await selectedLabel(this.page, widthSel) });
    }
    return out;
  }

  /** Abre el panel "Section configuration" (⚙) de la tarjeta `index`. */
  async openSectionConfig(index: number): Promise<ReportSectionDialog> {
    const dialog = new ReportSectionDialog(this.page);
    await clickUntil(this.page, `${this.sectionExpr(index)}?.querySelector('[title="Edit"]')`, `document.querySelector('${ReportSectionDialog.SEL.name}')`, `⚙ de la sección ${index}`);
    await dialog.waitForOpen();
    return dialog;
  }

  // ── Guardar ────────────────────────────────────────────────────────────────────

  async isSaveEnabled(): Promise<boolean> {
    return this.page.evaluate<boolean>(`document.querySelector('${BUILDER_SEL.save}')?.disabled === false`);
  }

  /**
   * Pulsa Save y devuelve la escritura del reporte ya terminada: `POST /api/v1/queries` al crear,
   * `PUT /api/v1/queries/<id>` al editar. Requiere el registro de peticiones de tests/support/network.ts.
   */
  async save(method: 'POST' | 'PUT'): Promise<TrackedRequest> {
    const enabled = `document.querySelector('${BUILDER_SEL.save}')?.disabled === false`;
    // En QA Regression Save tarda a veces en habilitarse (o no se habilita) aunque el formulario esté completo; si
    // pasa, el error incluye los errores de validación de Formik para diagnosticarlo.
    await waitUntil(this.page, enabled, 40_000).catch(async () => {
      throw new Error(`Save sigue deshabilitado. Estado del formulario: ${await this.formDiagnostics()}`);
    });
    await resetTracking(this.page);
    await waitUntilClickable(this.page, BUILDER_SEL.save);
    await clickElement(this.page, `document.querySelector('${BUILDER_SEL.save}')`, 'el botón Save');
    return waitForRequest(this.page, method, method === 'POST' ? /\/api\/v1\/queries$/ : /\/api\/v1\/queries\/[0-9a-f-]+$/, 30_000);
  }

  /** Resumen para diagnosticar un Save deshabilitado: campos inválidos y texto de cada tarjeta de sección. */
  async formDiagnostics(): Promise<string> {
    return this.page.evaluate<string>(`JSON.stringify({
      inputs: [...document.querySelectorAll('${FORM} input[name], ${FORM} select[name]')].map(e => e.name + '=' + (e.type === 'checkbox' ? e.checked : e.value)),
      formState: (() => {
        // Errores del formulario (react-hook-form o Formik): se busca en las fibras de React (hacia arriba desde el formulario) un \`control\`.
        const el = document.querySelector('${FORM}');
        const key = el && Object.keys(el).find(k => k.startsWith('__reactFiber$'));
        const seen = new WeakSet();
        const safe = (v, d = 0) => { if (v === null || typeof v !== 'object') return v; if (seen.has(v) || d > 6) return '…'; seen.add(v);
          if (Array.isArray(v)) return v.map(x => safe(x, d + 1));
          const o = {}; for (const [k, x] of Object.entries(v)) { if (k === 'ref' || typeof x === 'function') continue; o[k] = safe(x, d + 1); } return o; };
        for (let f = key ? el[key] : null, i = 0; f && i < 60; f = f.return, i++) {
          const c = f.memoizedProps?.control ?? f.memoizedProps?.methods?.control;
          if (c?._formState) return safe({ lib: 'rhf', errors: c._formState.errors, isValid: c._formState.isValid, isSubmitting: c._formState.isSubmitting });
          // Formik: el proveedor de contexto lleva { values, errors, isValid, dirty… }.
          const v = f.memoizedProps?.value;
          if (v && typeof v === 'object' && 'errors' in v && 'values' in v) return safe({ lib: 'formik', errors: v.errors, isValid: v.isValid, dirty: v.dirty, isSubmitting: v.isSubmitting, isValidating: v.isValidating });
        }
        return null;
      })(),
      pending: (window.__reqs ?? []).filter(r => r.status === 0).map(r => r.method + ' ' + r.url),
      invalid: [...document.querySelectorAll('${FORM} .is-invalid, ${FORM} :invalid')].map(e => (e.name || e.id || e.className) + '=' + (e.value ?? '')),
      feedback: [...document.querySelectorAll('${FORM} .invalid-feedback, ${FORM} .text-danger')].map(e => e.innerText.trim()).filter(Boolean),
      sections: [...document.querySelectorAll('${SECTION}')].map(c => c.innerText.replace(/\\s+/g, ' ').trim().slice(0, 200)),
    })`);
  }

  /** Id del reporte según la URL de edición (null en /create). */
  async idFromUrl(): Promise<string | null> {
    const path = await this.page.evaluate<string>('location.pathname');
    return path.match(/\/settings\/reports\/([0-9a-f-]{36})\/edit/)?.[1] ?? null;
  }
}
