/**
 * Page Object del modal "Add Variable" / "Edit Variable" del Report Builder (`.report-variables-modal`).
 *
 * Verificado en QA Regression (2026-12-15), con `fillReportVariableForm` / `setVariableDefaultValue` de
 * `pages/reports/ReportsPage.ts` (automation-datascend) como referencia:
 *  - Campos: Variable name (`input[name="name"]`), Label (`input[name="label"]`) y Type (TreeSelect con filtro: Boolean,
 *    Date, Date and time, Time, Number, String, Entity record). Al elegir el tipo aparece "Default Value": `input`
 *    de texto (String), `input[type=number]` (Number), `select` Yes/No con valores 'true'/'false' (Boolean) o un
 *    Calendar de PrimeReact (Date, formato MM/DD/YYYY).
 *  - "Continue" está deshabilitado hasta que el formulario es válido. Con un nombre ya usado en el reporte, el campo
 *    pasa a `is-invalid`, muestra "This name already exists." en `.invalid-feedback` y "Continue" queda deshabilitado.
 *  - Las variables se guardan con el reporte (botón Save del builder), no al pulsar Continue.
 */
import { evalJson, waitUntil, waitUntilClickable, type Page } from '../datascend';
import { buttonByText, clickElement, markElement, selectByValue } from './reportDom';
import { TreeSelect } from './TreeSelect';

const ROOT = '.report-variables-modal';

export type ReportVariableType = 'Boolean' | 'Date' | 'Date and time' | 'Time' | 'Number' | 'String' | 'Entity record';

export interface ReportVariableInput {
  name: string;
  label: string;
  type: ReportVariableType;
  /** Valor del control: 'true'/'false' (Boolean), '1' (Number), 'MM/DD/YYYY' (Date), texto (String). */
  defaultValue: string;
}

/** Expresión JS: columna (`.col`) del modal cuya etiqueta tiene ese `title`. */
const column = (title: string) => `[...document.querySelectorAll('${ROOT} .col')].find(c => c.querySelector('label.form-label[title="${title}"]'))`;

export const VARIABLE_SEL = {
  root: ROOT,
  title: `${ROOT} .modal-title`,
  close: `${ROOT} .btn-close`,
  name: `${ROOT} input[name="name"]`,
  label: `${ROOT} input[name="label"]`,
  nameFeedback: `${ROOT} input[name="name"] ~ .invalid-feedback`,
  datepicker: '.p-datepicker',
} as const;

export const VARIABLE_TEXT = {
  duplicateName: 'This name already exists.',
} as const;

export class ReportVariableDialog {
  static readonly SEL = VARIABLE_SEL;

  constructor(private readonly page: Page) {}

  async waitForOpen(): Promise<void> {
    await waitUntil(this.page, `document.querySelector('${VARIABLE_SEL.name}')`, 10_000);
    await this.page.wait(300);
  }

  async isOpen(): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('${ROOT}')`);
  }

  async title(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${VARIABLE_SEL.title}')?.innerText.trim() ?? ''`);
  }

  /** TreeSelect "Type". */
  typePicker(): TreeSelect {
    return new TreeSelect(this.page, '[data-qa-var-type]', { dismissTarget: VARIABLE_SEL.title });
  }

  private async markTypePicker(): Promise<TreeSelect> {
    await this.page.evaluate(`(() => { const t = (${column('Type')})?.querySelector('.p-treeselect'); t?.setAttribute('data-qa-var-type', '1'); })()`);
    return this.typePicker();
  }

  /** Rellena todos los campos sin pulsar Continue. */
  async fill(v: ReportVariableInput): Promise<void> {
    await this.page.find(VARIABLE_SEL.name).fill(v.name);
    await this.page.find(VARIABLE_SEL.label).fill(v.label);
    await (await this.markTypePicker()).select(v.type);
    await waitUntil(this.page, `!!(${column('Default Value')})`, 10_000);
    await this.setDefaultValue(v);
  }

  /** Escribe solo el nombre (p. ej. para comprobar la validación de duplicados). */
  async fillName(name: string): Promise<void> {
    await this.page.find(VARIABLE_SEL.name).fill(name);
  }

  async fillLabel(label: string): Promise<void> {
    await this.page.find(VARIABLE_SEL.label).fill(label);
  }

  private async setDefaultValue(v: ReportVariableInput): Promise<void> {
    if (v.type === 'Entity record') throw new Error('Las variables "Entity record" no están automatizadas');
    if (v.type === 'Boolean') {
      const sel = await markElement(this.page, `(${column('Default Value')})?.querySelector('select')`, 'el Default Value (Boolean)', 'var-default');
      await selectByValue(this.page, sel, v.defaultValue);
      return;
    }
    const sel = await markElement(this.page, `(${column('Default Value')})?.querySelector('input')`, 'el Default Value', 'var-default');
    await this.page.find(sel).fill(v.defaultValue);
    // El Calendar de Date deja abierto su popup, que tapa "Continue": se cierra con un clic en el título.
    if (v.type === 'Date' || v.type === 'Date and time') {
      for (let i = 0; i < 3 && (await this.page.evaluate<boolean>(`!!document.querySelector('${VARIABLE_SEL.datepicker}')`)); i++) {
        await this.page.find(VARIABLE_SEL.title).click();
        await this.page.wait(300);
      }
    }
  }

  /** Valores actuales del formulario (Type según el TreeSelect; Default Value según su control). */
  async values(): Promise<{ name: string; label: string; type: string; defaultValue: string }> {
    return evalJson(
      this.page,
      `{ name: document.querySelector('${VARIABLE_SEL.name}')?.value ?? '',
         label: document.querySelector('${VARIABLE_SEL.label}')?.value ?? '',
         type: (${column('Type')})?.querySelector('.p-treeselect-label')?.innerText.trim() ?? '',
         defaultValue: (${column('Default Value')})?.querySelector('input, select')?.value ?? '' }`,
    );
  }

  async isContinueEnabled(): Promise<boolean> {
    return this.page.evaluate<boolean>(`(${buttonByText(ROOT, 'Continue')})?.disabled === false`);
  }

  /** ¿El nombre está marcado inválido? Devuelve el mensaje de `.invalid-feedback` (o null si es válido). */
  async nameError(): Promise<string | null> {
    return this.page.evaluate<string | null>(
      `document.querySelector('${VARIABLE_SEL.name}')?.classList.contains('is-invalid') ? (document.querySelector('${VARIABLE_SEL.nameFeedback}')?.innerText.trim() ?? '') : null`,
    );
  }

  /** Espera a que el nombre se marque inválido y devuelve el mensaje. */
  async nameErrorEventually(timeout = 5_000): Promise<string | null> {
    await waitUntil(this.page, `document.querySelector('${VARIABLE_SEL.name}')?.classList.contains('is-invalid')`, timeout).catch(() => undefined);
    return this.nameError();
  }

  /** Pulsa "Continue" y espera a que el modal se cierre. */
  async submit(): Promise<void> {
    await waitUntil(this.page, `(${buttonByText(ROOT, 'Continue')})?.disabled === false`).catch(() => {
      throw new Error('"Continue" del modal de variable no se habilitó');
    });
    await clickElement(this.page, buttonByText(ROOT, 'Continue'), 'el botón "Continue"');
    await waitUntil(this.page, `!document.querySelector('${ROOT}')`, 10_000);
    await this.page.wait(300);
  }

  /** Cierra el modal con la X sin guardar. */
  async close(): Promise<void> {
    await waitUntilClickable(this.page, VARIABLE_SEL.close);
    await this.page.find(VARIABLE_SEL.close).click();
    await waitUntil(this.page, `!document.querySelector('${ROOT}')`, 10_000);
    await this.page.wait(300);
  }
}
