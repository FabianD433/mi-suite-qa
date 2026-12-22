/**
 * Page Object del componente TreeSelect de PrimeReact (`.p-treeselect`).
 *
 * Unifica la lógica que antes estaba duplicada en `selectTreeOption` (tests/support/datascend.ts) y
 * `pickTreeOption` (tests/users/users.spec.ts). Garantiza que, tras elegir una opción, el panel
 * desplegable quede cerrado: si el panel sigue abierto se superpone a otros controles (p. ej. el
 * botón "Apply Filters" del drawer de filtros) y Vibium falla con
 * `receivesEvents check failed — element is obscured`.
 *
 * Comportamientos de PrimeReact que cubre (documentados también en la suite Playwright original,
 * `automation-datascend`, para el mismo componente):
 *  - Pulsar la opción que ya está seleccionada la DESELECCIONA. Antes de cada clic se comprueba tanto el
 *    texto del control como el `aria-selected="true"` del nodo en el panel.
 *  - El filtro del panel (`.p-treeselect-filter`) compara con la etiqueta propia de cada nodo y reconstruye
 *    la lista de forma asíncrona: si la opción no está entre las renderizadas, se escribe en el filtro y se
 *    espera a que aparezca (`select`) o a que la lista se estabilice (`search`).
 */
import { evalJson, waitEnabled, waitUntil, type Page } from '../datascend';

export interface TreeSelectOptions {
  /**
   * Elemento "neutro" (sin acción propia) sobre el que hacer clic para cerrar el panel cuando no se
   * cierra solo, p. ej. el título de un drawer. Un clic fuera cierra el overlay de PrimeReact sin
   * cerrar el drawer/modal contenedor. Si no se indica, se usa la tecla Escape.
   */
  dismissTarget?: string;
}

export interface TreeSelectSelectOptions {
  /**
   * Si la opción no está entre las renderizadas, escribirla en el filtro del panel (si el panel tiene
   * filtro). Por defecto `true`.
   */
  filter?: boolean;
  /**
   * Texto a escribir en el filtro (por defecto, la propia etiqueta). Útil cuando la etiqueta es una ruta que el
   * filtro no encuentra entera, p. ej. "Sprint M.Title" en los campos del Report Builder, que se busca por "Title".
   */
  filterText?: string;
  /**
   * Nodo padre (p. ej. "Reports" en el Resource de los menús de Categories) que el panel deja colapsado tras filtrar:
   * si la opción no aparece, se despliega con su flecha antes de buscarla.
   */
  group?: string;
}

export class TreeSelect {
  /** Panel desplegable (se monta en `body`, fuera del componente). */
  static readonly PANEL = '.p-treeselect-panel';
  /** Opciones del panel. */
  static readonly ITEM = `${TreeSelect.PANEL} li[role=treeitem]`;
  /** Campo de búsqueda del panel (solo existe si el TreeSelect tiene `filter`). */
  static readonly FILTER = `${TreeSelect.PANEL} input.p-treeselect-filter`;

  /** Selector de la opción con ese `aria-label` (PrimeReact lo rellena con el texto de la opción). */
  static option(label: string): string {
    return `${TreeSelect.PANEL} li[aria-label="${label}"]`;
  }

  /**
   * @param root Selector del contenedor `.p-treeselect` (o de un elemento que lo contenga).
   */
  constructor(
    private readonly page: Page,
    readonly root: string,
    private readonly options: TreeSelectOptions = {},
  ) {}

  get trigger(): string {
    return `${this.root} .p-treeselect-trigger`;
  }

  get labelSelector(): string {
    return `${this.root} .p-treeselect-label`;
  }

  /** ¿Hay algún panel de TreeSelect abierto? (solo puede haber uno a la vez). */
  async isOpen(): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('${TreeSelect.PANEL}')`);
  }

  /** Texto mostrado en el control (opción seleccionada o placeholder). */
  async label(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${this.labelSelector}')?.innerText.trim() ?? ''`);
  }

  /** Espera a que el control esté habilitado y abre su panel (no hace nada si ya está abierto). */
  async open(): Promise<void> {
    await waitEnabled(this.page, this.root);
    if (!(await this.isOpen())) await this.page.find(this.trigger).click();
    await waitUntil(this.page, `document.querySelector('${TreeSelect.ITEM}')`);
  }

  /** Abre el panel y devuelve las opciones visibles (sus `aria-label`). */
  async getOptions(): Promise<string[]> {
    await this.open();
    return this.visibleOptions();
  }

  /** `aria-label` de las opciones renderizadas en el panel abierto. */
  private visibleOptions(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${TreeSelect.ITEM}')].map(li => li.getAttribute('aria-label'))`);
  }

  /** ¿El panel abierto tiene campo de búsqueda? */
  async hasFilter(): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('${TreeSelect.FILTER}')`);
  }

  /**
   * Abre el panel, escribe `text` en su filtro (vacío = borrarlo) y devuelve las opciones visibles cuando la
   * lista deja de cambiar (tres lecturas iguales seguidas). El panel queda abierto. Falla si el TreeSelect no
   * tiene filtro. Si el panel se cierra al filtrar (re-render), se reabre y se reintenta hasta 3 veces.
   */
  async search(text: string): Promise<string[]> {
    for (let attempt = 1; ; attempt++) {
      await this.open();
      if (!(await this.hasFilter())) throw new Error(`El TreeSelect ${this.root} no tiene campo de búsqueda`);
      if (text) await this.page.find(TreeSelect.FILTER).fill(text);
      else await this.page.find(TreeSelect.FILTER).clear();
      const options = await this.settledOptions();
      if (options) return options;
      if (attempt >= 3) throw new Error(`El panel del TreeSelect ${this.root} se cerró al filtrar por "${text}"`);
    }
  }

  /** Opciones visibles una vez estables, o null si el panel se cerró mientras tanto. */
  private async settledOptions(timeout = 5_000): Promise<string[] | null> {
    const end = Date.now() + timeout;
    let last = '';
    let stable = 0;
    for (;;) {
      if (!(await this.isOpen())) return null;
      const now = JSON.stringify(await this.visibleOptions());
      stable = now === last ? stable + 1 : 0;
      last = now;
      if (stable >= 2 || Date.now() > end) return JSON.parse(now) as string[];
      await this.page.wait(200);
    }
  }

  /**
   * ¿La opción `label` está marcada como seleccionada en el panel abierto (`aria-selected="true"`)?
   * Devuelve false si el panel está cerrado o la opción no está renderizada.
   */
  async isOptionSelected(label: string): Promise<boolean> {
    return this.page.evaluate<boolean>(`document.querySelector('${TreeSelect.option(label)}')?.getAttribute('aria-selected') === 'true'`);
  }

  /**
   * Elige la opción `label` (por `aria-label` o, en su defecto, por texto exacto), espera a que el
   * control la muestre y cierra el panel. Si la opción no está renderizada y el panel tiene filtro, la
   * busca escribiéndola en él (salvo `{ filter: false }`). Si ya está seleccionada (texto del control o
   * `aria-selected="true"` en el panel) no hace clic: PrimeReact deselecciona al pulsar la opción activa.
   */
  async select(label: string, opts: TreeSelectSelectOptions = {}): Promise<void> {
    if ((await this.label()) === label) {
      await this.close();
      return;
    }
    const useFilter = opts.filter ?? true;
    const byAria = `${TreeSelect.option(label)} .p-treenode-content`;
    const byText = {
      xpath: `//div[contains(@class,'p-treeselect-panel')]//*[contains(@class,'p-treenode-content')][normalize-space(.)='${label}']`,
    };
    const textMatch = `[...document.querySelectorAll('${TreeSelect.PANEL} .p-treenode-content')].some(e => e.innerText.trim() === ${JSON.stringify(label)})`;
    const optionPresent = `(!!document.querySelector('${byAria}') || ${textMatch})`;
    // Panel visible (montado y con caja no vacía) y con opciones renderizadas.
    const panelOpen = `(() => {
      const p = document.querySelector('${TreeSelect.PANEL}');
      if (!p) return false;
      const r = p.getBoundingClientRect();
      const s = getComputedStyle(p);
      if (r.width === 0 || r.height === 0 || s.visibility === 'hidden' || s.opacity === '0') return false;
      return !!document.querySelector('${TreeSelect.ITEM}');
    })()`;
    const selected = `document.querySelector('${this.labelSelector}')?.innerText.includes(${JSON.stringify(label)})`;

    // A veces el primer clic sobre el nodo no se registra (el panel se cierra o el control no cambia):
    // se reabre el panel y se reintenta hasta 2 veces más antes de dar timeout.
    const MAX_RETRIES = 2;
    for (let attempt = 0; ; attempt++) {
      await this.open();
      await waitUntil(this.page, panelOpen);
      // La opción no está entre las renderizadas: buscarla con el filtro del panel (si lo tiene).
      if (useFilter && !(await this.page.evaluate<boolean>(optionPresent)) && (await this.hasFilter())) {
        await this.page.find(TreeSelect.FILTER).fill(opts.filterText ?? label);
      }
      if (opts.group) {
        const group = `${TreeSelect.option(opts.group)}`;
        await waitUntil(this.page, `${optionPresent} || !!document.querySelector('${group}')`);
        if (await this.page.evaluate<boolean>(`!${optionPresent} && document.querySelector('${group}')?.getAttribute('aria-expanded') === 'false'`)) {
          await this.page.find(`${group} > .p-treenode-content .p-tree-toggler`).click();
        }
      }
      await waitUntil(this.page, `${panelOpen} && ${optionPresent}`);
      // Ya seleccionada en el panel aunque el control muestre otro texto: un clic la deseleccionaría.
      if (await this.isOptionSelected(label)) {
        await this.close();
        await waitUntil(this.page, selected);
        return;
      }
      if (await this.page.evaluate<boolean>(`!!document.querySelector('${byAria}')`)) {
        await this.page.find(byAria).click();
      } else {
        await this.page.find(byText).click();
      }
      try {
        await waitUntil(this.page, selected, 1_500);
        break;
      } catch {
        if (attempt >= MAX_RETRIES) {
          // Último intento: margen completo y error de timeout estándar si sigue sin aplicarse.
          await waitUntil(this.page, selected);
          break;
        }
      }
      // El clic pudo registrarse con retraso: no volver a pulsar (PrimeReact deselecciona la opción activa).
      if (await this.page.evaluate<boolean>(`!!(${selected})`)) break;
      // Si el panel sigue abierto, cerrarlo para que `open()` vuelva a pulsar el trigger.
      if (await this.isOpen()) await this.dismiss();
    }
    await this.close();
  }

  /** Cierra el panel de inmediato (sin esperar a que se cierre solo). */
  private async dismiss(): Promise<void> {
    if (this.options.dismissTarget) {
      await this.page.find(this.options.dismissTarget).click();
    } else {
      await this.page.keyboard.press('Escape');
    }
    await waitUntil(this.page, `!document.querySelector('${TreeSelect.PANEL}')`, 5_000);
    await this.page.wait(300); // animación de salida del overlay
  }

  /**
   * Cierra el panel si sigue abierto. Primero da margen a que se cierre solo (lo normal tras
   * seleccionar); si no, hace clic en `dismissTarget` o pulsa Escape, y espera a que se desmonte.
   */
  async close(): Promise<void> {
    if (!(await this.isOpen())) return;
    const closed = `!document.querySelector('${TreeSelect.PANEL}')`;
    try {
      await waitUntil(this.page, closed, 1_500);
      return;
    } catch {
      /* sigue abierto: cerrarlo explícitamente */
    }
    await this.dismiss();
  }
}
