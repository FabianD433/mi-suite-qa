import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Carga `.env` de la raíz del proyecto sin dependencias externas.
 * Tolera BOM, CRLF, espacios alrededor del `=` y valores entre comillas.
 * Las variables ya definidas en el entorno tienen prioridad.
 */
export function loadEnv(file = resolve(process.cwd(), '.env')): void {
  const explicitBaseUrl = !!process.env.DATASCEND_BASE_URL;
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8').replace(/^﻿/, '');
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const value = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
  applyTargetEnv(explicitBaseUrl);
}

/** Ambientes conocidos para `TARGET_ENV` (qaregression es el valor por defecto). */
export const TARGET_ENVS = {
  qaregression: 'https://qaregression.datascend.net',
  qa2: 'https://qa2.datascend.net',
  qa3: 'https://qa3.datascend.net',
} as const;

/**
 * Resuelve DATASCEND_BASE_URL a partir de TARGET_ENV (qaregression | qa2 | qa3). Precedencia:
 *  1. DATASCEND_BASE_URL definida en el entorno del proceso (shell / CI): URL explícita, se respeta.
 *  2. TARGET_ENV: p. ej. `TARGET_ENV=qa3 npm run test:smoke` sobreescribe el valor del `.env` local.
 *  3. DATASCEND_BASE_URL del `.env`.
 *  4. qaregression.
 */
function applyTargetEnv(explicitBaseUrl: boolean): void {
  const target = process.env.TARGET_ENV?.trim().toLowerCase();
  if (target) {
    if (!(target in TARGET_ENVS)) {
      throw new Error(`TARGET_ENV="${process.env.TARGET_ENV}" no es válido; usa ${Object.keys(TARGET_ENVS).join(' | ')}`);
    }
    if (!explicitBaseUrl) process.env.DATASCEND_BASE_URL = TARGET_ENVS[target as keyof typeof TARGET_ENVS];
  }
  process.env.DATASCEND_BASE_URL ||= TARGET_ENVS.qaregression;
}

export type TargetEnv = keyof typeof TARGET_ENVS;

/**
 * Ambiente activo. Con TARGET_ENV definido, ese; si no, el que corresponda al host de DATASCEND_BASE_URL
 * (p. ej. una URL de qa2 en el `.env`); si el host no es conocido, qaregression.
 */
export function activeTargetEnv(): TargetEnv {
  const target = process.env.TARGET_ENV?.trim().toLowerCase();
  if (target && target in TARGET_ENVS) return target as TargetEnv;
  let host = '';
  try {
    host = new URL(process.env.DATASCEND_BASE_URL ?? '').host;
  } catch {}
  const match = (Object.keys(TARGET_ENVS) as TargetEnv[]).find((k) => new URL(TARGET_ENVS[k]).host === host);
  return match ?? 'qaregression';
}

/** Entidades de datos de prueba de cada ambiente: cada base de datos tiene sus propios ids y campos. */
export interface TestEntities {
  /**
   * Entidad interna donde las suites crean registros temporales: CRUD de API, aislamiento multi-tenant,
   * Owner de los usuarios temporales (Users) y notificaciones con "List As" (TC1353).
   * `textField` es un campo string libre y además su "List As"; `statusField`, un segundo campo string.
   */
  record: { id: string; textField: string; statusField: string };
  /** Entidad con un campo de texto enriquecido (Notifications TC1431). */
  richText: { id: string; field: string; titleField: string; numberField: string };
  /** Entidad con tabla y filtros (Settings TC1585/TC1586). */
  report: { id: string };
  /**
   * Dominio que Users asigna a sus usuarios temporales (pestaña Domains) para que puedan crear registros.
   * Sin valor, la suite toma el primer dominio raíz activo de `GET /api/v1/domains` (ver users.spec.ts).
   */
  userDomain?: string;
}

const TEST_ENTITIES: Record<TargetEnv, TestEntities> = {
  qaregression: {
    record: { id: 'd3a6f33c-50cd-43e1-b3e4-990b5fccc17d', textField: 'title', statusField: 'status' }, // Sprint M
    richText: { id: 'bfb5efe9-fa07-4bbc-8470-f8352eb09d8f', field: 'description', titleField: 'title', numberField: 'ticket_number' }, // Ticket M
    report: { id: '0de25bcc-4992-4175-9804-c411d64a0244' }, // Employees (externa)
    // userDomain sin fijar: "PRINCIPAL" no existe; se resuelve por API (hoy, el dominio raíz "Multiplied").
  },
  qa2: {
    record: { id: 'a1d50794-eeea-4e55-9b94-e25f9ed5b3ee', textField: 'name', statusField: 'status' }, // Sprint
    richText: { id: 'ca6ab3e8-baaa-4194-9bdb-ce55c972975d', field: 'description', titleField: 'title', numberField: 'number' }, // Ticket
    report: { id: 'bca60f26-322d-4fb8-8bbb-8c05fbad033a' }, // Employees
    userDomain: 'PRINCIPAL',
  },
  // Sin verificar en qa3: hasta hoy usaba los mismos valores por defecto que qa2.
  qa3: {
    record: { id: 'a1d50794-eeea-4e55-9b94-e25f9ed5b3ee', textField: 'name', statusField: 'status' },
    richText: { id: 'ca6ab3e8-baaa-4194-9bdb-ce55c972975d', field: 'description', titleField: 'title', numberField: 'number' },
    report: { id: 'bca60f26-322d-4fb8-8bbb-8c05fbad033a' },
    userDomain: 'PRINCIPAL',
  },
};

/** Entidades de prueba del ambiente activo. */
export function testEntities(): TestEntities {
  return TEST_ENTITIES[activeTargetEnv()];
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Falta la variable de entorno ${name} (ver .env.example)`);
  return value;
}
