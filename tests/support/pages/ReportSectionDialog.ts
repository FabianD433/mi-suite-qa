/**
 * Page Object del panel "Section configuration" del Report Builder (offcanvas `.report-section-offcanvas.show`), que se
 * abre con el botón ⚙ (title="Edit") de una sección.
 *
 * Verificado en QA Regression (2026-12-15), con `configureSection` de `pages/reports/ReportsPage.ts`
 * (automation-datascend) como referencia; QA Regression difiere de aquella versión en la "Component configuration":
 *  - Custom query: Entity (TreeSelect con filtro; las entidades son nodos expandibles "Sprint M(+)"), "+ Rule"
 *    (`[data-testid="add-rule"]`) y reglas `.rule` con selects `fields` / `operators` / `value-source-selector` y un
 *    último select de valor. Al elegir la entidad la app añade una regla por defecto `deleted = false`. Cambiar el
 *    campo de una regla devuelve su origen a "field": se elige campo → operador → origen → valor. Con origen
 *    "variable" el valor es `{{<nombre>}}` y su texto, la etiqueta de la variable.
 *  - Output configuration: "Add field" añade una fila `.report-field-row` (campo por defecto "<Entidad>.id", Direct)
 *    con un TreeSelect de campo (`.editor-tree-select`, etiquetas "Sprint M.Title"…) y un Dropdown de relación
 *    (Direct, Group, MAX, AVG, SUM, Count, MIN, Record Link).
 *  - Component configuration (formulario rjsf), según el tipo FIJADO EN LA TARJETA antes de abrir el panel (cambiar
 *    el View dentro del panel no re-renderiza este bloque):
 *      Table: Identifier Field (`#root_idField`), Add Column, Icon, Color Theme.
 *      Counter: Field (`#root_field`), Icon, Color Theme.
 *      Bar / Pie Chart: sin un campo de salida "Group", Field to Aggregate (`#root_fieldToAggregate`); con él, los
 *        ejes de categoría y valor ("X Axis (Category)" / "Y Axis (Value)" en Bar). Todos son TreeSelect. Icon y
 *        Color Theme (Pie añade Custom Color Mapping).
 *      Editable Card: Identifier Field, Visible Cards Count, Scroll Direction, Group By Field, Parent Entity,
 *        Refresh on Save, Add Column, Icon, Color Theme.
 *      Embedded Page: Page (TreeSelect) y URL (`#root_url`); sin entidad ni Color Theme.
 *  - Icon (`[for="root_icon"]`): dropdown cuyas opciones son solo iconos SVG sin texto (la primera, "—", es ninguno);
 *    el elegido se pinta en el botón del dropdown y se guarda por nombre en `metadata.widget.icon` (p. ej. "home"). En
 *    la vista, el contador lo muestra a la izquierda con el color del tema (verificado el 2026-12-18).
 *  - Color Theme: 7 muestras (botones sin texto) cuyo `style` lleva `linear-gradient(<color> 50%, …)`; la seleccionada
 *    tiene `border: 3px solid`. Por defecto, la verde azulada `rgb(7, 154, 162)`.
 */
import { evalJson, waitUntil, waitUntilClickable, type Page } from '../datascend';
import { clickElement, clickUntil, markElement, selectByLabel, selectByValue, selectedLabel } from './reportDom';
import { TreeSelect } from './TreeSelect';

const D = '.report-section-offcanvas.show';

export type FieldRelationship = 'Direct' | 'Group' | 'MAX' | 'AVG' | 'SUM' | 'Count' | 'MIN' | 'Record Link';
export type RuleOperator = '=' | '!=' | 'contains' | 'does not contain' | 'begins with' | '<' | '<=' | '>' | '>=' | 'is null' | 'is not null';

export interface ReportFieldInput {
  /** Etiqueta del campo en el TreeSelect, p. ej. "Sprint M.Title". */
  field: string;
  relationship: FieldRelationship;
}

export interface QueryRuleInput {
  /** Texto de la opción del campo, p. ej. "Sprint M.Title". */
  field: string;
  /** Texto del operador (por defecto "="). */
  operator?: RuleOperator;
  valueSource: 'value' | 'variable';
  /** Con `variable`: etiqueta de la variable. Con `value`: texto de la opción o valor a escribir. */
  value: string;
}

export interface RuleState {
  field: string;
  operator: string;
  valueSource: string;
  value: string;
}

/** Colores de Color Theme (primer color del degradado de cada muestra). */
export const COLOR_THEMES = {
  dark: 'rgb(35, 45, 66)',
  blue: 'rgb(58, 87, 232)',
  teal: 'rgb(7, 154, 162)',
  orange: 'rgb(241, 106, 27)',
  red: 'rgb(192, 50, 33)',
  purple: 'rgb(78, 46, 135)',
  gray: 'rgb(52, 73, 94)',
} as const;
export type ColorTheme = keyof typeof COLOR_THEMES;

export const SECTION_DIALOG_SEL = {
  root: D,
  title: `${D} .offcanvas-title`,
  close: `${D} .btn-close`,
  name: `${D} input[name="name"]`,
  type: `${D} select[name="type"]`,
  width: `${D} select[name="width"]`,
  addRule: `${D} [data-testid="add-rule"]`,
  rule: `${D} .rule`,
  addField: `${D} .add-report-field-btn`,
  fieldRow: `${D} .report-field-row`,
  idField: `${D} #root_idField`,
  counterField: `${D} #root_field`,
  visibleCount: `${D} #root_visibleCount`,
  direction: `${D} #root_direction`,
  url: `${D} #root_url`,
  colorSwatch: `${D} [for="root_colorTheme"] + div button`,
  iconToggle: `${D} [for="root_icon"] + div .dropdown-toggle`,
  iconItem: `${D} [for="root_icon"] + div .dropdown-menu .dropdown-item`,
} as const;

/** JS: firma de un icono SVG (los `d` de sus trazos), para compararlo entre el builder y la vista. */
export const SVG_SIGNATURE = `(svg) => svg ? [...svg.querySelectorAll('path')].map(p => p.getAttribute('d')).join('|') : ''`;

export class ReportSectionDialog {
  static readonly SEL = SECTION_DIALOG_SEL;

  constructor(private readonly page: Page) {}

  /**
   * Espera al panel y a que el formulario se hidrate: el input Name aparece antes de recibir el valor de la tarjeta.
   * Si la tarjeta tiene nombre, se espera (sin fallar) a que el panel lo refleje.
   */
  async waitForOpen(): Promise<void> {
    await waitUntil(this.page, `document.querySelector('${SECTION_DIALOG_SEL.name}')`, 10_000);
    await waitUntil(this.page, `document.querySelector('${SECTION_DIALOG_SEL.name}')?.value !== ''`, 5_000).catch(() => undefined);
    await this.page.wait(500);
  }

  async isOpen(): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('${D}')`);
  }

  async title(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${SECTION_DIALOG_SEL.title}')?.innerText.trim() ?? ''`);
  }

  /**
   * Name, View y Size del panel. Con `expected`, espera (hasta 10 s) a que el DOM lo refleje antes de leerlo, para no
   * leer un formulario a medio hidratar; si no llega, devuelve lo que haya y el `expect` del test muestra la diferencia.
   */
  async basics(expected?: { name: string; view: string; size: string }): Promise<{ name: string; view: string; size: string }> {
    if (expected) {
      const t = (s: string) => `document.querySelector('${s}')?.selectedOptions?.[0]?.text.trim()`;
      await waitUntil(
        this.page,
        `document.querySelector('${SECTION_DIALOG_SEL.name}')?.value === ${JSON.stringify(expected.name)} && ${t(SECTION_DIALOG_SEL.type)} === ${JSON.stringify(expected.view)} && ${t(SECTION_DIALOG_SEL.width)} === ${JSON.stringify(expected.size)}`,
        10_000,
      ).catch(() => undefined);
    }
    return {
      name: await this.page.evaluate<string>(`document.querySelector('${SECTION_DIALOG_SEL.name}')?.value ?? ''`),
      view: await selectedLabel(this.page, SECTION_DIALOG_SEL.type),
      size: await selectedLabel(this.page, SECTION_DIALOG_SEL.width),
    };
  }

  // ── Custom query ───────────────────────────────────────────────────────────────

  /** TreeSelect "Entity" (el primero del panel). */
  async entityPicker(): Promise<TreeSelect> {
    await markElement(this.page, `document.querySelector('${D} .p-treeselect')`, 'el selector de entidad', 'entity');
    return new TreeSelect(this.page, '[data-qa-mark="entity"]', { dismissTarget: SECTION_DIALOG_SEL.title });
  }

  async entity(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${D} .p-treeselect .p-treeselect-label')?.innerText.trim() ?? ''`);
  }

  /** Elige la entidad y espera al constructor de reglas (la app añade una regla por defecto). */
  async selectEntity(label: string): Promise<void> {
    await (await this.entityPicker()).select(label);
    await waitUntil(this.page, `document.querySelector('${SECTION_DIALOG_SEL.addRule}') && document.querySelector('${SECTION_DIALOG_SEL.rule}')`, 15_000);
    await this.page.wait(500);
  }

  async ruleCount(): Promise<number> {
    return this.page.evaluate<number>(`document.querySelectorAll('${SECTION_DIALOG_SEL.rule}').length`);
  }

  /** Estado de las reglas (texto de cada select). */
  async rules(): Promise<RuleState[]> {
    return evalJson<RuleState[]>(
      this.page,
      `[...document.querySelectorAll('${SECTION_DIALOG_SEL.rule}')].map(r => {
        const t = (s) => s?.selectedOptions?.[0]?.text.trim() ?? '';
        const selects = [...r.querySelectorAll('select')];
        const valueEl = selects.at(-1) !== r.querySelector('[data-testid="value-source-selector"]') ? selects.at(-1) : r.querySelector('input');
        return { field: t(r.querySelector('[data-testid="fields"]')), operator: t(r.querySelector('[data-testid="operators"]')),
          valueSource: r.querySelector('[data-testid="value-source-selector"]')?.value ?? '',
          value: valueEl?.tagName === 'SELECT' ? t(valueEl) : (valueEl?.value ?? '') };
      })`,
    );
  }

  /**
   * Configura la regla `index` (campo → operador → origen → valor). Si `index` es igual al número de reglas, añade
   * una nueva con "+ Rule".
   */
  async setRule(index: number, rule: QueryRuleInput): Promise<void> {
    const count = await this.ruleCount();
    if (index === count) {
      await clickUntil(this.page, `document.querySelector('${SECTION_DIALOG_SEL.addRule}')`, `document.querySelectorAll('${SECTION_DIALOG_SEL.rule}').length === ${count + 1}`, '"+ Rule"');
    } else if (index > count) {
      throw new Error(`No existe la regla ${index} (hay ${count})`);
    }
    const ruleExpr = `document.querySelectorAll('${SECTION_DIALOG_SEL.rule}')[${index}]`;
    const sel = async (testid: string, tag: string) =>
      markElement(this.page, `${ruleExpr}?.querySelector('[data-testid="${testid}"]')`, `el select ${testid} de la regla ${index}`, tag);
    await selectByLabel(this.page, await sel('fields', 'rule-field'), rule.field);
    await selectByLabel(this.page, await sel('operators', 'rule-op'), rule.operator ?? '=');
    await selectByValue(this.page, await sel('value-source-selector', 'rule-src'), rule.valueSource);
    await this.page.wait(300);
    const valueSel = await markElement(this.page, `[...${ruleExpr}.querySelectorAll('select, input:not([type=hidden])')].at(-1)`, `el valor de la regla ${index}`, 'rule-value');
    const isSelect = await this.page.evaluate<boolean>(`document.querySelector('${valueSel}')?.tagName === 'SELECT'`);
    if (isSelect) await selectByLabel(this.page, valueSel, rule.value);
    else await this.page.find(valueSel).fill(rule.value);
  }

  // ── Output configuration ───────────────────────────────────────────────────────

  async fieldCount(): Promise<number> {
    return this.page.evaluate<number>(`document.querySelectorAll('${SECTION_DIALOG_SEL.fieldRow}').length`);
  }

  /** Campos de salida (etiqueta del campo y relación), en orden. */
  async fields(): Promise<ReportFieldInput[]> {
    return evalJson<ReportFieldInput[]>(
      this.page,
      `[...document.querySelectorAll('${SECTION_DIALOG_SEL.fieldRow}')].map(r => ({
        field: r.querySelector('.editor-tree-select .p-treeselect-label')?.innerText.trim() ?? '',
        relationship: r.querySelector('.p-dropdown .p-dropdown-label')?.innerText.trim() ?? '' }))`,
    );
  }

  /** "Add field": añade una fila y le asigna campo (buscándolo por su última parte) y relación. */
  async addField(f: ReportFieldInput): Promise<void> {
    const count = await this.fieldCount();
    await clickUntil(this.page, `document.querySelector('${SECTION_DIALOG_SEL.addField}')`, `document.querySelectorAll('${SECTION_DIALOG_SEL.fieldRow}').length === ${count + 1}`, '"Add field"');
    // La fila se re-monta al cambiar el campo (su key depende de él): se localiza siempre por posición.
    const row = `document.querySelectorAll('${SECTION_DIALOG_SEL.fieldRow}')[${count}]`;
    await this.pickRowField(row, f.field);
    await this.setRelationship(row, f.relationship);
  }

  private async pickRowField(row: string, label: string): Promise<void> {
    const current = `${row}?.querySelector('.editor-tree-select .p-treeselect-label')?.innerText.trim()`;
    const option = `${TreeSelect.option(label)} > .p-treenode-content`;
    for (let i = 1; ; i++) {
      if ((await this.page.evaluate<string>(`${current} ?? ''`)) === label) break;
      await clickElement(this.page, `${row}?.querySelector('.editor-tree-select')`, 'el selector de campo');
      await waitUntil(this.page, `document.querySelector('${TreeSelect.FILTER}')`, 5_000).catch(() => undefined);
      if (await this.page.evaluate<boolean>(`!!document.querySelector('${TreeSelect.FILTER}')`)) {
        await this.page.find(TreeSelect.FILTER).fill(label.split('.').pop() ?? label);
      }
      const found = await waitUntil(this.page, `document.querySelector('${option}')`, 5_000).then(
        () => true,
        () => false,
      );
      if (found) await this.page.find(option).click();
      const ok = await waitUntil(this.page, `${current} === ${JSON.stringify(label)}`, 3_000).then(
        () => true,
        () => false,
      );
      if (ok) break;
      await this.dismissOverlay();
      if (i >= 4) throw new Error(`No se pudo elegir el campo ${label}`);
    }
    await this.dismissOverlay();
  }

  /** Cierra un panel de TreeSelect/Dropdown abierto con un clic en el título del panel (Escape cerraría el offcanvas). */
  private async dismissOverlay(): Promise<void> {
    const open = `document.querySelector('${TreeSelect.PANEL}, .p-dropdown-panel')`;
    for (let i = 0; i < 3 && (await this.page.evaluate<boolean>(`!!${open}`)); i++) {
      await this.page.wait(500);
      if (!(await this.page.evaluate<boolean>(`!!${open}`))) break;
      await this.page.find(SECTION_DIALOG_SEL.title).click();
      await this.page.wait(300);
    }
  }

  private async setRelationship(row: string, relationship: FieldRelationship): Promise<void> {
    const label = `${row}?.querySelector('.p-dropdown .p-dropdown-label')?.innerText.trim()`;
    for (let i = 1; ; i++) {
      if ((await this.page.evaluate<string>(`${label} ?? ''`)) === relationship) return;
      await clickElement(this.page, `${row}?.querySelector('.p-dropdown')`, 'el selector de relación');
      const option = `[...document.querySelectorAll('.p-dropdown-panel [role=option]')].find(o => (o.getAttribute('aria-label') || o.innerText).trim() === ${JSON.stringify(relationship)})`;
      await waitUntil(this.page, `!!(${option})`, 5_000).catch(() => undefined);
      if (await this.page.evaluate<boolean>(`!!(${option})`)) await clickElement(this.page, option, `la relación ${relationship}`);
      const ok = await waitUntil(this.page, `${label} === ${JSON.stringify(relationship)}`, 3_000).then(
        () => true,
        () => false,
      );
      await this.dismissOverlay();
      if (ok) return;
      if (i >= 3) throw new Error(`No se pudo elegir la relación ${relationship}`);
    }
  }

  // ── Component configuration ────────────────────────────────────────────────────

  /** Elige en un select de la configuración (`#root_*`) la opción con ese texto. */
  async selectComponentOption(selector: string, label: string): Promise<void> {
    await waitUntil(this.page, `[...(document.querySelector('${selector}')?.options ?? [])].some(o => o.text.trim() === ${JSON.stringify(label)})`, 10_000).catch(() => undefined);
    await selectByLabel(this.page, selector, label);
  }

  async componentSelectLabel(selector: string): Promise<string> {
    return selectedLabel(this.page, selector);
  }

  /** Opciones (texto) de un select de la configuración. */
  async componentOptions(selector: string): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...(document.querySelector('${selector}')?.options ?? [])].map(o => o.text.trim()).filter(Boolean)`);
  }

  /**
   * Controles TreeSelect de la "Component configuration" (`#root_<id>`): id, etiqueta y valor mostrado. En Bar / Pie
   * Chart dependen de los campos de salida: sin un campo "Group" piden "Field to Aggregate"; con él, los ejes
   * ("X Axis (Category)" / "Y Axis (Value)" en Bar). Sus opciones cuelgan del nodo de la entidad con la forma
   * "<Entidad>.<Relación>.<clave>" (p. ej. "Sprint M.Count.title"; un campo Group aparece como "…Direct.<clave>").
   */
  async componentTreeFields(): Promise<{ id: string; label: string; value: string }[]> {
    return evalJson(
      this.page,
      `[...document.querySelectorAll('${D} form.rjsf [id^="root_"]')].filter(e => e.querySelector('.p-treeselect')).map(e => ({
        id: e.id.replace(/^root_/, ''),
        label: document.querySelector('${D} label[for="' + e.id + '"]')?.innerText.replace('*', '').trim() ?? '',
        value: e.querySelector('.p-treeselect-label')?.innerText.trim() ?? '' }))`,
    );
  }

  /** Elige `label` en el TreeSelect `#root_<id>` de la configuración (lo busca por `filterText`). */
  async selectComponentTree(id: string, label: string, filterText: string): Promise<void> {
    const root = `${D} #root_${id} .p-treeselect`;
    await waitUntil(this.page, `document.querySelector('${root}')`, 10_000);
    await new TreeSelect(this.page, root, { dismissTarget: SECTION_DIALOG_SEL.title }).select(label, { filterText });
  }

  async setUrl(url: string): Promise<void> {
    await this.page.find(SECTION_DIALOG_SEL.url).fill(url);
  }

  async url(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${SECTION_DIALOG_SEL.url}')?.value ?? ''`);
  }

  async setVisibleCount(n: string): Promise<void> {
    await this.page.find(SECTION_DIALOG_SEL.visibleCount).fill(n);
  }

  // ── Icon ───────────────────────────────────────────────────────────────────────

  /** Abre el dropdown Icon y devuelve cuántas opciones tiene (incluida "—"). */
  async openIconMenu(): Promise<number> {
    await clickElement(this.page, `document.querySelector('${SECTION_DIALOG_SEL.iconToggle}')`, 'el dropdown Icon');
    await waitUntil(this.page, `document.querySelector('${SECTION_DIALOG_SEL.iconItem}')?.closest('.dropdown-menu.show')`, 5_000);
    return this.page.evaluate<number>(`document.querySelectorAll('${SECTION_DIALOG_SEL.iconItem}').length`);
  }

  /**
   * Elige el icono de la posición `index` (0 = "—", ninguno) y espera a que el botón del dropdown lo muestre.
   * Devuelve la firma de su SVG (SVG_SIGNATURE).
   */
  async selectIcon(index: number): Promise<string> {
    await this.openIconMenu();
    const item = `document.querySelectorAll('${SECTION_DIALOG_SEL.iconItem}')[${index}]`;
    const signature = await this.page.evaluate<string>(`(${SVG_SIGNATURE})((${item})?.querySelector('svg'))`);
    await clickElement(this.page, item, `el icono ${index}`);
    await waitUntil(this.page, `(${SVG_SIGNATURE})(document.querySelector('${SECTION_DIALOG_SEL.iconToggle} svg')) === ${JSON.stringify(signature)}`, 5_000);
    await this.page.wait(300);
    return signature;
  }

  /** Firma del icono que muestra el botón del dropdown ('' si ninguno). */
  async selectedIcon(): Promise<string> {
    return this.page.evaluate<string>(`(${SVG_SIGNATURE})(document.querySelector('${SECTION_DIALOG_SEL.iconToggle} svg'))`);
  }

  // ── Color Theme ────────────────────────────────────────────────────────────────

  /** Color de cada muestra y cuál está seleccionada (borde de 3px). */
  async colorSwatches(): Promise<{ color: string; selected: boolean }[]> {
    return evalJson(
      this.page,
      `[...document.querySelectorAll('${SECTION_DIALOG_SEL.colorSwatch}')].map(b => {
        const s = b.getAttribute('style') ?? '';
        return { color: (s.match(/linear-gradient\\((rgb\\([^)]*\\))/) ?? [])[1] ?? '', selected: /border:\\s*3px solid/.test(s) };
      })`,
    );
  }

  /** Tema seleccionado (clave de COLOR_THEMES), o null si ninguno o desconocido. */
  async selectedColorTheme(): Promise<ColorTheme | null> {
    const sel = (await this.colorSwatches()).find((s) => s.selected);
    const entry = Object.entries(COLOR_THEMES).find(([, rgb]) => rgb === sel?.color);
    return (entry?.[0] as ColorTheme | undefined) ?? null;
  }

  /** Pulsa la muestra del tema (con reintentos) hasta que quede seleccionada. */
  async selectColorTheme(theme: ColorTheme): Promise<void> {
    const rgb = COLOR_THEMES[theme];
    const swatch = `[...document.querySelectorAll('${SECTION_DIALOG_SEL.colorSwatch}')].find(b => (b.getAttribute('style') ?? '').includes('linear-gradient(${rgb}'))`;
    const selected = `/border:\\s*3px solid/.test((${swatch})?.getAttribute('style') ?? '')`;
    if (await this.page.evaluate<boolean>(selected)) return;
    await clickUntil(this.page, swatch, selected, `la muestra de color ${theme}`);
  }

  /** Cierra el panel con la X (los cambios quedan en el formulario hasta Save). */
  async close(): Promise<void> {
    await waitUntilClickable(this.page, SECTION_DIALOG_SEL.close);
    await this.page.find(SECTION_DIALOG_SEL.close).click();
    await waitUntil(this.page, `!document.querySelector('${D}')`, 10_000);
    await this.page.wait(400);
  }
}
