/**
 * Page Objects de "Profile" (`/profile`) y "Change Password" (`/changePassword`), ambos desde el menú de usuario.
 *
 * Observado en QA Regression (2026-12-18):
 *  - Subcabecera h1 "User Profile". Tarjetas: "Avatar", "Notifications" (solo si el rol tiene Get o Get Own sobre el
 *    objeto `notification`), "General Information", "Preferences" y "API Keys".
 *  - Avatar: iniciales (div `.avatar`) o `img.avatar[alt="User Avatar"]`; input file oculto (`.jpeg,.jpg,.png,.gif,.bmp,
 *    .webp,.svg`) y botón "Create Image" / "Update Image". Al elegir un archivo se sube a S3 (POST
 *    `/api/v1/files/multipart/sign` + `/confirm`) y el preview pasa a un `blob:`; el usuario guarda `photo` (id del
 *    archivo) con "Save" y al recargar el `src` es `/api/v1/files/<id>/view` (también en el avatar de la cabecera).
 *  - Notifications: canales Website / Email × categorías System / Records / Workflows, switches
 *    `#{website|email}-{system|record|workflow}` (name `notificationPreferences.<canal>.<categoría>`). Un usuario nuevo
 *    los tiene todos activos.
 *  - "Save" (submit) está deshabilitado hasta que hay un cambio. Guarda con PUT `/api/v1/users/<id>` (todo el perfil) y
 *    muestra "The user profile has been successfully updated."; sin `Update Own` sobre `user`, el PUT es 403 y el toast
 *    "Error updating the user profile. Please try again later.".
 */
import { clickUnobscured, evalJson, waitEnabled, waitUntil, type Page } from '../datascend';
import { navigate } from '../session';

export const PROFILE_SEL = {
  subheaderTitle: '[data-testid="layout.main.subheader"] h1',
  cardTitle: '.card .card-title',
  firstName: 'input[name="firstName"]',
  lastName: 'input[name="lastName"]',
  email: 'input[name="email"]',
  roles: 'textarea[name="roles"], input[name="roles"]',
  avatarFile: 'input[type="file"][accept*=".png"]',
  notificationSwitch: 'input[name^="notificationPreferences."]',
  save: 'form button[type="submit"]',
  headerAvatar: '[data-testid="layout.main.header"] .avatar',
} as const;

export const PROFILE_TEXT = {
  title: 'User Profile',
  updated: 'The user profile has been successfully updated.',
  updateError: 'Error updating the user profile. Please try again later.',
  createImage: 'Create Image',
  updateImage: 'Update Image',
};

export type NotificationChannel = 'website' | 'email';
export type NotificationCategory = 'system' | 'record' | 'workflow';
/** Estado de los switches, con clave `<canal>.<categoría>` (p. ej. `website.record`). */
export type NotificationToggles = Record<`${NotificationChannel}.${NotificationCategory}`, boolean>;

export interface NotificationsCard {
  channels: string[];
  categories: string[];
  toggles: NotificationToggles;
}

export interface AvatarState {
  kind: 'initials' | 'image';
  /** Iniciales (kind = initials) o `src` de la imagen (kind = image). */
  value: string;
  button: string;
}

const card = (title: string) =>
  `[...document.querySelectorAll('.card')].find(c => c.querySelector(':scope > .card-header .card-title')?.innerText.trim() === ${JSON.stringify(title)})`;

export class ProfilePage {
  static readonly PATH = '/profile';
  static readonly SEL = PROFILE_SEL;

  constructor(private readonly page: Page) {}

  async goto(): Promise<void> {
    await navigate(this.page, ProfilePage.PATH);
    await this.waitForLoaded();
  }

  /** Espera a que el perfil cargue sus datos (el nombre llega por GET `/users/profile`). */
  async waitForLoaded(): Promise<void> {
    await waitUntil(
      this.page,
      `location.pathname === '${ProfilePage.PATH}' && document.querySelector('${PROFILE_SEL.firstName}')?.value && ${card('Avatar')}`,
      20_000,
    );
    await this.page.wait(1000);
  }

  async title(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector('${PROFILE_SEL.subheaderTitle}')?.innerText.trim() ?? ''`);
  }

  /** Títulos de las tarjetas de la página, en orden. */
  async cards(): Promise<string[]> {
    return evalJson(this.page, `[...document.querySelectorAll('${PROFILE_SEL.cardTitle}')].map(h => h.innerText.trim())`);
  }

  async generalInformation(): Promise<{ firstName: string; lastName: string; email: string; roles: string }> {
    return evalJson(
      this.page,
      `({ firstName: document.querySelector('${PROFILE_SEL.firstName}').value, lastName: document.querySelector('${PROFILE_SEL.lastName}').value,
          email: document.querySelector('${PROFILE_SEL.email}').value, roles: (document.querySelector('${PROFILE_SEL.roles}')?.value ?? '').trim() })`,
    );
  }

  async fillName(firstName: string, lastName: string): Promise<void> {
    await this.page.find(PROFILE_SEL.firstName).fill(firstName);
    await this.page.find(PROFILE_SEL.lastName).fill(lastName);
  }

  /** Contenido de la tarjeta "Notifications", o null si no se muestra. */
  async notifications(): Promise<NotificationsCard | null> {
    return evalJson(
      this.page,
      `(() => { const c = ${card('Notifications')}; if (!c) return null;
        return { channels: [...c.querySelectorAll('h5')].map(h => h.innerText.trim()),
          categories: [...new Set([...c.querySelectorAll('${PROFILE_SEL.notificationSwitch}')].map(i => i.closest('.d-flex.flex-column').querySelector('.mb-2').innerText.trim()))],
          toggles: Object.fromEntries([...c.querySelectorAll('${PROFILE_SEL.notificationSwitch}')].map(i => [i.name.replace('notificationPreferences.', ''), i.checked])) }; })()`,
    );
  }

  /** Cambia un switch de notificación con un clic y espera a que refleje el nuevo estado. */
  async toggleNotification(channel: NotificationChannel, category: NotificationCategory): Promise<boolean> {
    const sel = `#${channel}-${category}`;
    const before = await this.page.evaluate<boolean>(`document.querySelector('${sel}').checked`);
    await clickUnobscured(this.page, sel);
    await waitUntil(this.page, `document.querySelector('${sel}').checked === ${!before}`, 5_000);
    return !before;
  }

  async avatar(): Promise<AvatarState> {
    return evalJson(
      this.page,
      `(() => { const c = ${card('Avatar')}; const a = c.querySelector('.avatar');
        return { kind: a.tagName === 'IMG' ? 'image' : 'initials', value: a.tagName === 'IMG' ? a.getAttribute('src') : a.innerText.trim(),
          button: c.querySelector('.avatar-buttons button').innerText.trim() }; })()`,
    );
  }

  /** `src` del avatar de la cabecera ('' si muestra iniciales). */
  async headerAvatarSrc(): Promise<string> {
    return this.page.evaluate<string>(`(() => { const a = document.querySelector('${PROFILE_SEL.headerAvatar}'); return a?.tagName === 'IMG' ? a.getAttribute('src') : ''; })()`);
  }

  /** Elige una imagen en el input oculto del avatar (la sube a S3) y espera al preview `blob:`. */
  async uploadAvatar(file: string): Promise<void> {
    await this.page.find(PROFILE_SEL.avatarFile).setFiles([file]);
    await waitUntil(this.page, `(${card('Avatar')}.querySelector('img.avatar')?.getAttribute('src') ?? '').startsWith('blob:')`, 30_000);
  }

  async isSaveEnabled(): Promise<boolean> {
    return this.page.evaluate<boolean>(`!document.querySelector('${PROFILE_SEL.save}').disabled`);
  }

  /** Pulsa "Save" (espera a que esté habilitado; no espera la respuesta). */
  async save(): Promise<void> {
    await waitEnabled(this.page, PROFILE_SEL.save);
    await clickUnobscured(this.page, PROFILE_SEL.save);
  }
}

export const CHANGE_PASSWORD_TEXT = {
  title: 'Change Password',
  subtitle: 'General Information',
  info: 'Secure Your Account: Update your password regularly to protect your personal information and maintain account security.',
};

export interface ChangePasswordField {
  id: string;
  label: string;
  type: string;
  required: boolean;
  eye: boolean;
}

export class ChangePasswordPage {
  static readonly PATH = '/changePassword';

  constructor(private readonly page: Page) {}

  async waitForLoaded(): Promise<void> {
    await waitUntil(this.page, `location.pathname === '${ChangePasswordPage.PATH}' && document.querySelector('#oldPassword')`, 15_000);
    await this.page.wait(500);
  }

  async view(): Promise<{ title: string; subtitle: string; text: string; fields: ChangePasswordField[]; submit: string }> {
    return evalJson(
      this.page,
      `(() => { const form = document.querySelector('#oldPassword').closest('form'); const c = form.closest('.card') ?? form;
        return {
          title: document.querySelector('${PROFILE_SEL.subheaderTitle}')?.innerText.trim() ?? '',
          subtitle: c.querySelector('.card-title, h4')?.innerText.trim() ?? '',
          text: c.innerText,
          fields: ['oldPassword', 'newPassword', 'confirmPassword'].map(id => { const i = document.getElementById(id);
            const label = form.querySelector('label[for="' + id + '"]') ?? i.closest('.mb-3, .form-group')?.querySelector('label');
            return { id, label: label?.innerText.trim() ?? '', type: i.type, required: i.required || /\\*$/.test(label?.innerText.trim() ?? ''),
              eye: !!i.parentElement.querySelector('button.fa-eye, button .fa-eye, button.fa-eye-slash') }; }),
          submit: form.querySelector('button[type="submit"]')?.innerText.trim() ?? '',
        }; })()`,
    );
  }
}
