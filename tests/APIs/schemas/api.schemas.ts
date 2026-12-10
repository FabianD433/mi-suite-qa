/**
 * Contratos Zod de las respuestas de la API de DatAscend (QA2), derivados de respuestas reales
 * (2026-11-30). Son estrictos a propósito (`z.strictObject`):
 *  - un campo NUEVO en la respuesta falla la validación → detecta regresiones silenciosas y, sobre
 *    todo, campos sensibles que empiecen a viajar al cliente (p. ej. `password`);
 *  - un campo que FALTE o cambie de tipo también falla.
 * Excepción: `nodes`/`edges` de workflows son el grafo del editor visual (estado de React Flow) y se
 * validan solo en las claves que usa el motor (`id`, `type`, `source`, `target`).
 *
 * Si el backend cambia el contrato de forma intencional, se actualiza aquí y se documenta en el commit.
 */
import { z } from 'zod';

// ────────────────────────────────────────────────────────────────────────────────
// Primitivas
// ────────────────────────────────────────────────────────────────────────────────

/** UUID 8-4-4-4-12 (incluye el usuario de sistema 00000000-…, que no es un UUID RFC válido). */
export const Id = z.guid();
export const IsoDate = z.iso.datetime();
export const Jwt = z.string().regex(/^[\w-]+\.[\w-]+\.[\w-]+$/, 'JWT con tres segmentos');
/** Enteros que la API serializa como string (`priority`, `logRetentionLimit`). */
const NumericString = z.string().regex(/^-?\d+$/, 'entero serializado como string');

// ────────────────────────────────────────────────────────────────────────────────
// Envoltorio de listados paginados
// ────────────────────────────────────────────────────────────────────────────────

export const PaginationSchema = z
  .strictObject({
    hasPreviousPage: z.boolean(),
    hasNextPage: z.boolean(),
    previousPage: z.int().positive().nullable(),
    nextPage: z.int().positive().nullable(),
    recordsTotal: z.int().nonnegative(),
    currentPage: z.int().positive(),
    startIndex: z.int().nonnegative(),
    numPages: z.int().nonnegative().nullable(),
    limit: z.int().positive().nullable(),
  })
  .refine((p) => p.hasNextPage === (p.nextPage !== null), { message: 'hasNextPage y nextPage incoherentes', path: ['nextPage'] })
  .refine((p) => p.hasPreviousPage === (p.previousPage !== null), { message: 'hasPreviousPage y previousPage incoherentes', path: ['previousPage'] });

/**
 * `{ error:false, status:200, message, data[], recordsTotal, recordsFiltered?, pagination }`.
 * `/notifications` no devuelve `recordsFiltered`; por eso es opcional.
 * `checkTopLevelTotal`: exige `recordsTotal === pagination.recordsTotal`. `/notifications` lo incumple
 * (BUG-09) y se verifica aparte con `it.fails`, para que el resto de su contrato siga protegido.
 */
export const paginated = <T extends z.ZodType>(item: T, { checkTopLevelTotal = true } = {}) =>
  z
    .strictObject({
      error: z.literal(false),
      status: z.literal(200),
      message: z.string().min(1),
      data: z.array(item),
      recordsTotal: z.int().nonnegative(),
      recordsFiltered: z.int().nonnegative().optional(),
      pagination: PaginationSchema,
    })
    .refine((r) => !checkTopLevelTotal || r.recordsTotal === r.pagination.recordsTotal, { message: 'recordsTotal ≠ pagination.recordsTotal', path: ['recordsTotal'] })
    .refine((r) => r.pagination.limit === null || r.data.length <= r.pagination.limit, { message: 'data excede pagination.limit', path: ['data'] });

// ────────────────────────────────────────────────────────────────────────────────
// Recursos
// ────────────────────────────────────────────────────────────────────────────────

const ChannelPrefs = z.strictObject({ record: z.boolean(), system: z.boolean(), workflow: z.boolean() });

export const UserSchema = z.strictObject({
  id: Id,
  email: z.string().trim().pipe(z.email()),
  active: z.boolean(),
  createdBy: Id.nullable(),
  modifiedUserId: Id.nullable(),
  firstName: z.string(),
  lastName: z.string(),
  photo: z.string(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  deletedAt: IsoDate.nullable(),
  notificationPreferences: z.strictObject({ email: ChannelPrefs, website: ChannelPrefs }),
  aiAssistantPreferences: z.strictObject({ enableWakeWord: z.boolean() }),
  /** `{}` en usuarios que nunca guardaron preferencias; si existen, con estos tipos y sin claves extra. */
  preferences: z.strictObject({ language: z.string().min(2).optional(), darkMode: z.boolean().optional(), timeZone: z.string().min(1).optional() }),
  data: z.strictObject({ id: Id, firstName: z.string(), lastName: z.string() }),
});

export const RoleSchema = z.strictObject({
  id: Id,
  item: z.string().min(1),
  isAdmin: z.boolean(),
  isAnonymous: z.boolean().nullable(),
  description: z.string(),
  dashboardCustomQuery: z.string().nullable(),
  data: z.strictObject({ id: Id, item: z.string() }),
});

/**
 * Workflow de `GET /workflow`. Valores observados (2026-12-10): `type` Basic | Entity (QA Regression tiene
 * workflows de entidad; QA2, solo Basic) y `kind` system | field. QA Regression ya no devuelve `meta`,
 * `categories`, `skipLogs` ni `singleTransaction` (QA2 sí): son opcionales, pero si llegan se valida su tipo.
 * Sigue siendo `strictObject`: cualquier campo nuevo o sensible rompe el contrato.
 */
export const WorkflowSchema = z.strictObject({
  id: Id,
  name: z.string().min(1),
  description: z.string().nullable(),
  nodes: z.array(z.looseObject({ id: z.string().min(1), type: z.string().min(1) })),
  edges: z.array(z.looseObject({ id: z.string().min(1), source: z.string().min(1), target: z.string().min(1) })),
  triggerSummary: z.array(z.strictObject({ text: z.string(), data: z.record(z.string(), z.unknown()) })),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  logRetentionLimit: NumericString,
  active: z.boolean(),
  skipLogs: z.boolean().optional(),
  singleTransaction: z.boolean().optional(),
  runAsUser: Id.nullable(),
  type: z.enum(['Basic', 'Entity']),
  kind: z.enum(['system', 'field']),
  priority: NumericString,
  meta: z.record(z.string(), z.unknown()).nullable().optional(),
  categories: z.array(z.unknown()).optional(),
  data: z.strictObject({ id: Id, name: z.string() }),
});

export const NotificationSchema = z.strictObject({
  id: Id,
  userId: Id,
  type: z.enum(['system', 'record', 'workflow']),
  createdAt: IsoDate,
  readAt: IsoDate.nullable(),
  body: z.string(),
  link: z.string().nullable(),
  entityId: Id.nullable(),
  recordId: Id.nullable(),
});

export const UsersListSchema = paginated(UserSchema);
export const RolesListSchema = paginated(RoleSchema);
export const WorkflowListSchema = paginated(WorkflowSchema);
export const NotificationsListSchema = paginated(NotificationSchema, { checkTopLevelTotal: false });

// ────────────────────────────────────────────────────────────────────────────────
// Autenticación
// ────────────────────────────────────────────────────────────────────────────────

export const LoginSuccessSchema = z.strictObject({
  error: z.literal(false),
  status: z.literal(200),
  type: z.string(),
  message: z.string().min(1),
  errors: z.array(z.string()).length(0),
  tokenType: z.literal('Bearer'),
  accessToken: Jwt,
  refreshToken: Jwt,
  expiresIn: z.int().positive(),
  scopes: z.array(z.string()),
  roles: z.array(z.unknown()),
  data: z.array(z.unknown()),
});

/** Resumen legible de un `safeParse` fallido: `ruta: mensaje` (máx. 10 issues). */
export function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 10)
    .map((i) => `${i.path.join('.') || '(raíz)'}: ${i.message}`)
    .join('\n');
}
