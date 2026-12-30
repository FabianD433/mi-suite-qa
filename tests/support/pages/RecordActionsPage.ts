/**
 * Page Object de las acciones de un registro que no dependen de sus relaciones: cambio de owner, menciones con "@" en
 * texto enriquecido y archivos (subida en la edición; visor, reproductor y descarga en la vista).
 *
 * Verificado en QA Regression con Vibium (2026-12-30):
 *  - Edición: el menú ⋮ de la cabecera (`#editor-options-dropdown`) ofrece Change Domain, Change Owner, Revisions History
 *    y Delete. "Change Owner" abre un modal con un `select` nativo que trae el owner actual. Save envía
 *    `PUT /api/v1/entities/<entityId>/<recordId>/owner?version=active` `{ newOwner }` y recarga la edición.
 *  - Menciones: solo si el atributo de texto tiene `canReferenceUsers: true` y el usuario tiene "Get" sobre `user`. Sin eso,
 *    "@" es texto normal. El menú es `.slate-mention-dropdown` y la mención insertada, `.slate-mention`.
 *  - Archivos: `input[type=file]#<atributo>`. Al elegir uno se sube (`POST /files/multipart/sign` y
 *    `POST /files/multipart/<id>/confirm`) y el registro guarda su id con "Update".
 *  - Vista: la imagen abre el modal "Preview" (`.image-zoom-viewer`), un vídeo muestra "Play Video" (modal con `video`) y el
 *    resto de archivos, "Download <Etiqueta>" (`a[download]`).
 */
import { evalJson, waitUntil, type Page } from '../datascend';
import { clickButton, clickElement, clickUntil } from './reportDom';

const MAIN = '.main-content';
const MODAL = '.modal.show';
const MENU_ITEM = '.dropdown-menu.show .dropdown-item';
const OWNER_SELECT = `${MODAL} select`;

const field = (attr: string) => `${MAIN} [data-testid="form-field-${attr}"]`;

export class RecordActionsPage {
  constructor(private readonly page: Page) {}

  // ── Owner ──────────────────────────────────────────────────────────────────────

  /** Owner que muestra la cabecera de la edición. */
  async owner(): Promise<string> {
    return this.page.evaluate<string>(`(document.querySelector('${MAIN}')?.innerText.match(/Owner: (.*)/)?.[1] ?? '').trim()`);
  }

  async waitForOwner(name: string): Promise<void> {
    await waitUntil(this.page, `(document.querySelector('${MAIN}')?.innerText ?? '').includes(${JSON.stringify(`Owner: ${name}`)})`, 20_000);
  }

  /** Abre el menú ⋮ de la cabecera y devuelve sus opciones. */
  async openMenu(): Promise<string[]> {
    await clickUntil(this.page, `document.querySelector('#editor-options-dropdown')`, `document.querySelector('${MENU_ITEM}')`, 'el menú ⋮ de la edición');
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('${MENU_ITEM}')].map(e => e.innerText.trim())`);
  }

  /** "Change Owner" (con el menú abierto): espera a que el modal cargue los usuarios y devuelve su contenido. */
  async openChangeOwner(): Promise<{ title: string; current: string; options: string[]; buttons: string[] }> {
    await clickElement(this.page, `[...document.querySelectorAll('${MENU_ITEM}')].find(e => e.innerText.trim() === 'Change Owner')`, '"Change Owner"');
    await waitUntil(this.page, `document.querySelector('${OWNER_SELECT}')?.options.length > 1 && document.querySelector('${OWNER_SELECT}').value`, 15_000);
    return evalJson(
      this.page,
      `(() => { const m = document.querySelector('${MODAL}'), s = m.querySelector('select');
        return { title: m.querySelector('.modal-title').innerText.trim(), current: s.selectedOptions[0].text.trim(), options: [...s.options].map(o => o.text.trim()),
          buttons: [...m.querySelectorAll('.modal-footer button')].map(b => b.innerText.trim()) }; })()`,
    );
  }

  /** Elige el owner en el modal, pulsa Save y espera a que la app recargue la página. */
  async saveOwner(userId: string): Promise<void> {
    await this.page.find(OWNER_SELECT).selectOption(userId);
    await this.page.evaluate(`window.__qaBeforeReload = true`);
    await clickButton(this.page, MODAL, 'Save');
    await waitUntil(this.page, `!window.__qaBeforeReload && document.readyState === 'complete'`, 20_000);
  }

  // ── Menciones ──────────────────────────────────────────────────────────────────

  /** Escribe `text` seguido de "@<query>" en el texto enriquecido y devuelve los usuarios que ofrece el menú. */
  async typeMention(attr: string, text: string, query: string): Promise<string[]> {
    await this.page.find(`${field(attr)} [contenteditable=true]`).click();
    await this.page.keyboard.type(`${text}@${query}`);
    await waitUntil(this.page, `document.querySelector('.slate-mention-dropdown .slate-mention-item')`, 10_000);
    return evalJson<string[]>(this.page, `[...document.querySelectorAll('.slate-mention-dropdown .slate-mention-item')].map(e => e.innerText.trim())`);
  }

  /** Elige un usuario del menú y devuelve el texto de la mención resaltada en el editor. */
  async pickMention(attr: string, name: string): Promise<string> {
    await clickElement(this.page, `[...document.querySelectorAll('.slate-mention-dropdown .slate-mention-item')].find(e => e.innerText.trim() === ${JSON.stringify(`@${name}`)})`, `la mención de ${name}`);
    const mention = `${field(attr)} .slate-mention`;
    await waitUntil(this.page, `document.querySelector('${mention}')`, 5_000);
    return this.page.evaluate<string>(`document.querySelector('${mention}').textContent.trim()`);
  }

  // ── Archivos: edición ──────────────────────────────────────────────────────────

  /** Elige un archivo en el campo y espera a que aparezca su vista previa. */
  async chooseFile(attr: string, path: string): Promise<void> {
    await this.page.find(`${MAIN} input[type=file]#${attr}`).setFiles([path]);
    await waitUntil(this.page, `document.querySelector('${field(attr)} .preview')`, 30_000);
  }

  async chosenFileName(attr: string): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${field(attr)} .file-input-name')?.innerText.trim() ?? ''`);
  }

  /** ¿La vista previa de la imagen está cargada y se ve? */
  async waitForImagePreview(attr: string): Promise<void> {
    await waitUntil(this.page, `document.querySelector('${field(attr)} .preview img')?.naturalWidth > 0`, 20_000);
  }

  // ── Archivos: vista ────────────────────────────────────────────────────────────

  /** Espera a que la imagen del atributo esté cargada y devuelve su ancho real. */
  async viewImageWidth(attr: string): Promise<number> {
    await waitUntil(this.page, `document.querySelector('${MAIN} img[alt="${attr}"]')?.naturalWidth > 0`, 20_000);
    return this.page.evaluate<number>(`document.querySelector('${MAIN} img[alt="${attr}"]').naturalWidth`);
  }

  /** Pulsa la imagen y devuelve el ancho real de la que muestra el visor. */
  async openImage(attr: string): Promise<number> {
    await clickElement(this.page, `document.querySelector('${MAIN} img[alt="${attr}"]')`, `la imagen "${attr}"`);
    const img = `document.querySelector('${MODAL} .image-zoom-viewer img, ${MODAL}.image-zoom-viewer img')`;
    await waitUntil(this.page, `${img}?.naturalWidth > 0`, 15_000);
    return this.page.evaluate<number>(`${img}.naturalWidth`);
  }

  /** "Play Video": abre el reproductor, pulsa reproducir y espera a que el vídeo avance. */
  async playVideo(): Promise<void> {
    await clickElement(this.page, `[...document.querySelectorAll('${MAIN} a')].find(a => a.innerText.trim() === 'Play Video')`, '"Play Video"');
    const video = `document.querySelector('${MODAL} video')`;
    await waitUntil(this.page, `${video}?.readyState >= 2`, 20_000);
    // Los controles nativos no están en el DOM; se silencia porque Chrome puede bloquear la reproducción con sonido.
    await this.page.evaluate(`(() => { const v = ${video}; v.muted = true; v.play(); })()`);
    await waitUntil(this.page, `${video}.currentTime > 0 && !${video}.error`, 10_000);
  }

  async closeModal(): Promise<void> {
    await clickElement(this.page, `document.querySelector('${MODAL} .btn-close')`, 'la X del modal');
    await waitUntil(this.page, `!document.querySelector('${MODAL}')`, 10_000);
  }

  /** "Download <Etiqueta>": guarda el archivo en `path` y devuelve el nombre que propone el servidor. */
  async download(label: string, path: string): Promise<string> {
    const link = `[...document.querySelectorAll('${MAIN} a')].find(a => a.innerText.trim() === ${JSON.stringify(`Download ${label}`)})`;
    const file = await this.page.capture.download(() => clickElement(this.page, link, `"Download ${label}"`), { timeout: 20_000 });
    await file.saveAs(path);
    return file.suggestedFilename();
  }
}
