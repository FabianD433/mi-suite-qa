/**
 * Page Object de la vista de ejecución de un reporte (`/settings/reports/<id>`).
 *
 * Verificado en QA Regression (2026-12-15):
 *  - Rejilla `[data-testid="report"]`. Si el reporte tiene variables, su primer hijo es la tarjeta "Filters" (h4) con
 *    un control por variable (`label[for=<nombre>]` + `input|select[name=<nombre>]`, con el valor por defecto).
 *  - Después, una columna `.report-widget-col` por sección, en orden. Lo que hay dentro depende del tipo:
 *      Table: `.da-report-table-card.da-report-widget` con `.card-header h4` (nombre), "Download as CSV" y la tabla
 *        react-data-table-component (filas `.rdt_TableRow`, celdas `[role=cell]`).
 *      Counter: `.da-report-widget` SIN cabecera: `h2.counter` (valor) y el texto "Total of <nombre>".
 *      Bar / Pie Chart: `.da-report-widget` con `h4` y un gráfico ApexCharts (`.apexcharts-canvas`).
 *      Editable Card: `.da-editable-card-widget.da-report-widget` con `h4`.
 *      Embedded Page: solo un `iframe[src][title=<nombre>]`, sin tarjeta.
 *  - Color Theme e Icon (2026-12-18): la tarjeta `.da-report-widget` lleva el tema en su `style` (`background` claro y
 *    `color` = el color del tema; p. ej. purple → `rgb(78, 46, 135)` sobre `rgb(220, 210, 240)`); el contador muestra el
 *    icono (`i.icon svg`) a la izquierda.
 *  - Filters: al cambiar un valor no se ejecuta nada hasta "Apply Filters"
 *    (`[data-testid="report.filters.actions.apply"]`), que relanza `GET /api/v1/queries/<id>/execute?…&variables[<n>]=<v>`
 *    por sección.
 */
import { evalJson, waitUntil, type Page } from '../datascend';
import { navigate } from '../session';
import { SVG_SIGNATURE } from './ReportSectionDialog';

const GRID = '[data-testid="report"]';
const COL = `${GRID} .report-widget-col`;

export const VIEW_SEL = {
  grid: GRID,
  column: COL,
  widget: `${GRID} .da-report-widget`,
  tableRow: '.rdt_TableRow',
  chart: '.apexcharts-canvas',
  content: '[data-testid="layout.main.content"]',
} as const;

export type ViewSectionKind = 'table' | 'counter' | 'chart' | 'editableCard' | 'iframe' | 'unknown';

export interface ViewSection {
  /** Nombre de la sección (h4, título del iframe o "Total of <nombre>" del contador). */
  title: string;
  kind: ViewSectionKind;
}

/** JS: nombre y tipo de la sección de una columna `c`. */
const SECTION_INFO = `(c) => {
  const iframe = c.querySelector('iframe');
  const h4 = c.querySelector('.card-header h4')?.innerText.trim();
  const counter = c.querySelector('h2.counter');
  const title = h4 ?? iframe?.getAttribute('title') ?? (counter?.nextElementSibling?.innerText.trim().replace(/^Total of /, '') ?? '');
  const kind = c.querySelector('.da-report-table-card') ? 'table'
    : counter ? 'counter'
    : c.querySelector('.da-editable-card-widget') ? 'editableCard'
    : c.querySelector('${VIEW_SEL.chart}') ? 'chart'
    : iframe ? 'iframe' : 'unknown';
  return { title, kind };
}`;

export class ReportViewPage {
  static readonly SEL = VIEW_SEL;

  constructor(private readonly page: Page) {}

  async goto(id: string): Promise<void> {
    await navigate(this.page, `/settings/reports/${id}`);
    await this.waitForLoaded();
  }

  /** Espera a que haya `minSections` columnas con contenido reconocible y ninguna petición pendiente. */
  async waitForLoaded(minSections = 1): Promise<void> {
    const ready = `[...document.querySelectorAll('${COL}')].map(${SECTION_INFO}).filter(s => s.kind !== 'unknown').length >= ${minSections}`;
    await waitUntil(this.page, ready, 30_000).catch(async () => {
      throw new Error(`La vista no llegó a ${minSections} secciones: ${JSON.stringify(await this.sections())}`);
    });
    await waitUntil(this.page, `!(window.__reqs ?? []).some(r => r.url.includes('/api/') && r.status === 0)`, 30_000).catch(() => undefined);
    await this.page.wait(1_000);
  }

  /** Secciones en orden (nombre y tipo detectado). */
  async sections(): Promise<ViewSection[]> {
    return evalJson<ViewSection[]>(this.page, `[...document.querySelectorAll('${COL}')].map(${SECTION_INFO})`);
  }

  private columnExpr(title: string): string {
    return `[...document.querySelectorAll('${COL}')].find(c => (${SECTION_INFO})(c).title === ${JSON.stringify(title)})`;
  }

  /** Espera a que la tabla de la sección `title` tenga exactamente `count` filas. */
  async waitForTableRows(title: string, count: number, timeout = 20_000): Promise<void> {
    await waitUntil(this.page, `(${this.columnExpr(title)})?.querySelectorAll('${VIEW_SEL.tableRow}').length === ${count}`, timeout).catch(async () => {
      throw new Error(`La tabla "${title}" no llegó a ${count} filas; tiene: ${JSON.stringify(await this.tableRows(title))}`);
    });
  }

  /** Celdas (texto) de cada fila de la tabla de la sección `title`. */
  async tableRows(title: string): Promise<string[][]> {
    return evalJson<string[][]>(
      this.page,
      `[...((${this.columnExpr(title)})?.querySelectorAll('${VIEW_SEL.tableRow}') ?? [])].map(r => [...r.querySelectorAll('[role=cell]')].map(c => c.innerText.trim()))`,
    );
  }

  /** Cabeceras de la tabla de la sección `title`. */
  async tableHeaders(title: string): Promise<string[]> {
    return evalJson<string[]>(
      this.page,
      `[...((${this.columnExpr(title)})?.querySelectorAll('[role=columnheader]') ?? [])].map(c => c.innerText.replace(/[▲▼]/g, '').trim())`,
    );
  }

  /** Valor del contador de la sección `title` ('' si no es un contador). */
  async counterValue(title: string): Promise<string> {
    return this.page.evaluate<string>(`(${this.columnExpr(title)})?.querySelector('h2.counter')?.innerText.trim() ?? ''`);
  }

  /** ¿La sección `title` pintó su gráfico? */
  async hasChart(title: string): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!(${this.columnExpr(title)})?.querySelector('${VIEW_SEL.chart} svg')`);
  }

  /** `src` del iframe de la sección `title` (null si no hay). */
  async iframeSrc(title: string): Promise<string | null> {
    return this.page.evaluate<string | null>(`(${this.columnExpr(title)})?.querySelector('iframe')?.getAttribute('src') ?? null`);
  }

  /** Colores de la tarjeta de la sección y firma de su icono (SVG_SIGNATURE; '' si no tiene). */
  async widgetStyle(title: string): Promise<{ color: string; background: string; icon: string }> {
    return evalJson(
      this.page,
      `(() => { const w = (${this.columnExpr(title)})?.querySelector('.da-report-widget');
        return { color: w?.style.color ?? '', background: w?.style.background ?? '', icon: (${SVG_SIGNATURE})(w?.querySelector('i.icon svg')) }; })()`,
    );
  }

  /** Escribe el valor de una variable en la tarjeta "Filters" (no aplica). */
  async setFilter(name: string, value: string): Promise<void> {
    const sel = `${GRID} [name="${name}"]`;
    await this.page.find(sel).fill(value);
    await waitUntil(this.page, `document.querySelector('${sel}')?.value === ${JSON.stringify(value)}`, 3_000);
  }

  /** "Apply Filters": relanza las consultas con los valores de la tarjeta. */
  async applyFilters(): Promise<void> {
    await this.page.find('[data-testid="report.filters.actions.apply"]').click();
  }

  /** Tarjeta "Filters": etiqueta, nombre de la variable y valor de cada control. */
  async filters(): Promise<{ label: string; name: string; value: string }[]> {
    return evalJson(
      this.page,
      `(() => {
        const card = [...document.querySelectorAll('${GRID} .card')].find(c => c.querySelector('.card-header h4')?.innerText.trim() === 'Filters');
        return [...(card?.querySelectorAll('label[for]') ?? [])].map(l => {
          const ctl = card.querySelector('[name="' + l.getAttribute('for') + '"]');
          const value = ctl?.tagName === 'SELECT' ? (ctl.selectedOptions?.[0]?.text.trim() ?? '') : (ctl?.value ?? '');
          return { label: l.innerText.trim(), name: l.getAttribute('for'), value };
        });
      })()`,
    );
  }
}
