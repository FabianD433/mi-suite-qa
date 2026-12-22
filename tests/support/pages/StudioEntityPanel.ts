/**
 * Page Object del panel de detalle de una entidad en Studio (offcanvas `.entity-details-offcanvas`), que se abre
 * desde el panel lateral (StudioPage.openEntity).
 *
 * Verificado en QA Regression con Vibium (2026-12-16):
 *  - Cabecera: título "<Label>(<name>)", "Copy entity ID" y "Delete entity" (`[data-testid="delete-button"]`).
 *  - Pestañas (`a.nav-link[role=button]`): Attributes, Configuration, Permissions y un menú "⋯"
 *    (`#nav-dropdown-more`) con Translations, Revisions History y Workflows.
 *  - Todas las pestañas comparten el botón Save (`button[type=submit]`).
 *  - Attributes: filas `fields[i].name|label|type`; "+ Add new field" añade una fila vacía al final. Save envía
 *    `PUT /api/v1/entities/{id}?version=active` `{ fields: [{ operation: "add", data }] }` → 200, toast
 *    "Entity updated successfully.". La sección "Relations" lista las relaciones y "+ Add new relation" abre
 *    StudioRelationshipDialog; la relación nueva queda pendiente en el formulario hasta Save
 *    (`PUT … { relationships: [{ operation: "add", data }] }`).
 *  - Configuration: `#revisionTracking` ("Records changes tracking") y `#revisionFullState` ("Revisions with full
 *    state records"); con el primero desmarcado, el segundo queda deshabilitado. Save → `PUT …
 *    { properties: { revisionFullState } }`.
 *  - Translations: `select[name=selectedLanguage]` (en / es; cambiarlo carga
 *    `GET /api/v1/configurations/resources/<lang>/entities?bundle=<id>`), `input[name=label]` y
 *    `input[name="fields.<atributo>"]`. Save → `PATCH /api/v1/configurations/resources/<lang>/entities?bundle=<id>`,
 *    toast "Translation updated successfully.".
 *  - Permissions: ver StudioPermissionsTab.
 *  - Delete entity: modal "Delete entity (<Label>)" que lista dónde se usa (relaciones, menús y sus categorías, y los
 *    roles con filas de permisos) y avisa de que solo borra los menús. Delete → `DELETE
 *    /api/v1/entities/?version=active&entities=<id>` → 200, toast `Entity "<Label>" deleted.`. Borra también la
 *    relación en la otra entidad, los menús que apuntaban a ella y su bundle de traducciones; NO borra las categorías
 *    de esos menús.
 */
import { evalJson, waitUntil, waitUntilClickable, type Page } from '../datascend';
import { clickElement, clickUntil, selectByValue, setCheckbox } from './reportDom';
import type { AttributeInput } from './StudioPage';
import { StudioPermissionsTab } from './StudioPermissionsTab';
import { StudioRelationshipDialog } from './StudioRelationshipDialog';

const P = '.entity-details-offcanvas.show';

export type EntityTab = 'Attributes' | 'Configuration' | 'Permissions' | 'Translations';

export const ENTITY_PANEL_SEL = {
  root: P,
  title: `${P} .offcanvas-title`,
  close: `${P} .btn-close`,
  delete: `${P} [data-testid="delete-button"]`,
  tab: `${P} a.nav-link[role="button"]`,
  more: `${P} #nav-dropdown-more`,
  moreItem: '.dropdown-menu.show .dropdown-item',
  save: `${P} button[type="submit"]`,
  fieldName: (i: number) => `${P} input[name="fields[${i}].name"]`,
  fieldLabel: (i: number) => `${P} input[name="fields[${i}].label"]`,
  fieldType: (i: number) => `${P} select[name="fields[${i}].type"]`,
  revisionTracking: `${P} #revisionTracking`,
  revisionFullState: `${P} #revisionFullState`,
  language: `${P} select[name="selectedLanguage"]`,
  translationLabel: `${P} input[name="label"]`,
  translationField: (attr: string) => `${P} input[name="fields.${attr}"]`,
  deleteModal: '.modal.show',
} as const;

export const ENTITY_PANEL_TEXT = {
  updated: 'Entity updated successfully.',
  translationUpdated: 'Translation updated successfully.',
  addField: '+ Add new field',
  addRelation: '+ Add new relation',
  deleted: (label: string) => `Entity "${label}" deleted.`,
} as const;

export interface RelationRow {
  attribute: string;
  label: string;
  type: string;
  entity: string;
}

export class StudioEntityPanel {
  static readonly SEL = ENTITY_PANEL_SEL;

  constructor(private readonly page: Page) {}

  /**
   * Espera al panel con la pestaña Attributes cargada. (En QA Regression la clase `offcanvas-toggling` se queda puesta
   * con el panel ya abierto, así que no sirve para saber si terminó la animación: se da un margen fijo.)
   */
  async waitForOpen(): Promise<void> {
    await waitUntil(this.page, `document.querySelector('${ENTITY_PANEL_SEL.fieldName(0)}')`, 20_000);
    await this.page.wait(600);
  }

  async title(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${ENTITY_PANEL_SEL.title}')?.innerText.trim() ?? ''`);
  }

  async tabs(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${ENTITY_PANEL_SEL.tab}')].map(t => t.innerText.trim()).filter(Boolean)`);
  }

  /** Cambia de pestaña; Translations está dentro del menú "⋯". */
  async openTab(tab: EntityTab): Promise<void> {
    if (tab === 'Translations') {
      await clickUntil(this.page, `document.querySelector('${ENTITY_PANEL_SEL.more}')`, `document.querySelector('${ENTITY_PANEL_SEL.moreItem}')`, 'el menú "⋯" del panel');
      const item = `[...document.querySelectorAll('${ENTITY_PANEL_SEL.moreItem}')].find(e => e.innerText.trim() === 'Translations')`;
      await clickUntil(this.page, item, `document.querySelector('${ENTITY_PANEL_SEL.language}')`, '"Translations"');
    } else {
      const link = `[...document.querySelectorAll('${ENTITY_PANEL_SEL.tab}')].find(t => t.innerText.trim() === ${JSON.stringify(tab)})`;
      const ready = {
        Attributes: `document.querySelector('${ENTITY_PANEL_SEL.fieldName(0)}')`,
        Configuration: `document.querySelector('${ENTITY_PANEL_SEL.revisionTracking}')`,
        Permissions: `document.querySelector('${StudioPermissionsTab.SEL.header}')`,
      }[tab];
      await clickUntil(this.page, link, ready, `la pestaña ${tab}`);
    }
    await this.page.wait(500);
  }

  /** Save del panel (común a todas las pestañas). */
  async save(): Promise<void> {
    await waitUntilClickable(this.page, ENTITY_PANEL_SEL.save);
    await this.page.find(ENTITY_PANEL_SEL.save).click();
  }

  async close(): Promise<void> {
    await clickElement(this.page, `document.querySelector('${ENTITY_PANEL_SEL.close}')`, 'la X del panel de entidad');
    await waitUntil(this.page, `!document.querySelector('${P}')`, 10_000);
    await this.page.wait(400);
  }

  // ── Attributes ─────────────────────────────────────────────────────────────────

  /** Atributos del formulario: nombre, etiqueta y tipo. */
  async attributes(): Promise<{ name: string; label: string; type: string }[]> {
    return evalJson(
      this.page,
      `[...document.querySelectorAll('${P} input[name^="fields["][name$="].name"]')].map(n => {
        const i = n.name.match(/\\[(\\d+)\\]/)[1];
        return { name: n.value, label: document.querySelector('${P} input[name="fields[' + i + '].label"]')?.value ?? '',
          type: document.querySelector('${P} select[name="fields[' + i + '].type"]')?.value ?? '' };
      })`,
    );
  }

  /** "+ Add new field" y rellena la fila nueva (los cambios se envían con `save`). */
  async addField(a: Pick<AttributeInput, 'name' | 'label' | 'type'>): Promise<void> {
    const count = (await this.attributes()).length;
    await clickUntil(this.page, panelButton(ENTITY_PANEL_TEXT.addField), `document.querySelector('${ENTITY_PANEL_SEL.fieldName(count)}')`, `"${ENTITY_PANEL_TEXT.addField}"`);
    await this.page.find(ENTITY_PANEL_SEL.fieldName(count)).fill(a.name);
    await this.page.find(ENTITY_PANEL_SEL.fieldLabel(count)).fill(a.label);
    await selectByValue(this.page, ENTITY_PANEL_SEL.fieldType(count), a.type);
  }

  /** Filas de la sección "Relations" (relaciones definidas en esta entidad). */
  async relations(): Promise<RelationRow[]> {
    return evalJson(
      this.page,
      `(() => {
        const h = [...document.querySelectorAll('${P} h5')].find(e => e.innerText.trim() === 'Relations');
        const section = h?.parentElement?.parentElement;
        return [...(section?.querySelectorAll('[role=row]:not(.rdt_TableHeadRow)') ?? [])].map(r => {
          const c = [...r.querySelectorAll('[role=cell]')].map(x => x.innerText.trim());
          return { attribute: c[0] ?? '', label: c[1] ?? '', type: c[2] ?? '', entity: c[3] ?? '' };
        });
      })()`,
    );
  }

  /** "+ Add new relation": abre el modal de relación. */
  async openAddRelation(): Promise<StudioRelationshipDialog> {
    const dialog = new StudioRelationshipDialog(this.page);
    await clickUntil(this.page, panelButton(ENTITY_PANEL_TEXT.addRelation), `document.querySelector('${StudioRelationshipDialog.SEL.type}')`, `"${ENTITY_PANEL_TEXT.addRelation}"`);
    await dialog.waitForOpen();
    return dialog;
  }

  // ── Configuration ──────────────────────────────────────────────────────────────

  async revisionState(): Promise<{ tracking: boolean; fullState: boolean; fullStateDisabled: boolean }> {
    return evalJson(
      this.page,
      `({ tracking: !!document.querySelector('${ENTITY_PANEL_SEL.revisionTracking}')?.checked,
          fullState: !!document.querySelector('${ENTITY_PANEL_SEL.revisionFullState}')?.checked,
          fullStateDisabled: !!document.querySelector('${ENTITY_PANEL_SEL.revisionFullState}')?.disabled })`,
    );
  }

  async setRevisionTracking(on: boolean): Promise<void> {
    await setCheckbox(this.page, ENTITY_PANEL_SEL.revisionTracking, on);
  }

  async setRevisionFullState(on: boolean): Promise<void> {
    await setCheckbox(this.page, ENTITY_PANEL_SEL.revisionFullState, on);
  }

  // ── Translations ───────────────────────────────────────────────────────────────

  /** Elige el idioma y espera a que el formulario cargue su bundle (cambia el valor del label o pasa 1,5 s). */
  async selectLanguage(lang: 'en' | 'es'): Promise<void> {
    await selectByValue(this.page, ENTITY_PANEL_SEL.language, lang);
    await waitUntil(
      this.page,
      `(window.__reqs ?? []).some(r => r.method === 'GET' && r.url.includes('/configurations/resources/${lang}/entities') && r.status !== 0)`,
      10_000,
    ).catch(() => undefined);
    await this.page.wait(800);
  }

  async translationLabel(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${ENTITY_PANEL_SEL.translationLabel}')?.value ?? ''`);
  }

  async setTranslationLabel(text: string): Promise<void> {
    await this.page.find(ENTITY_PANEL_SEL.translationLabel).fill(text);
  }

  /** Valores de `input[name="fields.<atributo>"]`. */
  async translationFields(): Promise<Record<string, string>> {
    return evalJson(this.page, `Object.fromEntries([...document.querySelectorAll('${P} input[name^="fields."]')].map(e => [e.name.slice(7), e.value]))`);
  }

  async setTranslationField(attr: string, text: string): Promise<void> {
    await this.page.find(ENTITY_PANEL_SEL.translationField(attr)).fill(text);
    await waitUntil(this.page, `document.querySelector('${ENTITY_PANEL_SEL.translationField(attr)}')?.value === ${JSON.stringify(text)}`, 3_000);
  }

  // ── Permissions ────────────────────────────────────────────────────────────────

  async openPermissions(): Promise<StudioPermissionsTab> {
    await this.openTab('Permissions');
    const tab = new StudioPermissionsTab(this.page);
    await tab.waitForLoaded();
    return tab;
  }

  // ── Delete entity ──────────────────────────────────────────────────────────────

  /** "Delete entity": abre el modal de confirmación y devuelve su título y su texto. */
  async openDelete(): Promise<{ title: string; text: string }> {
    await clickUntil(this.page, `document.querySelector('${ENTITY_PANEL_SEL.delete}')`, `document.querySelector('${ENTITY_PANEL_SEL.deleteModal} .modal-title')`, '"Delete entity"');
    await this.page.wait(400);
    // Si la entidad está en uso, la lista de usos ("used in the following places") llega después del texto: esperar a que
    // el cuerpo deje de cambiar (3 lecturas iguales) antes de leerlo.
    const body = `document.querySelector('${ENTITY_PANEL_SEL.deleteModal} .modal-body')?.innerText.trim() ?? ''`;
    let last = '';
    for (let stable = 0, end = Date.now() + 10_000; stable < 3 && Date.now() < end; ) {
      await this.page.wait(500);
      const now = await this.page.evaluate<string>(body);
      stable = now === last && !/following places\.?$/.test(now) ? stable + 1 : 0;
      last = now;
    }
    return evalJson(
      this.page,
      `({ title: document.querySelector('${ENTITY_PANEL_SEL.deleteModal} .modal-title')?.innerText.trim() ?? '',
          text: document.querySelector('${ENTITY_PANEL_SEL.deleteModal} .modal-body')?.innerText.trim() ?? '' })`,
    );
  }

  async confirmDelete(): Promise<void> {
    const btn = `[...document.querySelectorAll('${ENTITY_PANEL_SEL.deleteModal} button')].find(b => b.innerText.trim() === 'Delete')`;
    await clickElement(this.page, btn, 'el botón Delete del modal');
  }
}

/** Expresión JS: botón visible del panel con ese texto. */
function panelButton(text: string): string {
  return `[...document.querySelectorAll('${P} button')].find(b => b.innerText.trim() === ${JSON.stringify(text)} && b.getClientRects().length > 0)`;
}
