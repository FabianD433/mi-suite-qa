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

/** Ambientes conocidos para `TARGET_ENV` (qa2 es el valor por defecto). */
export const TARGET_ENVS = {
  qa2: 'https://qa2.datascend.net',
  qa3: 'https://qa3.datascend.net',
} as const;

/**
 * Resuelve DATASCEND_BASE_URL a partir de TARGET_ENV (qa2 | qa3). Precedencia:
 *  1. DATASCEND_BASE_URL definida en el entorno del proceso (shell / CI): URL explícita, se respeta.
 *  2. TARGET_ENV: p. ej. `TARGET_ENV=qa3 npm run test:smoke` sobreescribe el valor del `.env` local.
 *  3. DATASCEND_BASE_URL del `.env`.
 *  4. qa2.
 */
function applyTargetEnv(explicitBaseUrl: boolean): void {
  const target = process.env.TARGET_ENV?.trim().toLowerCase();
  if (target) {
    if (!(target in TARGET_ENVS)) {
      throw new Error(`TARGET_ENV="${process.env.TARGET_ENV}" no es válido; usa ${Object.keys(TARGET_ENVS).join(' | ')}`);
    }
    if (!explicitBaseUrl) process.env.DATASCEND_BASE_URL = TARGET_ENVS[target as keyof typeof TARGET_ENVS];
  }
  process.env.DATASCEND_BASE_URL ||= TARGET_ENVS.qa2;
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Falta la variable de entorno ${name} (ver .env.example)`);
  return value;
}
