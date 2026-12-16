/**
 * Page Object de la pestaña "Permissions" del panel de entidad de Studio (StudioEntityPanel.openPermissions).
 *
 * Verificado en QA Regression con Vibium (2026-12-16), con `addPermissions` de `pages/studio/StudioPage.ts`
 * (automation-datascend) como referencia:
 *  - Rejilla (react-data-table) con la columna "Roles" y una columna por acción: Get, Update, Create, Delete,
 *    Get Own, Update Own, Delete Own (las acciones de `GET /api/v1/roles/actions`). Cada fila es un rol con una
 *    casilla por acción (`name="[<fila>].permissions[<acción>].active"`).
 *  - Las filas salen de `GET /api/v1/roles/` SIN `limit`: el backend pagina a 10, así que la rejilla solo muestra los
 *    10 primeros roles. Con más de 10 roles en el ambiente, un rol nuevo puede no aparecer (`setPermissions` falla
 *    entonces con la lista de roles visibles).
 *  - Save → `POST /api/v1/entities/{id}/permissions?version=active` con la matriz COMPLETA (cada rol × acción con su
 *    `active`), toast "Permissions saved successfully.". Ojo: eso escribe filas `active: false` para todos los roles
 *    visibles, también Administrator, aunque solo se cambie uno.
 *  - Una entidad recién creada no tiene filas de permisos (`GET …/permissions` → `data: []`).
 */
import { evalJson, waitUntil, type Page } from '../datascend';
import { setCheckbox } from './reportDom';

const P = '.entity-details-offcanvas.show';

export type EntityAction = 'Get' | 'Update' | 'Create' | 'Delete' | 'Get Own' | 'Update Own' | 'Delete Own';
export const ENTITY_ACTIONS: EntityAction[] = ['Get', 'Update', 'Create', 'Delete', 'Get Own', 'Update Own', 'Delete Own'];

export const PERMISSIONS_SEL = {
  header: `${P} [role="columnheader"]`,
  row: `${P} [role="row"]`,
} as const;

export const PERMISSIONS_TEXT = {
  saved: 'Permissions saved successfully.',
} as const;

export class StudioPermissionsTab {
  static readonly SEL = PERMISSIONS_SEL;

  constructor(private readonly page: Page) {}

  async waitForLoaded(): Promise<void> {
    await waitUntil(this.page, `document.querySelectorAll('${PERMISSIONS_SEL.row} input[type=checkbox]').length > 0`, 15_000);
    await this.page.wait(300);
  }

  /** Cabeceras de las acciones (sin la columna "Roles"). */
  async actions(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${PERMISSIONS_SEL.header}')].map(h => h.innerText.trim()).slice(1)`);
  }

  /** Roles visibles en la rejilla, en orden. */
  async roles(): Promise<string[]> {
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${PERMISSIONS_SEL.row}')].map(r => r.querySelector('[role=cell]')?.innerText.trim()).filter(Boolean)`);
  }

  /** Índice de la fila del rol (0 = primera fila de datos), o -1. */
  private async rowIndex(role: string): Promise<number> {
    return this.page.evaluate<number>(
      `[...document.querySelectorAll('${PERMISSIONS_SEL.row}')].filter(r => r.querySelector('[role=cell]')).findIndex(r => r.querySelector('[role=cell]').innerText.trim() === ${JSON.stringify(role)})`,
    );
  }

  /** Selector de la casilla de un rol y una acción. */
  private async checkbox(role: string, action: EntityAction): Promise<string> {
    const row = await this.rowIndex(role);
    if (row < 0) {
      throw new Error(`El rol "${role}" no aparece en la rejilla de permisos (solo muestra los 10 primeros roles). Visibles: ${(await this.roles()).join(', ')}`);
    }
    const col = (await this.actions()).indexOf(action);
    if (col < 0) throw new Error(`La rejilla no tiene la acción "${action}". Columnas: ${(await this.actions()).join(', ')}`);
    return `${P} [id="[${row}].permissions[${col}].active"]`;
  }

  /** Acciones marcadas para el rol. */
  async granted(role: string): Promise<EntityAction[]> {
    const out: EntityAction[] = [];
    for (const action of ENTITY_ACTIONS) {
      if (await this.page.evaluate<boolean>(`!!document.querySelector('${await this.checkbox(role, action)}')?.checked`)) out.push(action);
    }
    return out;
  }

  /** Deja marcadas exactamente `actions` para el rol (desmarca el resto). Los cambios se envían con Save del panel. */
  async setPermissions(role: string, actions: EntityAction[]): Promise<void> {
    for (const action of ENTITY_ACTIONS) await setCheckbox(this.page, await this.checkbox(role, action), actions.includes(action));
  }
}
