/**
 * Page Object de Studio (`/studio`): lienzo React Flow con las entidades, panel lateral "Entities" y asistente
 * "Add Internal Entity". El detalle de cada entidad (pestañas Attributes / Configuration / Permissions /
 * Translations) vive en StudioEntityPanel; la relación nueva, en StudioRelationshipDialog; la rejilla de permisos,
 * en StudioPermissionsTab.
 *
 * Verificado en QA Regression con Vibium (2026-12-16), con `pages/studio/StudioPage.ts` de `automation-datascend`
 * (Playwright) como referencia. QA Regression difiere de aquella versión:
 *  - No hay buscador "Search entity... (Ctrl + K)": el panel lateral lista las entidades como botones
 *    `[data-testid="entity-<id>"]` (pulsarlo abre el panel de detalle) y el lienzo, como nodos
 *    `.react-flow__node[data-id="<id>"]`. Con viewport de escritorio (1366×900, el de `newIsolatedPage`) el panel
 *    lateral es `.studio-entity-list-column`; por debajo de `xl` se usa otra copia (`.entities-mobile-panel`). Los
 *    selectores se limitan a la de escritorio y se pulsan por selector CSS, sin marcar el elemento: la lista se vuelve
 *    a renderizar y un atributo temporal se pierde ("element not found").
 *  - "+" (`[data-testid="create-entity-button"]`, también duplicado) abre un menú con "Add entity" y
 *    "Add external data source". "Add entity" abre el modal "Add Internal Entity": Name (`objectName`) y Label
 *    (`objectLabel`) → Continue → paso "Attributes" con la fila `id` por defecto y "+ Add Attribute" (filas
 *    `fields[i].name|label|type` y casillas `[id="fields[i].required|indexable|editable"]`) → Continue envía
 *    `POST /api/v1/entities/?version=active` `{ object_name, object_label, fields, listAs }`.
 *  - ⚠ Ese POST guarda los metadatos de la entidad en ~2 s (ya aparece en `GET /api/v1/entities/`), pero la
 *    respuesta tarda: Cloudflare corta a los ~125 s con 524 y la app muestra "Error creating entity." aunque la
 *    entidad queda bien creada (verificado con la UI y por API, 2026-12-16). Si el cliente corta la conexión antes
 *    (p. ej. navegando o recargando la página), el servidor revierte la creación de la TABLA pero no los metadatos:
 *    la entidad queda rota (listar registros → 500 "relation … does not exist") y `DELETE /api/v1/entities/` ya no la
 *    puede borrar (404 `entity_does_not_exists`). Por eso, tras `createEntity`, hay que esperar a que el POST termine
 *    (`entityCreationOutcome`) antes de salir de la página.
 */
import { clickUnobscured, evalJson, waitUntil, type Page } from '../datascend';
import { navigate } from '../session';
import { clickElement, clickUntil, selectByValue, setCheckbox } from './reportDom';
import { StudioEntityPanel } from './StudioEntityPanel';

const MODAL = '.studio-modal.modal.show';
/** Panel lateral "Entities" de escritorio. */
const SIDE = '.studio-entity-list-column';

export const STUDIO_SEL = {
  side: SIDE,
  /** Nodo de una entidad en el lienzo. */
  node: (entityId: string) => `.react-flow__node[data-id="${entityId}"]`,
  /** Botón de una entidad en el panel lateral. */
  sideEntity: (entityId: string) => `${SIDE} [data-testid="entity-${entityId}"]`,
  createButton: `${SIDE} button[data-testid="create-entity-button"]`,
  createMenuItem: '.dropdown-menu.show .dropdown-item',
  modal: MODAL,
  modalTitle: `${MODAL} .modal-title`,
  objectName: `${MODAL} input[name="objectName"]`,
  objectLabel: `${MODAL} input[name="objectLabel"]`,
  fieldName: (i: number) => `${MODAL} input[name="fields[${i}].name"]`,
  fieldLabel: (i: number) => `${MODAL} input[name="fields[${i}].label"]`,
  fieldType: (i: number) => `${MODAL} select[name="fields[${i}].type"]`,
  fieldFlag: (i: number, flag: AttributeFlag) => `${MODAL} [id="fields[${i}].${flag}"]`,
} as const;

export const STUDIO_TEXT = {
  addEntity: 'Add entity',
  addEntityTitle: 'Add Internal Entity',
  addAttribute: '+ Add Attribute',
  createError: 'Error creating entity.',
} as const;

/** Valores del `<select>` de tipo de atributo (texto visible entre paréntesis). */
export type AttributeType =
  | 'datetime' // Date and time
  | 'date'
  | 'time'
  | 'file'
  | 'text'
  | 'string'
  | 'number'
  | 'float' // Decimal
  | 'integer'
  | 'boolean'
  | 'image'
  | 'array';

export type AttributeFlag = 'required' | 'indexable' | 'editable';

export interface AttributeInput {
  name: string;
  label: string;
  type: AttributeType;
  required?: boolean;
  indexable?: boolean;
  editable?: boolean;
}

export interface NewEntityInput {
  name: string;
  label: string;
  /** Atributos del paso "Attributes" (además del `id` por defecto). */
  attributes: AttributeInput[];
}

/** Entidad según `GET /api/v1/entities/?version=active` (solo los campos que usan las suites). */
export interface ApiEntity {
  id: string;
  objectName: string;
  objectLabel: string;
  listAs: string[];
  showOnMenu: boolean;
  revisionTracking: boolean;
  revisionFullState: boolean;
  fields: { name: string; label: string; type: string; required: boolean }[];
  relationships: { localName: string; relationshipType: string; lKey: string; rEntity: string; rKey: string; foreignName: string }[];
}

export class StudioPage {
  static readonly PATH = '/studio';
  static readonly SEL = STUDIO_SEL;

  constructor(private readonly page: Page) {}

  async goto(): Promise<void> {
    await navigate(this.page, StudioPage.PATH);
    await this.waitForLoaded();
  }

  /** Lienzo con nodos y panel lateral de escritorio con el botón "+" visibles. */
  async waitForLoaded(): Promise<void> {
    await waitUntil(this.page, `document.querySelector('.react-flow__node') && document.querySelector('${STUDIO_SEL.createButton}')?.getClientRects().length > 0`, 30_000).catch(() => {
      throw new Error(`Studio no cargó el lienzo y el panel lateral ${SIDE} (¿viewport por debajo de xl?)`);
    });
    await this.page.wait(500);
  }

  /** ¿La entidad aparece en el panel lateral y en el lienzo? */
  async isListed(entityId: string): Promise<{ side: boolean; node: boolean }> {
    return evalJson(this.page, `({ side: !!document.querySelector('${STUDIO_SEL.sideEntity(entityId)}'), node: !!document.querySelector('${STUDIO_SEL.node(entityId)}') })`);
  }

  /** Título del nodo de la entidad en el lienzo ('' si no está). */
  /**
   * ¿El lienzo dibuja una arista de `from` a `to`? React Flow pone `aria-label="Edge from <from> to <to>"`; en una
   * relación many-to-one va de la entidad local (la que guarda la clave) a la relacionada (2026-12-18).
   */
  async hasEdge(from: string, to: string): Promise<boolean> {
    return this.page.evaluate<boolean>(`!!document.querySelector('.react-flow__edge[aria-label="Edge from ${from} to ${to}"]')`);
  }

  async nodeTitle(entityId: string): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${STUDIO_SEL.node(entityId)} .card-header span')?.innerText.trim() ?? ''`);
  }

  /** Abre el panel de detalle de la entidad desde el panel lateral. */
  async openEntity(entityId: string): Promise<StudioEntityPanel> {
    const sel = STUDIO_SEL.sideEntity(entityId);
    await waitUntil(this.page, `document.querySelector('${sel}')`, 20_000).catch(() => {
      throw new Error(`La entidad ${entityId} no aparece en el panel lateral de Studio`);
    });
    await this.clickUntil(sel, `document.querySelector('${StudioEntityPanel.SEL.root}')`, `la entidad ${entityId} del panel lateral`);
    const panel = new StudioEntityPanel(this.page);
    await panel.waitForOpen();
    return panel;
  }

  /** Clic real por selector CSS estable (sin marcar) y reintento hasta que se cumpla `done`. */
  private async clickUntil(selector: string, done: string, description: string, attempts = 3): Promise<void> {
    for (let i = 1; ; i++) {
      await clickUnobscured(this.page, selector);
      if (await waitUntil(this.page, done, 5_000).then(() => true, () => false)) return;
      if (i >= attempts) throw new Error(`${description}: el clic no surtió efecto tras ${attempts} intentos`);
    }
  }

  // ── Asistente "Add Internal Entity" ────────────────────────────────────────────

  /** "+" › "Add entity": abre el modal en el paso Name / Label. */
  async openAddEntity(): Promise<void> {
    await this.clickUntil(STUDIO_SEL.createButton, `document.querySelector('${STUDIO_SEL.createMenuItem}')`, 'el botón "+" de Studio');
    const item = `[...document.querySelectorAll('${STUDIO_SEL.createMenuItem}')].find(e => e.innerText.trim() === ${JSON.stringify(STUDIO_TEXT.addEntity)})`;
    await clickUntil(this.page, item, `document.querySelector('${STUDIO_SEL.objectName}')`, `"${STUDIO_TEXT.addEntity}"`);
    await this.page.wait(400); // animación `fade` del modal
  }

  async modalTitle(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${STUDIO_SEL.modalTitle}')?.innerText.trim() ?? ''`);
  }

  /**
   * Paso 1 (Name / Label) → Continue → paso 2 (Attributes). Continue se habilita cuando ambos campos tienen valor;
   * si un clic se pierde (re-render), se reintenta hasta ver "+ Add Attribute".
   */
  async fillNameStep(name: string, label: string): Promise<void> {
    await this.page.find(STUDIO_SEL.objectName).fill(name);
    await this.page.find(STUDIO_SEL.objectLabel).fill(label);
    await waitUntil(this.page, `document.querySelector('${STUDIO_SEL.objectName}')?.value === ${JSON.stringify(name)} && document.querySelector('${STUDIO_SEL.objectLabel}')?.value === ${JSON.stringify(label)}`, 5_000);
    const enabled = `(${modalButton('Continue')})?.disabled === false`;
    await waitUntil(this.page, enabled, 10_000).catch(() => {
      throw new Error('"Continue" sigue deshabilitado con Name y Label rellenos');
    });
    await clickUntil(this.page, modalButton('Continue'), `!!(${modalButton(STUDIO_TEXT.addAttribute)})`, '"Continue" del paso Name / Label');
  }

  /** Nombres de los atributos del paso 2 (incluye el `id` por defecto). */
  async wizardAttributeNames(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${MODAL} input[name$=".name"]')].map(e => e.value)`);
  }

  /** "+ Add Attribute" y rellena la fila nueva (nombre, etiqueta, tipo y casillas). */
  async addWizardAttribute(a: AttributeInput): Promise<void> {
    const before = (await this.wizardAttributeNames()).length;
    await clickUntil(this.page, modalButton(STUDIO_TEXT.addAttribute), `document.querySelector('${STUDIO_SEL.fieldName(before)}')`, `"${STUDIO_TEXT.addAttribute}"`);
    await this.page.find(STUDIO_SEL.fieldName(before)).fill(a.name);
    await this.page.find(STUDIO_SEL.fieldLabel(before)).fill(a.label);
    await selectByValue(this.page, STUDIO_SEL.fieldType(before), a.type);
    const flags: Record<AttributeFlag, boolean> = { required: a.required ?? false, indexable: a.indexable ?? false, editable: a.editable ?? true };
    for (const [flag, on] of Object.entries(flags) as [AttributeFlag, boolean][]) await setCheckbox(this.page, STUDIO_SEL.fieldFlag(before, flag), on);
  }

  /** Estado de la fila `i` del paso 2 (para verificar antes de enviar). */
  async wizardAttribute(i: number): Promise<AttributeInput> {
    return evalJson<AttributeInput>(
      this.page,
      `(() => { const q = (s) => document.querySelector(s);
        return { name: q('${STUDIO_SEL.fieldName(i)}')?.value, label: q('${STUDIO_SEL.fieldLabel(i)}')?.value, type: q('${STUDIO_SEL.fieldType(i)}')?.value,
          required: !!q('${STUDIO_SEL.fieldFlag(i, 'required')}')?.checked, indexable: !!q('${STUDIO_SEL.fieldFlag(i, 'indexable')}')?.checked,
          editable: !!q('${STUDIO_SEL.fieldFlag(i, 'editable')}')?.checked }; })()`,
    );
  }

  /** Continue del paso 2: envía el `POST /api/v1/entities/?version=active` (no espera su respuesta, ver cabecera). */
  async submitWizard(): Promise<void> {
    await clickElement(this.page, modalButton('Continue'), '"Continue" del paso Attributes');
  }

  /**
   * Crea la entidad con el asistente y devuelve su id en cuanto aparece en la API (o lanza si no aparece en
   * `timeout`). El POST sigue en curso: el llamador DEBE esperar a `entityCreationOutcome` antes de navegar.
   */
  async createEntity(entity: NewEntityInput, timeout = 60_000): Promise<string> {
    await this.openAddEntity();
    await this.fillNameStep(entity.name, entity.label);
    for (const a of entity.attributes) await this.addWizardAttribute(a);
    await this.submitWizard();
    const id = await waitForApiEntity(this.page, entity.name, timeout);
    if (!id) throw new Error(`La entidad ${entity.name} no apareció en GET /api/v1/entities/ en ${timeout} ms`);
    return id;
  }
}

/** Expresión JS: botón visible del modal de Studio con ese texto. */
function modalButton(text: string): string {
  return `[...document.querySelectorAll('${MODAL} button')].find(b => b.innerText.trim() === ${JSON.stringify(text)} && b.getClientRects().length > 0)`;
}

/** Entidades de la versión activa (lectura desde el navegador, con el token de la sesión). */
export async function apiEntities(page: Page): Promise<ApiEntity[]> {
  const raw = await page.evaluate<string>(`(async () => {
    const r = await fetch('/api/v1/entities/?version=active', { headers: { Authorization: 'Bearer ' + localStorage.getItem('token') } });
    return JSON.stringify({ status: r.status, data: r.ok ? (await r.json()).data : null });
  })()`);
  const { status, data } = JSON.parse(raw) as { status: number; data: ApiEntity[] | null };
  if (!data) throw new Error(`GET /api/v1/entities/?version=active → ${status}`);
  return data;
}

/** Espera a que exista una entidad con ese `objectName` y devuelve su id ('' si vence). */
export async function waitForApiEntity(page: Page, objectName: string, timeout = 60_000): Promise<string> {
  const end = Date.now() + timeout;
  for (;;) {
    const found = (await apiEntities(page).catch(() => [])).find((e) => e.objectName === objectName);
    if (found) return found.id;
    if (Date.now() > end) return '';
    await page.wait(1_000);
  }
}

/**
 * Espera a que termine el `POST /api/v1/entities/` de la creación (hasta `timeout`) y devuelve su status (0 = seguía
 * pendiente al vencer; -2 = no se registró) y los toasts. Con el defecto descrito en la cabecera, en QA Regression lo
 * normal es 524 a los ~125 s con el toast "Error creating entity.".
 */
export async function entityCreationOutcome(page: Page, timeout = 200_000): Promise<{ status: number; ms: number; toasts: string[] }> {
  const post = `(window.__reqs ?? []).filter(r => r.method === 'POST' && /\\/api\\/v1\\/entities\\/?\\?version=active$/.test(r.url)).at(-1)`;
  const t0 = Date.now();
  await waitUntil(page, `(${post})?.status !== 0`, timeout).catch(() => undefined);
  // El toast llega justo después de la respuesta.
  await page.wait(1_500);
  return { ...(await evalJson<{ status: number; toasts: string[] }>(page, `({ status: (${post})?.status ?? -2, toasts: window.__toasts ?? [] })`)), ms: Date.now() - t0 };
}
