/**
 * DatAscend (QA Regression) – User's Menu › Profile y Change Password
 * Casos del Test Run de QA Touch "Regression Test - DatAscend V 1.6.0": TR1096, TR1106, TR1164, TR1165 y TR1167.
 *
 * Todo corre con un usuario temporal (`qa-users-profile-<ts>@yopmail.com`, dominio raíz) para no tocar el perfil de la
 * cuenta de QA, que comparten otras suites (idioma, preferencias). Sus permisos vienen de roles temporales
 * (`qa_e2e_role_profile_*`):
 *  - base: `user` Get Own + Update Own (sin Update Own, "Save" responde 403 y no se puede guardar el perfil);
 *  - getOwn / get: `notification` Get Own (TR1164) o Get (TR1165). Sin ninguno, la tarjeta "Notifications" no aparece.
 * Los permisos se leen en cada carga: basta con recargar el perfil tras asignar o quitar un rol.
 *
 * Diferencias con el texto de los casos (app real, 2026-12-18):
 *  - TR1096: el toast es "The user profile has been successfully updated." y el avatar se elige con "Create Image" /
 *    "Update Image" (no hay icono de cámara). El avatar se guarda con "Save" junto al resto del perfil.
 *  - TR1167: los switches no se guardan al instante; hay que pulsar "Save" (se habilita al haber cambios).
 * La imagen del avatar se genera en el directorio temporal del sistema; el archivo subido a S3 no se borra (la API no
 * expone un borrado de archivos para el usuario) y queda huérfano al borrar el usuario.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startBrowser, waitUntil, type Browser, type Page } from '../support/datascend';
import { TRACK_SCRIPT, resetTracking, waitForRequest, waitForToast } from '../support/network';
import { AppShell } from '../support/pages/AppShell';
import {
  CHANGE_PASSWORD_TEXT,
  ChangePasswordPage,
  PROFILE_TEXT,
  ProfilePage,
  type NotificationToggles,
} from '../support/pages/ProfilePage';
import { api, loggedInPage } from '../support/session';
import { deleteOrInactivateUser } from '../support/userFixtures';

const ROLE_PREFIX = 'qa_e2e_role_profile_';
const ROOT_DOMAIN = 'Multiplied';
const CHANNELS = ['Website', 'Email'];
const CATEGORIES = ['System', 'Records', 'Workflows'];
const ALL_ON: NotificationToggles = {
  'website.system': true,
  'email.system': true,
  'website.record': true,
  'email.record': true,
  'website.workflow': true,
  'email.workflow': true,
};

interface Ref {
  id: string;
  item: string;
}

/** PNG RGB sólido de `size`×`size` (sin dependencias ni archivos binarios en el repo). */
function solidPng(size: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('User\'s Menu › Profile (usuario temporal) @core', () => {
  let b: Browser;
  let admin: Page;
  let adminToken = '';
  let page: Page;
  let profile: ProfilePage;
  const stamp = Date.now();
  const user = {
    id: '',
    firstName: 'QA',
    lastName: `Profile ${stamp}`,
    email: `qa-users-profile-${stamp}@yopmail.com`,
    password: `Qa!Profile${stamp % 100000}`,
  };
  const roles: Record<'base' | 'getOwn' | 'get', Ref> = {
    base: { id: '', item: `${ROLE_PREFIX}base_${stamp}` },
    getOwn: { id: '', item: `${ROLE_PREFIX}getown_${stamp}` },
    get: { id: '', item: `${ROLE_PREFIX}get_${stamp}` },
  };
  const assigned = new Set<string>();

  async function createRole(ref: Ref, perms: [object: string, action: string][]): Promise<void> {
    const r = await api<{ data: { id: string }[] }>(admin, 'POST', '/api/v1/roles/', {
      item: ref.item,
      description: 'QA E2E profile – temporal',
      dashboardCustomQuery: '',
    });
    expect(r.status, `crear rol ${ref.item}`).toBe(201);
    ref.id = r.json.data[0].id;
    const [actions, objects] = await Promise.all([
      api<{ data: Ref[] }>(admin, 'GET', '/api/v1/roles/actions'),
      api<{ data: Ref[] }>(admin, 'GET', '/api/v1/roles/objects'),
    ]);
    const id = (list: Ref[], item: string) => {
      const found = list.find((x) => x.item === item);
      if (!found) throw new Error(`No existe "${item}" en roles/actions|objects`);
      return found.id;
    };
    const permissions = perms.map(([o, a]) => ({
      actionId: id(actions.json.data, a),
      objectId: id(objects.json.data, o),
      active: true,
      allowed: true,
    }));
    const p = await api(admin, 'POST', `/api/v1/data-studio/${ref.id}/permission`, { permissions });
    expect(p.status, `permisos de ${ref.item}`).toBe(200);
  }

  async function assignRole(ref: Ref): Promise<void> {
    const r = await api(admin, 'PUT', `/api/v1/roles/${ref.id}/users/${user.id}`);
    expect(r.status, `asignar ${ref.item}`).toBe(200);
    assigned.add(ref.id);
  }

  async function unassignRole(ref: Ref): Promise<void> {
    const r = await api(admin, 'DELETE', `/api/v1/roles/${ref.id}/users/${user.id}`);
    expect([200, 204], `quitar ${ref.item}`).toContain(r.status);
    assigned.delete(ref.id);
  }

  /** Cierra la sesión del usuario temporal (si la hay) y abre otra nueva. */
  async function loginAsUser(): Promise<void> {
    page = await loggedInPage(b, { email: user.email, password: user.password, initScript: TRACK_SCRIPT });
    profile = new ProfilePage(page);
  }

  async function openProfileFromMenu(): Promise<void> {
    await new AppShell(page).clickUserMenuItem('Profile');
    await profile.waitForLoaded();
  }

  beforeAll(async () => {
    b = await startBrowser();
    admin = await loggedInPage(b, { initScript: TRACK_SCRIPT });
    adminToken = await admin.evaluate<string>(`localStorage.getItem('token') ?? ''`);

    await createRole(roles.base, [['user', 'Get Own'], ['user', 'Update Own']]);
    await createRole(roles.getOwn, [['notification', 'Get Own']]);
    await createRole(roles.get, [['notification', 'Get']]);

    const u = await api<{ data: { id: string } }>(admin, 'POST', '/api/v1/users/', {
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      password: user.password,
      active: true,
    });
    expect(u.status, `crear usuario temporal: ${JSON.stringify(u.json).slice(0, 200)}`).toBe(201);
    user.id = u.json.data.id;
    const domains = await api<{ data: { id: string; name: string; parentId: string | null; active: boolean }[] }>(
      admin,
      'GET',
      '/api/v1/domains/?limit=100&page=1',
    );
    const root = domains.json.data.find((d) => d.name === ROOT_DOMAIN && d.active && !d.parentId);
    expect(root, `dominio raíz "${ROOT_DOMAIN}"`).toBeDefined();
    expect((await api(admin, 'POST', `/api/v1/domains/${root!.id}/users/${user.id}`)).status).toBe(200);
    await assignRole(roles.base);
    await loginAsUser();
  });

  afterAll(async () => {
    if (!admin) return;
    for (const ref of Object.values(roles)) {
      if (!ref.id) continue;
      if (user.id && assigned.has(ref.id)) await api(admin, 'DELETE', `/api/v1/roles/${ref.id}/users/${user.id}`).catch(() => undefined);
      await api(admin, 'DELETE', `/api/v1/roles/${ref.id}`).catch(() => undefined);
    }
    if (user.id) {
      const res = await deleteOrInactivateUser(user.id, { token: adminToken });
      if (res.outcome === 'failed') console.warn(`[profile] limpieza del usuario temporal: ${res.detail}`);
    }
    await b?.stop();
  });

  it('sin permiso sobre "notification", el perfil no muestra la tarjeta "Notifications"', async () => {
    await openProfileFromMenu();
    expect(await profile.title()).toBe(PROFILE_TEXT.title);
    expect(await profile.cards()).not.toContain('Notifications');
    expect(await profile.notifications()).toBeNull();
  });

  it('TR1164 – con "Get Own" sobre notification se muestra "Notifications": Website/Email × System/Records/Workflows, todo activo', async () => {
    await assignRole(roles.getOwn);
    await profile.goto();
    expect(await profile.generalInformation()).toEqual({
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      roles: expect.stringContaining(roles.getOwn.item),
    });
    expect(await profile.cards()).toEqual(expect.arrayContaining(['Avatar', 'Notifications', 'General Information']));
    expect(await profile.notifications()).toEqual({ channels: CHANNELS, categories: CATEGORIES, toggles: ALL_ON });
    await unassignRole(roles.getOwn);
  });

  it('TR1165 – con "Get" sobre notification se muestra la misma tarjeta "Notifications"', async () => {
    await profile.goto();
    expect(await profile.notifications(), 'sin el rol de Get Own la tarjeta desaparece').toBeNull();
    await assignRole(roles.get);
    await profile.goto();
    expect(await profile.generalInformation()).toMatchObject({ firstName: user.firstName, lastName: user.lastName, email: user.email });
    expect(await profile.notifications()).toEqual({ channels: CHANNELS, categories: CATEGORIES, toggles: ALL_ON });
  });

  it('TR1167 – cambiar varios switches y "Save" los persiste (recarga y nuevo login) sin afectar a los demás', async () => {
    await profile.goto();
    expect(await profile.isSaveEnabled(), '"Save" deshabilitado sin cambios').toBe(false);
    expect(await profile.toggleNotification('website', 'record')).toBe(false);
    expect(await profile.toggleNotification('email', 'workflow')).toBe(false);
    expect(await profile.isSaveEnabled()).toBe(true);
    const expected: NotificationToggles = { ...ALL_ON, 'website.record': false, 'email.workflow': false };
    expect((await profile.notifications())!.toggles).toEqual(expected);

    await resetTracking(page);
    await profile.save();
    const put = await waitForRequest(page, 'PUT', new RegExp(`/api/v1/users/${user.id}$`));
    expect(put.status, `PUT perfil: ${put.resp?.slice(0, 200)}`).toBe(200);
    expect(JSON.parse(put.body ?? '{}').notificationPreferences).toEqual({
      website: { system: true, record: false, workflow: true },
      email: { system: true, record: true, workflow: false },
    });
    await waitForToast(page, PROFILE_TEXT.updated);

    await page.reload();
    await profile.waitForLoaded();
    expect((await profile.notifications())!.toggles, 'tras recargar').toEqual(expected);

    await new AppShell(page).clickUserMenuItem('Logout');
    await waitUntil(page, `location.pathname.startsWith('/auth/login')`, 15_000);
    await loginAsUser();
    await openProfileFromMenu();
    expect((await profile.notifications())!.toggles, 'tras cerrar sesión y volver a entrar').toEqual(expected);
    const stored = await api<{ data: { notificationPreferences: unknown }[] }>(page, 'GET', '/api/v1/users/profile');
    expect(stored.json.data[0].notificationPreferences).toEqual({
      website: { system: true, record: false, workflow: true },
      email: { system: true, record: true, workflow: false },
    });
  });

  it('TR1096 – editar nombre y apellido y subir un avatar: "Save" confirma y todo persiste tras recargar', async () => {
    await profile.goto();
    expect(await profile.generalInformation()).toMatchObject({ firstName: user.firstName, lastName: user.lastName, email: user.email });
    expect(await profile.avatar()).toEqual({ kind: 'initials', value: 'QP', button: PROFILE_TEXT.createImage });

    const edited = { firstName: `QA Edited`, lastName: `Profile Edited ${stamp}` };
    await profile.fillName(edited.firstName, edited.lastName);
    const dir = mkdtempSync(join(tmpdir(), 'qa-avatar-'));
    const file = join(dir, `qa-avatar-${stamp}.png`);
    writeFileSync(file, solidPng(64, [30, 120, 200]));
    await resetTracking(page);
    await profile.uploadAvatar(file);
    const confirm = await waitForRequest(page, 'POST', /\/api\/v1\/files\/multipart\/[^/]+\/confirm$/, 30_000);
    expect(confirm.status, `subida del avatar: ${confirm.resp?.slice(0, 200)}`).toBe(200);
    expect(await profile.avatar()).toMatchObject({ kind: 'image', value: expect.stringMatching(/^blob:/), button: PROFILE_TEXT.updateImage });

    await resetTracking(page);
    await profile.save();
    const put = await waitForRequest(page, 'PUT', new RegExp(`/api/v1/users/${user.id}$`));
    expect(put.status, `PUT perfil: ${put.resp?.slice(0, 200)}`).toBe(200);
    const body = JSON.parse(put.body ?? '{}') as { firstName: string; lastName: string; photo: string };
    expect(body).toMatchObject({ ...edited, photo: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    await waitForToast(page, PROFILE_TEXT.updated);
    user.firstName = edited.firstName;
    user.lastName = edited.lastName;

    await page.reload();
    await profile.waitForLoaded();
    expect(await profile.generalInformation()).toMatchObject(edited);
    const src = `/api/v1/files/${body.photo}/view`;
    expect(await profile.avatar()).toEqual({ kind: 'image', value: src, button: PROFILE_TEXT.updateImage });
    expect(await profile.headerAvatarSrc(), 'el avatar de la cabecera también se actualiza').toBe(src);
    expect(
      await page.evaluate<boolean>(`(() => { const i = document.querySelector('.card img.avatar'); return i.complete && i.naturalWidth > 0; })()`),
      'la imagen guardada se carga',
    ).toBe(true);
  });

  it('TR1106 – "Change Password" (menú de usuario) muestra título, texto, los 3 campos de contraseña y "Save"', async () => {
    await new AppShell(page).clickUserMenuItem('Change Password');
    const cp = new ChangePasswordPage(page);
    await cp.waitForLoaded();
    const view = await cp.view();
    expect(view.title).toBe(CHANGE_PASSWORD_TEXT.title);
    expect(view.subtitle).toBe(CHANGE_PASSWORD_TEXT.subtitle);
    expect(view.text).toContain(CHANGE_PASSWORD_TEXT.info);
    expect(view.fields.map((f) => [f.id, f.type, f.required])).toEqual([
      ['oldPassword', 'password', true],
      ['newPassword', 'password', true],
      ['confirmPassword', 'password', true],
    ]);
    expect(view.fields.filter((f) => f.eye).map((f) => f.id), 'botón "ojo" en New y Confirm Password').toEqual(
      expect.arrayContaining(['newPassword', 'confirmPassword']),
    );
    expect(view.submit).toBe('Save');
  });
});
