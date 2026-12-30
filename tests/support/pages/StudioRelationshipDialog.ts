/**
 * Page Object del modal "Add new relation: <Label>" de Studio (`.studio-modal.modal.show`), que se abre con
 * "+ Add new relation" en la pestaña Attributes de StudioEntityPanel.
 *
 * Verificado en QA Regression con Vibium (2026-12-16), con `addRelation*` de `pages/studio/StudioPage.ts`
 * (automation-datascend) como referencia:
 *  - Relation type (`select[name=relationshipType]`): one-to-one, many-to-one, one-to-many, many-to-many.
 *  - Lado local: Reference attribute (`lKey`: con many-to-one es un input con el nombre del atributo nuevo que
 *    guardará la clave), Name in the entity (`localName`), Label (`label`).
 *  - Lado remoto: Related entity (TreeSelect con filtro; las entidades cuelgan de los nodos "Internal" / "External" /
 *    "System"), Relation attribute (`select[name=rKey]`, se rellena al elegir la entidad: p. ej. `id`), Name from the
 *    related entity (`foreignName`) y Label from the related entity (`foreignLabel`).
 *  - Campos del modal (2026-12-18), en orden: Relation type, Reference attribute, Name in the entity, Label, Inline edit
 *    (checkbox), Depends on the relation (`select[name=dependency]`), Related entity, Relation attribute, Name from the
 *    related entity, Label from the related entity y Based on the relation (`select[name=dependencyRelation]`).
 *  - Las claves cambian según el tipo (2026-12-30): con one-to-many, `lKey` es un select y `rKey` un input; con many-to-many,
 *    las dos son selects.
 *  - Continue cierra el modal SIN petición: la relación queda pendiente en el formulario de la entidad hasta Save
 *    (`PUT /api/v1/entities/{id}?version=active` `{ relationships: [{ operation: "add", data }] }`).
 */
import { evalJson, waitUntil, type Page } from '../datascend';
import { clickElement, selectByValue } from './reportDom';
import { TreeSelect } from './TreeSelect';

const M = '.studio-modal.modal.show';

export type RelationshipType = 'one-to-one' | 'many-to-one' | 'one-to-many' | 'many-to-many';

export interface RelationshipInput {
  type: RelationshipType;
  /** Reference attribute: atributo nuevo que guarda la clave; con one-to-many y many-to-many, uno existente ("id"). */
  localKey: string;
  /** Name in the entity. */
  localName: string;
  label: string;
  /** Etiqueta de la entidad relacionada, tal como aparece en el TreeSelect. */
  relatedEntity: string;
  /** Relation attribute: atributo existente de la entidad relacionada ("id"); con one-to-many, el nuevo que guarda la clave. */
  relatedKey: string;
  foreignName: string;
  foreignLabel: string;
}

export const RELATIONSHIP_SEL = {
  root: M,
  title: `${M} .modal-title`,
  type: `${M} select[name="relationshipType"]`,
  localKey: `${M} [name="lKey"]`,
  localName: `${M} input[name="localName"]`,
  label: `${M} input[name="label"]`,
  relatedEntity: `${M} .p-treeselect`,
  relatedKey: `${M} [name="rKey"]`,
  foreignName: `${M} input[name="foreignName"]`,
  foreignLabel: `${M} input[name="foreignLabel"]`,
} as const;

export class StudioRelationshipDialog {
  static readonly SEL = RELATIONSHIP_SEL;

  constructor(private readonly page: Page) {}

  /** Etiquetas del modal y el control de cada una (`select:<name>`, `input:<name|type>` o `treeselect`). */
  async fieldControls(): Promise<{ label: string; control: string }[]> {
    return evalJson(
      this.page,
      `[...document.querySelectorAll('${M} label')].map(l => {
        const c = (l.htmlFor && document.getElementById(l.htmlFor)) || l.parentElement.querySelector('select, input, .p-treeselect');
        const control = !c ? '' : c.classList?.contains('p-treeselect') ? 'treeselect'
          : c.tagName.toLowerCase() + ':' + (c.getAttribute('name') || c.getAttribute('type') || '');
        return { label: l.innerText.trim(), control };
      })`,
    );
  }

  async waitForOpen(): Promise<void> {
    await waitUntil(this.page, `document.querySelector('${RELATIONSHIP_SEL.type}')`, 10_000);
    await this.page.wait(400); // animación `fade`
  }

  async title(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${RELATIONSHIP_SEL.title}')?.innerText.trim() ?? ''`);
  }

  /** Rellena el modal en el orden de la UI (el tipo cambia los campos del lado local). */
  async fill(r: RelationshipInput): Promise<void> {
    await selectByValue(this.page, RELATIONSHIP_SEL.type, r.type);
    await this.page.wait(300);
    await this.setKey(RELATIONSHIP_SEL.localKey, r.localKey);
    await this.page.find(RELATIONSHIP_SEL.localName).fill(r.localName);
    await this.page.find(RELATIONSHIP_SEL.label).fill(r.label);
    await new TreeSelect(this.page, RELATIONSHIP_SEL.relatedEntity, { dismissTarget: RELATIONSHIP_SEL.title }).select(r.relatedEntity);
    await this.setKey(RELATIONSHIP_SEL.relatedKey, r.relatedKey);
    await this.page.find(RELATIONSHIP_SEL.foreignName).fill(r.foreignName);
    await this.page.find(RELATIONSHIP_SEL.foreignLabel).fill(r.foreignLabel);
  }

  /** Rellena una clave: según el tipo de relación es un input o un select (el remoto se rellena al elegir la entidad). */
  private async setKey(selector: string, value: string): Promise<void> {
    if (await this.page.evaluate<boolean>(`document.querySelector('${selector}')?.tagName === 'INPUT'`)) {
      await this.page.find(selector).fill(value);
      return;
    }
    await waitUntil(this.page, `[...(document.querySelector('${selector}')?.options ?? [])].some(o => o.value === ${JSON.stringify(value)})`, 10_000);
    await selectByValue(this.page, selector, value);
  }

  /** Valores actuales del formulario (para verificar antes de continuar). */
  async values(): Promise<Omit<RelationshipInput, 'relatedEntity'> & { relatedEntity: string }> {
    const v = (s: string) => `document.querySelector('${s}')?.value ?? ''`;
    return JSON.parse(
      await this.page.evaluate<string>(`JSON.stringify({
        type: ${v(RELATIONSHIP_SEL.type)}, localKey: ${v(RELATIONSHIP_SEL.localKey)}, localName: ${v(RELATIONSHIP_SEL.localName)},
        label: ${v(RELATIONSHIP_SEL.label)}, relatedEntity: document.querySelector('${RELATIONSHIP_SEL.relatedEntity} .p-treeselect-label')?.innerText.trim() ?? '',
        relatedKey: ${v(RELATIONSHIP_SEL.relatedKey)}, foreignName: ${v(RELATIONSHIP_SEL.foreignName)}, foreignLabel: ${v(RELATIONSHIP_SEL.foreignLabel)} })`),
    );
  }

  /** Continue: cierra el modal y deja la relación pendiente de Save en el panel. */
  async continue(): Promise<void> {
    const btn = `[...document.querySelectorAll('${M} button')].find(b => b.innerText.trim() === 'Continue')`;
    await waitUntil(this.page, `(${btn})?.disabled === false`, 10_000);
    await clickElement(this.page, btn, '"Continue" del modal de relación');
    await waitUntil(this.page, `!document.querySelector('${RELATIONSHIP_SEL.type}')`, 10_000).catch(async () => {
      const feedback = await this.page.evaluate<string>(`[...document.querySelectorAll('${M} .invalid-feedback')].map(e => e.innerText.trim()).filter(Boolean).join(' | ')`);
      throw new Error(`El modal de relación no se cerró tras Continue. Validación: ${feedback || '(sin mensajes)'}`);
    });
    await this.page.wait(400);
  }
}
