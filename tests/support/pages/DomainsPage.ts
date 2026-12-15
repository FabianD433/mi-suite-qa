/**
 * Page Objects de Settings › Domains:
 *  - DomainsPage: listado `/settings/domains` (columnas Name / Description / Parent Domain, menú ⋮ por fila).
 *  - DomainFormPage: creación (`/settings/domains/create`: Domain Name y Domain Description) y edición
 *    (`/settings/domains/{id}`: además Parent Domain (TreeSelect), Active y la tabla de usuarios del dominio).
 *
 * Selectores y flujos verificados en QA Regression con Vibium (2026-12-15), tomando como referencia los
 * flujos de `DomainsPage`/`utils/domains.ts` de la suite Playwright `automation-datascend`:
 *  - "Save" (creación) hace `POST /api/v1/domains/` → 201, muestra "The domain has been successfully created."
 *    y vuelve al listado. El dominio se crea en la raíz (`parentId: null`).
 *  - "Update" (edición) hace `PATCH /api/v1/domains/{id}` con name, description, parentId y active, muestra
 *    "The domain has been successfully updated." y se queda en la edición. "Update" está deshabilitado
 *    hasta que hay un cambio.
 *  - No hay borrado: el menú ⋮ solo ofrece "Edit" y la API no expone `DELETE /api/v1/domains/{id}` (404 sin
 *    ruta). Solo se puede desactivar (checkbox "Active" o `PUT /api/v1/domains/{id}/activation`); un dominio
 *    inactivo deja de aparecer en el listado.
 */
import { evalJson, waitUntil, waitUntilClickable, type Page } from '../datascend';
import { LIST_SEL, SettingsListPage } from './SettingsListPage';
import { TreeSelect } from './TreeSelect';

const CONTENT = LIST_SEL.content;
const FORM = `${CONTENT} form`;

export const DOMAINS_SEL = {
  /** Enlace del nombre del dominio en el listado (abre la edición). */
  nameLink: (id: string) => `${LIST_SEL.cellOf(id, '1')} a`,
  /** "Edit" en el menú ⋮ abierto. */
  menuEdit: `${LIST_SEL.menu} [role=menuitem] a[href^="/settings/domains/"]`,
} as const;

export const DOMAIN_FORM_SEL = {
  form: FORM,
  name: `${FORM} #name`,
  description: `${FORM} #description`,
  /** TreeSelect "Parent Domain" (solo en la edición). */
  parent: `${FORM} .p-treeselect`,
  active: `${FORM} #active`,
  submit: `${FORM} button[type="submit"]`,
  cancel: `${FORM} button.btn-light`,
  labels: `${FORM} label`,
  invalidFeedback: `${FORM} .invalid-feedback`,
} as const;

/** Textos de la UI (en). */
export const DOMAIN_TEXT = {
  title: 'Domains',
  addDomain: 'Add Domain',
  columns: ['Name', 'Description', 'Parent Domain'],
  created: 'The domain has been successfully created.',
  updated: 'The domain has been successfully updated.',
} as const;

export interface DomainRow {
  id: string;
  name: string;
  description: string;
  parent: string;
}

export interface DomainFormValues {
  name: string;
  description: string;
}

// ── Listado ──────────────────────────────────────────────────────────────────────

export class DomainsPage extends SettingsListPage {
  static readonly SEL = DOMAINS_SEL;
  static readonly PATH = '/settings/domains';

  constructor(page: Page) {
    super(page, { path: DomainsPage.PATH, listApi: '/api/v1/domains/?' });
  }

  /** Filas visibles con nombre, descripción y dominio padre. */
  async rows(): Promise<DomainRow[]> {
    return evalJson<DomainRow[]>(
      this.page,
      `[...document.querySelectorAll('${LIST_SEL.row}')].map(r => ({
        id: r.id.replace(/^row-/, ''),
        name: r.querySelector('[id^="cell-1-"]')?.innerText.trim() ?? '',
        description: r.querySelector('[id^="cell-2-"]')?.innerText.trim() ?? '',
        parent: r.querySelector('[id^="cell-3-"]')?.innerText.trim() ?? '',
      }))`,
    );
  }

  /** Pulsa "Add Domain" y espera al formulario de creación. */
  async clickAddDomain(): Promise<DomainFormPage> {
    await this.clickAdd();
    const form = new DomainFormPage(this.page);
    await form.waitForCreate();
    return form;
  }

  /** Abre la edición haciendo clic en el nombre del dominio (navegación SPA, como el usuario). */
  async openEdit(domainId: string): Promise<DomainFormPage> {
    await this.clickRowLink(domainId);
    const form = new DomainFormPage(this.page);
    await form.waitForEdit(domainId);
    return form;
  }

  /**
   * Pulsa "Edit" en el menú ⋮ de la fila (lo abre si no está abierto: pulsar ⋮ con el menú abierto lo cierra) y
   * espera a la edición.
   */
  async editFromMenu(domainId: string): Promise<DomainFormPage> {
    const open = await this.page.evaluate<boolean>(`!!document.querySelector('${DOMAINS_SEL.menuEdit}[href="${DomainsPage.PATH}/${domainId}"]')`);
    if (!open) await this.openRowMenu(domainId);
    await waitUntilClickable(this.page, DOMAINS_SEL.menuEdit);
    await this.page.find(DOMAINS_SEL.menuEdit).click();
    const form = new DomainFormPage(this.page);
    await form.waitForEdit(domainId);
    return form;
  }
}

// ── Formulario (creación y edición) ──────────────────────────────────────────────

export class DomainFormPage {
  static readonly SEL = DOMAIN_FORM_SEL;

  constructor(private readonly page: Page) {}

  /** Espera a la vista de creación (`/settings/domains/create`). */
  async waitForCreate(): Promise<void> {
    await waitUntil(this.page, `location.pathname === '${DomainsPage.PATH}/create' && document.querySelector('${DOMAIN_FORM_SEL.name}')`, 20_000);
  }

  /** Espera a la edición del dominio con el nombre ya precargado. */
  async waitForEdit(domainId: string): Promise<void> {
    await waitUntil(
      this.page,
      `location.pathname === '${DomainsPage.PATH}/${domainId}' && document.querySelector('${DOMAIN_FORM_SEL.name}')?.value`,
      20_000,
    );
    await this.page.wait(500);
  }

  /** Etiquetas de los campos (sin el asterisco de obligatorio). */
  async labels(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${DOMAIN_FORM_SEL.labels}')].map(l => l.innerText.replace('*', '').trim())`);
  }

  async values(): Promise<DomainFormValues & { active: boolean | null }> {
    return evalJson(
      this.page,
      `{ name: document.querySelector('${DOMAIN_FORM_SEL.name}')?.value ?? '',
         description: document.querySelector('${DOMAIN_FORM_SEL.description}')?.value ?? '',
         active: document.querySelector('${DOMAIN_FORM_SEL.active}')?.checked ?? null }`,
    );
  }

  /** Rellena los campos indicados. */
  async fill(data: Partial<DomainFormValues>): Promise<void> {
    if (data.name !== undefined) await this.page.find(DOMAIN_FORM_SEL.name).fill(data.name);
    if (data.description !== undefined) await this.page.find(DOMAIN_FORM_SEL.description).fill(data.description);
  }

  /** ¿El botón Save/Update está habilitado? */
  async isSubmitEnabled(): Promise<boolean> {
    return this.page.evaluate<boolean>(`document.querySelector('${DOMAIN_FORM_SEL.submit}')?.disabled === false`);
  }

  /** Texto del botón de envío ("Save" en la creación, "Update" en la edición). */
  async submitText(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${DOMAIN_FORM_SEL.submit}')?.innerText.trim() ?? ''`);
  }

  /**
   * Pulsa Save/Update cuando se habilita (la validación del formulario lo activa tras el cambio). No espera
   * al resultado: según el caso se espera la petición, el toast o la vuelta al listado.
   */
  async submit(): Promise<void> {
    await waitUntil(this.page, `document.querySelector('${DOMAIN_FORM_SEL.submit}')?.disabled === false`).catch(() => {
      throw new Error('El botón Save/Update del dominio no se habilitó');
    });
    await waitUntilClickable(this.page, DOMAIN_FORM_SEL.submit);
    await this.page.find(DOMAIN_FORM_SEL.submit).click();
  }

  /** TreeSelect "Parent Domain" (solo existe en la edición). */
  parentPicker(): TreeSelect {
    // Al cerrar el panel con Escape no se pierde el formulario: no hace falta un dismissTarget.
    return new TreeSelect(this.page, DOMAIN_FORM_SEL.parent);
  }
}
