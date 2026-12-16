/**
 * Page Object del listado Settings › Reports (`/settings/reports`).
 *
 * Verificado en QA Regression (2026-12-15), con `pages/reports/ReportsPage.ts` (automation-datascend) como referencia:
 *  - Título "Reports", botón "Add report", columnas Name y Description, paginado ("1-10 of 12").
 *  - Listado: `GET /api/v1/queries?page=..&limit=..` (los reportes son "custom queries").
 *  - Filas `row-<uuid>`; celdas `cell-name-<id>` (enlace a la vista `/settings/reports/<id>`) y
 *    `cell-description-<id>`.
 *  - Menú ⋮: View (enlace a la vista), Edit (enlace a `/edit`), Duplicate y Delete (botón). Delete abre el modal
 *    "Delete Report" ("Are you sure you want to delete the report (<name>)? This operation is not reversible."),
 *    que borra con `DELETE /api/v1/queries/<id>` y muestra el toast "The report was deleted".
 */
import { waitUntil, waitUntilClickable, type Page } from '../datascend';
import { ConfirmModal } from './ConfirmModal';
import { FilterDrawer } from './FilterDrawer';
import { LIST_SEL, SettingsListPage } from './SettingsListPage';

export const REPORTS_TEXT = {
  title: 'Reports',
  addButton: 'Add report',
  deleteTitle: 'Delete Report',
  deleteBody: (name: string) => `Are you sure you want to delete the report (${name})? This operation is not reversible.`,
  deleted: 'The report was deleted',
} as const;

export type ReportMenuAction = 'View' | 'Edit' | 'Duplicate' | 'Delete';

export class ReportsListPage extends SettingsListPage {
  constructor(page: Page) {
    super(page, { path: '/settings/reports', listApi: '/api/v1/queries?' });
  }

  async nameOf(id: string): Promise<string> {
    return this.cellText(id, 'name');
  }

  async descriptionOf(id: string): Promise<string> {
    return this.cellText(id, 'description');
  }

  /** Lleva el listado a su tamaño de página máximo y espera a que aparezca la fila. */
  async findRow(id: string): Promise<void> {
    if (!(await this.hasRow(id))) {
      await this.showMaxRows();
    }
    await this.waitForRow(id, 20_000);
  }

  /** Filtra el listado por nombre con el drawer de filtros. */
  async searchByName(name: string): Promise<void> {
    const drawer = new FilterDrawer(this.page);
    await drawer.addCondition({ field: 'Name', value: name, input: { name: 'name' } });
    await drawer.apply();
    await waitUntil(this.page, `${this.noPendingList} && document.querySelector('[id="filter.activeFilters"]')`, 20_000);
    await this.page.wait(500);
  }

  /** Abre el reporte (vista) pulsando su nombre. */
  async openView(id: string): Promise<void> {
    await this.clickRowLink(id, 'name');
  }

  /** Pulsa una opción del menú ⋮ (ya abierto) de la fila. */
  async chooseMenu(action: ReportMenuAction): Promise<void> {
    const item = `${LIST_SEL.menuItem}[aria-label="${action}"]`;
    const target = `${item} a, ${item} button`;
    await waitUntilClickable(this.page, target);
    await this.page.find(target).click();
  }

  /** ⋮ → Delete y espera al modal de confirmación (sin confirmar). */
  async deleteFromMenu(id: string): Promise<ConfirmModal> {
    await this.openRowMenu(id);
    await this.chooseMenu('Delete');
    const modal = new ConfirmModal(this.page);
    await modal.waitForVisible({ ready: ConfirmModal.SEL.danger, bodyIncludes: 'delete the report' });
    return modal;
  }
}
