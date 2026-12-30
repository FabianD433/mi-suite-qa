# Estrategia de Suites de prueba: DatAscend v1.6.0

| | |
|---|---|
| **Fuente de casos** | `Exploratory/Inputs/Regression_Test_-_DatAscend_V_1_6_0_15-12-26-21-12-52.csv` (Test Run manual de QA Touch, 402 casos) |
| **Suite** | `tests/` (Vitest + Vibium para E2E, `tests/APIs/` para API) |
| **Hallazgos considerados** | SR-BUG-02/03/04/11 (exploratorio de self-relations en QA2), TR1264 (Failed en el run manual), TC1600 (estabilizado en `0e4a3ec`) |
| **Fecha** | 2026-12-21. Última actualización: 2026-12-30 (Fase 11B) |
| **Estado** | Tags y scripts aplicados; Fases 5 a 9 cerradas; Fase 10 en curso. En las tablas, **Falta** indica un test que todavía no existe. Cobertura del Test Run por caso: `Exploratory/Reports/Cobertura_Regression_v1_6_0.md` |

---

## 0. Punto de partida

| Dato | Valor |
|---|---|
| CSV de regresión | 402 casos manuales: 353 `critical`, 42 `high`, 7 `medium`. La prioridad de QA Touch no sirve para seleccionar, así que esta estrategia usa su propio criterio (§2). |
| Suite actual | 429 tests (157 de API y 272 de E2E) en 25 archivos. Detalle en §6. Al escribir esta estrategia (2026-12-21) eran 103 y 142. |
| Huecos críticos | Parte de los nodos de Workflows (p. ej. caché, correo, WhatsApp e IA). Reports, revisiones y Workflows ya tienen tests de API; las relaciones entre registros, de UI y API en nightly. |
| Limitaciones | `reports.spec.ts` solo tiene fixture para `qaregression` y se omite en QA2 y QA3. `studio.spec.ts` solo corre con `DATASCEND_ALLOW_SCHEMA_CHANGES=true` en qaregression. Todo el E2E corre en serie porque usa una sola cuenta compartida. |

### Renombre de los bugs exploratorios: `SR-BUG-*`

Los hallazgos del exploratorio de self-relations (`Exploratory/self-relations-run/`) se numeraron BUG-02, BUG-03, etc. Esos nombres **chocan** con los `BUG-*` de backend de `tests/APIs/BACKEND_BUGS_REPORT.md`; por ejemplo, ahí BUG-02 es "500 sin token" y BUG-03 es "500 por tipo inválido". Desde ahora, los exploratorios llevan el prefijo **`SR-`** (self-relations):

| ID nuevo | ID en el reporte exploratorio | Resumen | Severidad |
|---|---|---|---|
| **SR-BUG-02** | BUG-02 | Reports: con el permiso "solo propios" y joins LEFT a copias de la misma entidad (`@2` father, `@3` mother), las filas base desaparecen (2 → 1 → 0). **Corregido en qaregression (2026-12-22)**; regresión en API-REP-02. | High |
| **SR-BUG-03** | BUG-03 | Historial: una relación cambiada desde el lado inverso no genera revisión en el registro hijo, que muestra el campo como "never changed". **Excluido (2026-12-22):** el dev confirmó que es el comportamiento general de todas las relaciones, también las no cíclicas. No lleva test. | — |
| **SR-BUG-04** | BUG-04 | Al quitar de una pestaña de relación un registro ya borrado, el frontend hace un GET que da 404, muestra "Error fetching data." y nunca envía el PUT. | Medium |
| SR-BUG-05, 07, 09, 11, 13a | BUG-05, 07, 09, 11, 13a | Bugs Low del mismo exploratorio (ver `QA2_Self_Relations_Bug_Report.pdf`). | Low |

Los IDs de `BACKEND_BUGS_REPORT.md` (`BUG-01a`…`BUG-13`) no cambian. Los documentos ya entregados (`EXPLORATORY_REPORT.md` y el PDF) conservan su numeración original; esta tabla sirve de equivalencia.

---

## 1. Arquitectura

### Modelo

Hay niveles acumulativos y cortes temáticos transversales:

```
@smoke  ⊂  @core  ⊂  full (nightly)
        transversales:  @api-critical · @reports-critical · @relations · @security · @studio-schema
```

**Convenciones de tags:**
- Los tags van en el nombre del `describe` o del `it`. Vitest filtra con `-t <regex>` sobre el nombre completo (describe + it), así que un tag puesto en un `describe` alcanza a todos sus tests.
- `@smoke` va al inicio del nombre del `it`, como ya se hacía.
- Los tags de bloque van al final del nombre del `describe`.
- Si un bloque es una **secuencia con estado** (crear, editar y borrar el mismo recurso temporal), el tag va en el `describe` y no en tests sueltos. Así filtrar con `-t` no deja un test sin su precondición.
- **Nunca se marca con `@smoke` un `it.fails`** (bug conocido): el smoke tiene que dar una señal verde limpia.
- Lo que no lleva tag solo corre en nightly (regresión completa).

### Suites, frecuencia y tiempos objetivo

| Suite | Script | Propósito | Cuándo corre | Tiempo objetivo | ¿Bloquea? |
|---|---|---|---|---|---|
| `@smoke` | `npm run test:smoke` | Confirmar que la app está viva: login, navegación, un CRUD y un reporte que ejecuta | Cada PR, cada deploy en cualquier ambiente, manual | **≤ 5 min** | Sí |
| `@api-critical` | `npm run test:api-critical` | Contratos, autenticación, RBAC, tenants y Reports por API | Cada PR, en un job paralelo al smoke | **≤ 2 min** | Sí (los `it.fails` solo se reportan) |
| `@reports-critical` | `npm run test:reports-critical` | Motor de Reports: joins, "solo propios", operadores, export | PRs de reports o query builder, merge a `main`, pre-release | **≤ 5 min** (mayormente API) | Sí |
| `@core` | `npm run test:core` (incluye `@smoke`) | Regresión compacta de los flujos de negocio | Merge a `main` (después del deploy a qaregression), pre-release | **≤ 20 min** (≈12 min en 2 jobs) | Bloquea el release |
| `@relations` | `npm run test:relations` | Relaciones, self-relations, revisiones e integridad de datos | PRs de entities o relations, pre-release, nightly | ≤ 10 min | Pre-release |
| `@security` | `npm run test:security` | OWASP, aislamiento entre tenants, permisos "Own" y campos sensibles | El subconjunto crítico va en `@api-critical`; completo en nightly y pre-release | ≤ 3 min de API (más los flujos E2E etiquetados) | Pre-release |
| `@studio-schema` | `npm run test:studio-schema` | Cambios de esquema (crear o borrar entidades y relaciones) | Solo nightly en qaregression, con `DATASCEND_ALLOW_SCHEMA_CHANGES=true` | ≤ 8 min | No |
| **full / nightly** | `npm run test:nightly` | Todo, incluidos los `it.fails`, los casos destructivos y el rendimiento | 02:00 CR (cron de `qa-suite.yml`) | Hoy ~15 min; con la cobertura nueva, ≤ 60 min | No (informa) |

**Pre-release:** `@core` + `@reports-critical` + `@relations` + `@security` sobre qaregression, más una corrida nightly en verde de las últimas 24 h.

Para correr "en cada PR" del producto, el repo de la app tiene que disparar este workflow con `repository_dispatch` o `workflow_call`. Hoy `.github/workflows/qa-suite.yml` se dispara con `push` a `main` (`core`), el cron (`nightly`) o a mano (ver §6, "Conexión en CI").

---

## 2. Criterio de selección

### Qué hace que un caso entre en `@smoke`, `@core` o los cortes críticos

Ordenado por peso:
1. **Pérdida o corrupción de datos:** borrados, cambios de tipo de relación, transacciones padre-hijo, historial.
2. **Seguridad y permisos:** "solo propios" (SR-BUG-02), aislamiento entre tenants, rol Anonymous, campos sensibles, CSV injection.
3. **Flujo feliz principal de cada módulo:** si se rompe, el módulo no sirve.
4. **Reports:** es transversal (dashboard, menús, registros) y es donde más bugs reales aparecieron.
5. **Regresiones conocidas:** SR-BUG-02/04/11, TR1264, TC1600.
6. **Integraciones core:** workflows que escriben datos o notifican, y notificaciones.

### Qué queda fuera del ciclo de PR y de `@core`

- Variaciones cosméticas: dark mode por componente, alineación, diseño de modales.
- Paginación, orden y "rows per page" repetidos en cada pestaña.
- Edge cases raros: más de 1M de filas, links que expiran a los 5 min, archivos grandes.
- Integraciones sin sandbox: reset por email, fuentes de datos externas.
- Accesibilidad con lector de pantalla y regresión visual.

**Regla de velocidad:** cada validación de **datos** de Reports se hace por API (~2 s por caso) y no por E2E (~30–60 s). El E2E solo cubre lo que es UI: builder, export, render.

---

## 3. Reports y Query Builder

**Fixture estable por ambiente**, creado una vez y no en cada corrida, para no exponer a la suite a BUG-12 (el 524 al crear entidades):
- Una entidad `QA Report Person` con self-relations `father` y `mother` (M:1).
- Un usuario `OwnOnly` con permiso Get Own.
- Un reporte base: Person con LEFT `@2` father y LEFT `@3` mother.

Cada corrida solo crea registros con prefijo y los borra al terminar. Con esto también se resuelve que `reports.spec` se omita en QA2 y QA3.

Cobertura dentro de las suites principales:
- **`@smoke`:** ejecutar el reporte del fixture, por API y por UI, y el Home Report del rol en el dashboard.
- **`@core`:**
  - Joins LEFT frente a INNER y copias `@2`/`@3` (por API).
  - "Solo propios" con SR-BUG-02 (por API).
  - Soft delete y operadores (por API).
  - Error sin SQL crudo, SR-BUG-11 (por API).
  - CRUD por UI y joins en el builder (por UI).
  - Variables y export a PDF y CSV.

---

## 4. Tablas de cobertura

En la columna **Estado actual**, "Existe" quiere decir que el caso ya está en `tests/` y **lleva el tag desde el paso 1**. "Falta" quiere decir que hay que escribir el test.

Tiempos: un caso de API tarda ~1–4 s. Un caso E2E tarda entre 10 y 90 s, sin contar el arranque de Chrome y el login de cada archivo (~20–30 s cada uno).

### 4.1 `@smoke` (18 casos objetivo · ≈ 4 min)

| ID | Módulo | Suite / Tag | Qué valida | Estado actual | Tiempo est. |
|---|---|---|---|---|---|
| API-AUTH-01 | Auth | @smoke @api-critical | Login 200 con access y refresh token y cookie segura | Existe: `tests/APIs/critical-endpoints` | 2 s |
| API-ME-01 | Auth | @smoke @api-critical | `/users/me` devuelve los permisos y nada sensible | Existe | 1 s |
| API-RBAC-01 | Seguridad | @smoke @security | El usuario de mínimo privilegio no puede crear usuarios (401/403) | Existe: `security-rbac-latency` | 3 s |
| API-TEN-01 | Seguridad | @smoke @security | IDOR: el registro del Tenant B devuelve 403/404 | Existe: `tenant-isolation-contracts` | 3 s |
| API-ENT-01 | Entities | @smoke | `GET /entities` de la versión activa | Existe (tag `@smoke` agregado en el paso 1) | 1 s |
| API-ENT-02 | Entities | @smoke | CRUD de un registro `qa_api_*` y 404 al final | Existe (tag agregado) | 4 s |
| API-WF-01 | Workflows | @smoke | `GET /workflow` devuelve 200 con la paginación | Existe (tag agregado) | 1 s |
| API-REP-01 | Reports | @reports-critical (candidato a @smoke y @core) | `/queries/{fixture}/execute` devuelve 200 con esquema Zod y filas | Existe sin @smoke: `reports-critical.spec` | 1 s |
| TR1423 | Auth | @smoke | Login por UI que llega al dashboard | Existe: `tests/login.spec.ts` | 15 s |
| TR1424 | Dashboard | @smoke | Menú de usuario y logout | Existe: `tests/dashboard` | 10 s |
| TR1044 | Domains | @smoke | El selector de dominio carga y fija el contexto después del login | **Falta** | 10 s |
| TR0857 | Entities | @smoke @core | Del menú lateral al alta de un registro: POST, toast y fila en el listado | Existe (tag agregado) | 25 s |
| TR1527 | Users | @smoke | La pantalla Users carga título, Add y filtros | Existe: `tests/users` | 10 s |
| TR1499 | Roles | @smoke | Listado de roles | Existe: `tests/roles` | 10 s |
| TR1186/TC1187 | Notifications | @smoke | La campana abre el drawer | Existe: `tests/notifications` | 10 s |
| R-SMK-01 | Reports | @smoke @reports-critical | Abrir el reporte del fixture: las secciones cargan, la tabla tiene filas y no hay toast de error | **Falta** | 20 s |
| TR0954 | Reports/Roles | @smoke @core | El Home Report asignado al rol aparece en el dashboard | Existe sin @smoke, con `@reports` (nightly): `reports-extended.spec` (RPX-08) | 15 s |
| STU-SMK-01 | Studio | @smoke | Abrir Studio (solo lectura): lista de entidades y panel de una entidad | **Falta** | 15 s |

Cambios aplicados en el paso 1:
- TR1584 (formato de zona horaria) bajó de `@smoke` a `@core`.
- TC1528 (filtro por Email) y TC1523 (Add User) conservan los `@smoke` que ya tenían. Se revisarán cuando se consolide el smoke E2E (prerrequisito 3).

### 4.2 `@api-critical` (≈ 50 casos objetivo · ≤ 2 min)

| ID | Módulo | Suite / Tag | Qué valida | Estado actual | Tiempo est. |
|---|---|---|---|---|---|
| API-AUTH-02..07 | Auth | @api-critical | Password incorrecta 401, refresh rota tokens, logout invalida, JSON malformado 400 | Existe: `critical-endpoints` | 8 s |
| API-PAG-01..08 | Paginación | @api-critical | Paginación y filtros de roles, users, notifications, workflow y entities | Existe | 8 s |
| API-NOAUTH-01..04 | Seguridad | @api-critical @security | Sin token o con token revocado da 401 y no crea nada | Existe | 4 s |
| API-VAL-01..05 | Validación | @api-critical | Un input inválido da 400 sin SQL crudo (limit negativo, columna que no existe, id que no es UUID) | Existe | 5 s |
| API-CRUD-01..04 | CRUD | @api-critical | Role, API key y registro de entidad; la guarda protege lo que no creó la suite | Existe | 15 s |
| API-RBAC-02..06 | Seguridad | @api-critical @security | El usuario sin privilegios no puede escalar ni modificar a otros | Existe: `security-rbac-latency` | 10 s |
| API-TEN-02..06 | Seguridad | @api-critical @security | Listados, header de otro tenant y PATCH cruzado | Existe: `tenant-isolation` | 10 s |
| API-CON-01..02 | Contratos | @api-critical | Esquemas Zod de login y el control del propio contrato | Existe | 2 s |
| API-BUG-* (`it.fails`) | Varios | @api-critical (no bloquea) | Bugs de backend conocidos (BUG-04a, 07, 08, 09…) | Existe | 10 s |
| API-REP-02..05, 07–09, 13 | Reports | @reports-critical (candidatos a @api-critical) | Ver tabla 4.4 | Existe sin @api-critical | 10 s |
| API-REV-01 | Revisions | — | SR-BUG-03: revisión en el hijo al quitarlo desde el lado inverso | **Excluido**: comportamiento general (§0) | — |
| API-REV-02 | Revisions | @api-critical | TR1401/1402: con el tracking activado hay revisión; desactivado, no | Existe (parcial): `data-integrity.api.spec` cubre TR1401; **falta** TR1402 (tracking desactivado) | 4 s |
| API-REL-01 | Relations | @api-critical @relations | Borrar un registro referenciado en una self-relation deja la FK en null sin error | **Falta** | 4 s |
| API-INT-01 (BUG-15) | Entities | @studio-schema | `PUT /entities/{id}` con otro id en `properties.id` no sobrescribe esa entidad; se comprueba en `/revisions` | Existe: `data-integrity.api.spec` (1 control y 2 `it.fails`) | 15 s |
| API-INT-02 (BUG-16) | Roles | @studio-schema | `active: false` en el rol A no cambia el rol B, y un rol inexistente no guarda nada | Existe: `data-integrity.api.spec` (1 control y 2 `it.fails`) | 4 s |

La latencia base (`Performance smoke · latencia…`) no lleva tag: queda solo en nightly. El bloque `OWASP API4 · limit=…` lleva solo `@security`.

### 4.3 `@core`: casos fuera de smoke y Reports (66 casos objetivo · ≈ 14 min de E2E)

| ID | Módulo | Suite / Tag | Qué valida | Estado actual | Tiempo est. |
|---|---|---|---|---|---|
| TR1429 | Auth | @core | Password incorrecta: mensaje y sin sesión | Existe: `login.spec` | 15 s |
| TR1426 | Auth | @core | Email inválido: validación inline sin enviar el formulario | Existe | 10 s |
| TR1523 | Users | @core | Crear un usuario | Existe: `users.spec` | 20 s |
| TR1524 | Users | @core | Edición con pestañas Roles y Domains (asignar y quitar) | Existe | 40 s |
| TR1525 | Users | @core @security | Inactivación segura: el usuario no puede iniciar sesión y conserva el Owner | Existe | 45 s |
| TR1452 | Users | @core | Borrado permanente con reasignación de registros | Existe | 40 s |
| TR0977 | Users | @core @security | Política de contraseñas | Existe | 15 s |
| TR1003 | Roles | @core | Crear un rol | Existe: `role-assignments` | 15 s |
| TR1014 | Roles | @core | Editar nombre y descripción, y que persistan | Existe | 20 s |
| TR1004 | Roles | @core | Borrar un rol sin asignaciones y recibir 404 | Existe | 15 s |
| TR1005 | Roles | @api-critical | Bloquea el borrado de un rol con usuarios asignados | Existe: `data-integrity.api.spec` | 2 s (API) |
| TR1503 | Roles | @core @security | Assign/Revoke All y Save en una sola petición | Existe: `roles.spec` | 40 s |
| TR1502 | Roles | @core @security | Grant System, Remove All y Full Data Access | Existe | 40 s |
| TC1600 | Roles | @core | Guardia de cambios sin guardar: Stay y Leave | Existe (fue flaky; retry de 1 recomendado) | 60 s |
| TR0604 | Roles | @core | Asignar un usuario al rol y que persista | Existe | 25 s |
| TR1355 | Roles | @studio-schema | El rol Anonymous solo lee si tiene permiso de lectura | Existe: `data-integrity.api.spec` (con gate). El rol necesita, además del permiso, el dominio asignado | 3 s (API) |
| TR0554 | Domains | @core | Crear un dominio | Existe: `domains.spec` | 20 s |
| TR0553 | Domains | @core | Editar un dominio y que persista | Existe | 20 s |
| TR0872 | Domains | @core @security | Cada dominio muestra solo sus registros | Existe: `entities.spec` | 30 s |
| TR1002 | Domains | @api-critical | Un dominio inactivo deja de exponer sus datos | Existe, junto con TR1026: `data-integrity.api.spec` | 2 s (API) |
| TR1150 | Domains | @core | Cambiar de dominio sin recargar la página | **Falta** | 20 s |
| TR0909 | Categories | @core | Crear una categoría con menús | Existe: `categories.spec` | 40 s |
| TR1102 | Categories | @core @security | La categoría aparece en el menú lateral del rol | Existe | 60 s |
| TR1000 | Categories | @core | Asignar y desasignar roles de una categoría | Existe | 30 s |
| TR0910 | Categories | @core | Borrar una categoría y recibir 404 | Existe | 20 s |
| TR1195 | Entities | @core | Editar un registro con PATCH | Existe: `entities.spec` | 20 s |
| TR0869 | Entities | @core | Borrar un registro con confirmación y un solo DELETE | Existe | 20 s |
| TR0839 | Entities | nightly (candidato a @core) | Bloquea guardar si faltan campos requeridos | Existe sin tag: `entities-extended.spec` (Fase 6). Se evalúa en nightly antes de subirlo a `@core` | 15 s |
| TR0847 | Entities | @studio-schema (candidato a @core) | Alta con varios campos de relación | Existe en nightly: `entities-relations.spec` (Fase 10) | 30 s |
| TR0848 | Entities | @studio-schema (candidato a @core) | Modificar las relaciones de un registro existente | Existe en nightly: `entities-relations.spec` (Fase 10) | 30 s |
| TR0941/0942 | Entities | @studio-schema (candidato a @core) | M:M: asociar uno o varios registros | Existe en nightly: `entities-relations.spec` (Fase 10) | 30 s |
| TR0944/0945 | Entities | @studio-schema (candidato a @core) | M:M: desvincular y que se refleje en ambos lados | Existe en nightly: `entities-relations.spec` (Fase 10) | 30 s |
| TR0891 | Entities | @studio-schema (candidato a @core) | 1:1: asignar y reasignar sin que queden dos dueños | Existe en nightly: `entities-relations.spec` (Fase 10) y 1 `it.fails` (BUG-18a) | 30 s |
| TR0877 | Entities | @studio-schema (candidato a @core) | 1:M: agregar hijos desde el padre | Existe en nightly: `entities-relations.spec` (Fase 10) y 1 `it.fails` (BUG-18b) | 30 s |
| TR0896/0901 | Entities | @studio-schema (candidato a @core) | M:M sin recursión infinita al crear o editar | Existe en nightly: `entities-relations.spec` (Fase 10) y 1 `it.fails` | 30 s |
| TR1470 | Entities | @studio-schema (candidato a @core) | Integridad transaccional: los hijos temporales se descartan si se cancela | Existe en nightly: `entities-relations.spec` (Fase 10) y 1 `it.fails` | 40 s |
| SR-BUG-03 (UI) | Entities | — | El historial etiqueta ambos lados de una self-relation | **Excluido**: comportamiento general (§0) | — |
| SR-BUG-04 | Entities | @core @relations | Quitar de la pestaña una relación a un registro borrado: hoy hace un GET que da 404 y nunca envía el PUT (`it.fails`) | **Falta** | 40 s |
| TR1404 | Entities | @core | El drawer de revisiones muestra el detalle y el estado completo | **Falta** | 25 s |
| TR1159 | Entities | @studio-schema (candidato a @core) | Cambiar el Owner y avisar al nuevo y al anterior (no comprueba los permisos "Own") | Existe en nightly: `entities-user-flows.spec` (Fase 10) | 45 s |
| TR1326 | Entities | @core | Grupos de filtros AND/OR | **Falta** | 30 s |
| TR1206 | Entities | @core | Filtrar por relaciones 1:1, M:1 y M:M | **Falta** | 30 s |
| TR1414/1415 | Entities | @studio-schema (candidato a @core) | Solo el creador puede editar o borrar un filtro guardado; otro usuario guarda una copia | Existe en nightly: `entities-user-flows.spec` (Fase 10) | 30 s |
| TR1587/1590 | Entities | @studio-schema (candidato a @core) | Subir, ver y descargar archivos e imágenes | Existe en nightly: `entities-user-flows.spec` (Fase 10) | 40 s |
| TR1594 | Entities | @core @security | Un link de imagen expirado no se abre | **Falta** | 15 s (API) |
| TR1440 | Studio | @studio-schema | Crear una entidad interna | Existe: `studio.spec` (con gate) | 40 s |
| TR1441/1197 | Studio | @studio-schema | Atributos de todos los tipos | Existe (con gate) | 30 s |
| TR1447 | Studio | @studio-schema @relations | Relación M:1 que persiste en ambas entidades | Existe (con gate) | 40 s |
| TR1448 | Studio | @studio-schema | Relación M:M | Existe: `studio-extended.spec` (STX-09, con gate; también 1:1 y 1:M, con un `it.fails`) | 40 s |
| SR-STU-01 | Studio | @core @relations | Self-relation (father/mother en la misma entidad) | **Falta** | 40 s |
| TR1199 | Studio | @studio-schema | Cambiar el tipo de relación limpia las relaciones viejas sin corromper registros | Existe: `studio-extended.spec` (STX-07, con gate; un `it.fails`) | 45 s |
| TR0988 | Studio | @studio-schema | Bloquea el borrado de una entidad que tiene registros | Existe: `studio-extended.spec` (STX-08, con gate; un `it.fails`) | 20 s |
| TR1444 | Studio | @studio-schema | Borrar la entidad limpia su menú, sus relaciones y sus traducciones | Existe (con gate) | 40 s |
| TR1436 | Studio | @studio-schema @security | Pestaña de permisos de la entidad | Existe (con gate) | 30 s |
| TR1400 | Studio | @studio-schema | Dependencia entre tracking y snapshot completo | Existe (con gate) | 20 s |
| TR1182 | Workflows | @core | Actualizar un registro dispara una notificación | Existe: `workflows-extended.spec` | 15 s (API) |
| TR1348 | Workflows | @core @security | El workflow se ejecuta con el usuario configurado en "Run As User" | Existe: `workflows-extended.spec` | 15 s (API) |
| TR1281/1282 | Workflows | @studio-schema | Bloquea borrar una entidad que tiene un workflow vinculado, activo o inactivo | Existe en nightly: `workflows.api.spec` (Fase 11A) | 8 s (API) |
| TR1542 | Workflows | @studio-schema | Los nodos Smart Field se ejecutan y el efecto llega al registro | Existe (parcial) en nightly: `workflows.api.spec` (Fase 11B). Falta el formulario (UI) | 6 s (API) |
| TR1518 | Workflows | @core @security | Role Manager con ID inválido y protección contra autobloqueo | Existe (parcial): `workflows-extended.spec`. IDs inválidos, con un `it.fails` (BUG-17). No se prueba quitar al último administrador, por seguridad | 10 s (API) |
| TR1189 | Notifications | @core | Marcar como leída | Existe: `notifications.spec` | 15 s |
| TR1190 | Notifications | @core | Borrar una notificación | Existe | 15 s |
| TR1353 | Notifications | @core | El mensaje referencia el registro y el usuario que actuó (requiere User B) | Existe | 40 s |
| TR1264 | Notifications | @studio-schema (candidato a @core) | Una mención con @ notifica al usuario. Falló en el run manual, pero no se reproduce | Existe en nightly: `entities-user-flows.spec` (Fase 10) | 15 s |
| TR1096 | Profile | @core | Actualizar el perfil y el avatar | Existe: `profile.spec` | 30 s |
| TR1167 | Profile | @core | Los toggles de notificaciones persisten | Existe | 30 s |
| TR1581 | Settings | @core | Las preferencias persisten en el servidor | Existe: `settings.spec` | 30 s |
| TR1584 | Settings | @core | Selector de zona horaria con búsqueda y formato (bajó de `@smoke`) | Existe | 30 s |

**Objetivo `@core`:** ~98 **casos de QA Touch**: 18 de smoke, 66 de esta tabla y 14 de Reports (§4.4), de los cuales unos 50 faltan. El número de **tests de Vitest** es mayor, porque un caso TR suele tener varios `it` (ver §6).

### 4.4 `@reports-critical` y `@reports`

| ID | Módulo | Suite / Tag | Qué valida | Estado actual | Tiempo est. |
|---|---|---|---|---|---|
| API-REP-01 | Reports | @reports-critical | Ejecutar el fixture devuelve 200 con esquema válido | Existe | 1 s |
| API-REP-02 | Reports | @reports-critical | Regresión de **SR-BUG-02**: el usuario Own con LEFT `@2`/`@3` ve sus 2 filas, y las copias no muestran el nombre ni el id de un registro ajeno | Existe | 1 s |
| API-REP-03 | Reports | @reports-critical | El usuario Own sin joins ve solo sus registros, también en el CSV | Existe | 1 s |
| API-REP-04 | Reports | @reports-critical | LEFT frente a INNER: LEFT devuelve todas las filas base, INNER solo las que tienen coincidencia | Existe | 1 s |
| API-REP-05 | Reports | @reports-critical | Las copias de la misma entidad (`@2` father, `@3` mother) se resuelven por separado | Existe | < 1 s |
| API-REP-06 | Reports | @reports-critical | TR1234/1358: join de dos niveles con `alias2` (abuelo) | Existe (parcial): **falta M:M**, el fixture no tiene esa relación | < 1 s |
| API-REP-07 | Reports | @reports-critical | TR1022: excluye los registros con soft delete | Existe | 1 s |
| API-REP-08 | Reports | @reports-critical | 8 operadores con tabla de datos: contains, doesNotContain, between, null, notNull, <, >=, in (TR1020/1042/1025/1032/1033/1110/1340) | Existe | 4 s |
| API-REP-09 | Reports | @reports-critical | **SR-BUG-11**: un operador no soportado o reglas mal combinadas dan 400 (corregido). Un campo inexistente, sumar sin agrupar o sumar un texto devuelven 422 con el error crudo de PostgreSQL | Existe: 1 pasa y 3 `it.fails` | 3 s |
| API-REP-10 | Reports | @reports-critical | TR1227/1228: sum, avg, min, max, count y agrupación; sin agrupar o sobre texto da 4xx | Existe | 2 s |
| API-REP-11 | Reports | @reports-critical | TR1350/1351: con User como base, `password` no se puede leer, filtrar, agregar ni unir | Existe (User) | 2 s |
| API-REP-12 | Reports | @reports-critical | TR1362: un reporte asignado a dos roles del usuario aparece una sola vez en el listado | Existe | 1 s |
| API-REP-13 | Reports | @reports-critical | Sin permiso de Custom queries: listar, leer, ejecutar y exportar dan 403 | Existe | 1 s |
| API-REP-14 | Reports | @reports-critical | TR1323: el valor enviado en una variable filtra, y cambiarlo cambia el resultado | Existe (parcial): Today y primer y último día del mes (TR1319–1321) los resuelve el frontend y se prueban por E2E en `reports-extended.spec` (RPX-07) | 1 s |
| R-SMK-01 | Reports | @smoke @reports-critical | Abrir y ejecutar el reporte del fixture por UI | **Falta** | 20 s |
| TR1504/1505/1508 | Reports | @core @reports-critical | Crear un reporte con variables y los 6 tipos de sección | Existe: `reports.spec` (solo qaregression) | 90 s |
| TR1196 | Reports | @core @reports-critical | Apply Filters con una variable vuelve a ejecutar el reporte | Existe | 20 s |
| TR1506 | Reports | @core @reports-critical | Borrar, recibir 404 y que desaparezca del listado | Existe | 20 s |
| TR1507/1112 | Reports | @core @reports-critical | Editar el tema y el ícono, y que persistan | Existe (va con el bloque porque es una secuencia con estado) | 40 s |
| QB-01 (TR1225/1358) | Query Builder | @core @reports-critical | Dos LEFT a la misma entidad más un INNER: guardar, recargar y que alias y tipo persistan | **Falta** | 60 s |
| TR1243/1245 | Reports | @core @reports-critical | Descarga del PDF y nombre del archivo | **Falta** | 30 s |
| TR1574/1575 | Reports | @core @reports-critical | El CSV respeta filtros y orden y usa el patrón de nombre | Existe con `@reports`: `reports-extended.spec` (RPX-03) | 30 s |
| TR1576 | Reports | @reports-critical | CSV injection: `= + - @` llegan escapados | Existe (por API) | 3 s |
| TR0929 | Reports | @core | El Home Report se ve en el dashboard | Existe con `@reports`: `reports-extended.spec` (RPX-08) | 20 s |
| TR1162 | Reports | @reports | Duplicar mantiene la integridad de los datos | Existe: `reports-extended.spec` (RPX-01) | 30 s |
| TR1271 | Reports | @reports | Reporte embebido en un registro con variables de contexto | **Falta** | 40 s |
| TR1297/1532 | Reports | @reports | El Editable Card y la edición inline actualizan el registro | **Falta** | 45 s |
| TR1295 | Reports | @reports | Variables de tipo selector | **Falta** | 30 s |
| TR1333 | Reports | @reports | Reporte dentro del menú de una categoría | Existe: `categories.spec` (`@core` por su bloque) | 40 s |

**Implementado el 2026-12-22:** `tests/APIs/reports-critical.spec.ts`, con API-REP-01..14 y TR1576 (25 tests, ~50 s, solo qaregression). Llevan solo `@reports-critical`; los que estaban previstos para `@smoke`, `@core` o `@api-critical` (01–05, 07–09 y 13) quedan como candidatos. No cambia el esquema: usa registros, reportes, un rol y dos usuarios temporales `qa_e2e_rc_*`, y verifica que no queden restos.

**Por confirmar con el dev, sin test:** con 10, 20, 30 y un valor vacío, `count` da 3, pero `avg` da 15 y `min` da 0. Los vacíos cuentan como 0 en unas funciones y en otras no. API-REP-10 excluye los vacíos.

`@reports-critical` reúne 15 casos de API (~50 s) y 6–8 de E2E (~4 min). `@reports` es el resto y va en nightly: `tests/reports/reports-extended.spec.ts` (Fase 9, 2026-12-28), con 8 casos y un `it.fails` (RPX-02b), ~2 min.

---

## 5. Qué dejar en nightly y regresión completa

- **Todos los `it.fails` y la regresión completa.** El resumen de CI los muestra como "expected fail".
- **`@studio-schema`:** crear o borrar entidades y relaciones, el editor de layouts (TR1488–1492, TR1546–1549) y las validaciones de Studio. Solo en qaregression, por el riesgo de BUG-12 y por los cambios de esquema.
- **Workflows ampliado (Fase 7):** ciclo de vida, disparo por alta de registro, validaciones, permisos, editor y duplicado (ver la tabla de Fase 7).
- **Workflows completo:** nodos Schedule, String Template, Advanced Filter, Record Selector, Map y Role Manager (TR1300–1304, TR1366, TR1372–1376, TR1455–1467, TR1514–1517). Ya están TR1302, TR1304, TR1372 y TR1373 (Fase 11A), y TR1374, TR1460, TR1467 y TR1515–1517 (Fase 11B).
- **Reports pesados o visuales:** más de 1M de filas (TR1578), concurrencia y cancelación (TR1577/1579), mapeo de colores (TR1471–1475), arrastrar widgets (TR1512), scroll de dropdowns (TR1133).
- **Paginación, orden y "rows per page"** en Roles, Domains y Users (TR1006–1013, TR1273, TR1031, TR0642, TC1526).
- **Entities ampliado (Fase 6):** paginación, tamaño de página, orden, filtros combinados y campos requeridos (ver la tabla siguiente).
- **UI y accesibilidad:** cobertura de dark mode (TR1482–1484, TR1585), i18n completo (TR1582), alineación (TR1449), lector de pantalla (TR1553).
- **Rendimiento y archivos grandes:** latencia y `limit` enorme, TR1519, TR1589, TR1592 (espera de 5 min).
- **Casos destructivos o con sistema operativo:** Delete All (TR1365), push y permiso nativo (TR1494/1495), el `beforeunload` de TC1600.
- **Manual o fuera de CI:** reset de contraseña por email (TR1562–1565), fuentes de datos externas (TR0570–0573, TR0722), regresión visual (TR1599) y TR0565, que está obsoleto.

### Fase 6: Entities ampliado (2026-12-22)

Archivo: `tests/entities/entities-extended.spec.ts`. Sin tags, así que solo corre en nightly. Usa registros temporales `qa_e2e_ext_*` y no depende de self-relations. Verificado solo en qaregression: 7 pasan y 1 es fallo esperado, en ~110 s.

| ID | Tipo | Qué valida | Estado | Tiempo |
|---|---|---|---|---|
| EXT-PAG-01 | UI | Next, Last, Previous y First recorren el listado sin repetir ni perder registros | Existe | 6 s |
| EXT-PAG-02 | UI | Al cambiar "Rows per page" se conserva la página si sigue existiendo; si no, se vuelve a una válida | Existe (comportamiento actual, por confirmar con producto) | 5 s |
| EXT-SORT-01 | UI | El orden de una columna numérica usa el valor y abarca todas las páginas | Existe | 8 s |
| TR1205 | UI | Filtro, orden, tamaño y página se conservan tras "Cancel" en la edición y al recargar | Existe (parcial: falta la pestaña de relación) | 11 s |
| EXT-FILT-01 | UI | Dos condiciones con And / Or, y quitar un filtro activo | Existe (los grupos siguen en TR1326, §4.3) | 28 s |
| TR0839 | UI | Un campo requerido vacío muestra el error y bloquea "Add" y "Update" | Existe (candidato a `@core`) | 15 s |
| EXT-API-01 | API | Registros: páginas ordenadas y filtradas, página fuera de rango y parámetros inválidos (400 sin SQL) | Existe | 1 s |
| EXT-API-02 | API | `GET /entities/?version=active&limit=1&page=1` devuelve 200 | `it.fails`: BUG-12, punto 3 (hoy 500) | < 1 s |

### Fase 7: Workflows ampliado (2026-12-22)

Archivo: `tests/workflows/workflows-extended.spec.ts`. WF-API-01, 02 y 03 llevan `@core` desde el 2026-12-28 y corren en cada push a `main`; el resto no lleva tag y solo corre en nightly. No cambia el esquema ni depende de self-relations. Usa datos temporales `qa_e2e_wf_*`, y cada workflow activo lleva un filtro por el título de su propio registro para no reaccionar a datos ajenos. Verificado solo en qaregression: 7 pasan y 1 es fallo esperado, en ~75 s.

| ID | Tipo | Qué valida | Estado | Tiempo |
|---|---|---|---|---|
| WF-API-01 | API | Crear, leer, editar y borrar un workflow básico; la definición persiste | Existe (`@core`) | 2 s |
| WF-API-02 | API | "Record Created" (after) actualiza el registro que cumple el filtro; desactivado no se ejecuta | Existe (`@core`) | 5 s |
| WF-API-03 | API | "Record Created" (before) + "Throw Error" impide el alta con el status y el mensaje configurados | Existe (`@core`) | 2 s |
| WF-API-04 | API | 7 definiciones inválidas responden 400, sin errores internos y sin crear nada | Existe | 1 s |
| WF-API-05 | API | Un `type` fuera del enum responde 400 | `it.fails`: BUG-14 (hoy 500) | < 1 s |
| WF-API-06 | API | Un usuario sin roles recibe 403 al leer, crear, editar, duplicar y borrar | Existe | 4 s |
| WF-UI-01 | UI | El editor exige disparador, End Node y nombre; renombrar, activar y filtrar el listado | Existe | 22 s |
| TR1354 | UI | "Duplicate" exige un nombre y crea una copia inactiva con la misma definición | Existe | 11 s |

De los casos de Workflows previstos en `@core` (§4.3), TR1182, TR1348 y TR1518 se añadieron en la Fase 10. TR1281 y TR1542 se añadieron en la Fase 11 (A y B), solo en nightly.

### Fase 8: Studio ampliado (2026-12-28)

Archivo: `tests/studio/studio-extended.spec.ts`. STX-01 a STX-08 (12 tests, 4 `it.fails`), solo con `@studio-schema`. En la Fase 10 se sumaron STX-09 (crear relaciones 1:1, 1:M y M:M) y STX-10 (borrar una relación sin perder registros): 17 tests, 5 `it.fails`.

### Fase 9: Reports ampliado (2026-12-28)

Archivo: `tests/reports/reports-extended.spec.ts`. RPX-01 a RPX-08 (9 tests, un `it.fails`), solo con `@reports`. Ver §4.4.

### Fase 10: integridad por API y limpieza (2026-12-29, en curso)

Bloques P0, P2 y P4. BUG-15, BUG-16 y TR1355 corren en nightly; el resto, en cada push a `main`. Todo se ha verificado solo en qaregression.

| ID | Archivo | Qué valida | Estado |
|---|---|---|---|
| BUG-15 | `APIs/data-integrity.api.spec.ts` | Un `PUT` no sobrescribe otra entidad | 1 control y 2 `it.fails` |
| BUG-16 | `APIs/data-integrity.api.spec.ts` | `active: false` en un rol no afecta a los demás | 1 control y 2 `it.fails` |
| TR1002, TR1026 | `APIs/data-integrity.api.spec.ts` | Dominio inactivo: ni muestra datos ni admite altas | Existe |
| TR1005 | `APIs/data-integrity.api.spec.ts` | Un rol con usuarios no se puede borrar | Existe |
| TR1355 | `APIs/data-integrity.api.spec.ts` | Anonymous solo lee con permiso | Existe |
| TR1401 | `APIs/data-integrity.api.spec.ts` | Revisiones al crear, editar y borrar | Existe |
| TR1182 | `workflows/workflows-extended.spec.ts` | Editar un registro notifica al usuario | Existe |
| TR1348 | `workflows/workflows-extended.spec.ts` | "Run As User" | Existe |
| TR1518 | `workflows/workflows-extended.spec.ts` | Role Manager con ids inexistentes | Existe (parcial) y 1 `it.fails` (BUG-17) |

**Cambios de esquema:** BUG-15, BUG-16 y TR1355 necesitan entidades temporales, así que van con `@studio-schema` y solo corren en nightly. Sobre una entidad real, BUG-16 desactivaría el permiso a todos los roles y TR1355 abriría su lectura a Anonymous. En el push quedan TR1005, TR1401 y TR1002/TR1026, que usan registros temporales de `testEntities().record` en un dominio reservado.

**Limpieza (P4):** se quitaron los `skip` obsoletos TC1450, TC1451 y TC1454, el 404 de login duplicado en `login.spec`, y el 401 tras logout de `dashboard.spec`, que queda en un único test de `critical-endpoints`. `studio.spec` ya no lleva `@core`, porque en el push siempre se omitía.

**Relaciones entre registros (P1, 2026-12-30):** `tests/entities/entities-relations.spec.ts`, 17 tests (5 `it.fails`), solo con `@studio-schema`: no está en `@core` ni en `@relations`. Cada caso hace el flujo en la UI y comprueba por API los dos lados de la relación. Usa tres entidades temporales `qa_e2e_rr_*`, que borra al terminar.

| ID | Qué valida | Estado |
|---|---|---|
| TR0847, TR0848, TR0849 | Alta, edición y alta vacía con dos relaciones M:1 | Existe |
| TR0877 | 1:M: agregar dos hijos existentes desde el padre | Existe y 1 `it.fails` (BUG-18b) |
| TR0891 | 1:1: asignar y reasignar | Existe y 1 `it.fails` (BUG-18a) |
| TR0941 / TR0943, TR0942 | M:M: asociar uno o varios registros y verlos desde los dos lados | Existe y 1 `it.fails` (el listado no tiene columna M:M; por confirmar con producto) |
| TR0944 / TR0945 | M:M: desvincular se refleja en los dos lados | Existe |
| TR0896 | Al editar no se puede reabrir el registro de origen | Existe y 1 `it.fails` ("Edit" no se ve deshabilitado) |
| TR0901 | Al crear no se puede iniciar otra alta de la entidad de origen | Existe |
| TR1470 | Los hijos temporales se descartan al cancelar o salir; con un hijo inválido no queda nada | Existe (UI y API) y 1 `it.fails` (el caso pide guardado parcial y la OpenAPI documenta que se revierte todo; por confirmar con producto) |

**Flujos de usuario (P3, 2026-12-30):** `tests/entities/entities-user-flows.spec.ts`, 7 tests sin `it.fails`, solo con `@studio-schema`. Cubre TR1159 (dos tests), TR1264, TR1414, TR1415, TR1587 y TR1590 con una entidad, un rol y dos usuarios temporales. TR1264 no se reproduce: el menú de "@" solo aparece si el atributo de texto tiene `canReferenceUsers: true` y el usuario tiene "Get" sobre `user`.

### Fases 11A y 11B: Workflows por API (2026-12-30)

Archivo: `tests/APIs/workflows.api.spec.ts`, 19 tests (1 `it.fails`), solo en nightly: 10 de la 11A y 9 de la 11B. Comprueba la respuesta, el historial de la ejecución y los registros. TR1274, TR1281, TR1282 y TR1542 crean entidades temporales y llevan `@studio-schema`; los demás no llevan tag.

| ID | Qué valida | Estado |
|---|---|---|
| TR1274 | Relationship Manager asigna y quita relaciones M:1 y M:M | Existe |
| TR1277 | Map transforma cada elemento y conserva el orden | Existe y 1 `it.fails` (BUG-19) |
| TR1281, TR1282 | No se borra una entidad que usa un workflow, activo o inactivo | Existe |
| TR1302 | Schedule Trigger: UTC por defecto, offset guardado y ejecución a la hora local | Existe (parcial): falta el desplegable y el payload que arma el editor (UI) |
| TR1304 | Schedule Trigger: el backend rechaza menos de 30 s | Existe (parcial): falta el mensaje en línea y el bloqueo del editor (UI) |
| TR1347 | Sin "Run As User" se usan los permisos de quien dispara | Existe |
| TR1372, TR1373 | Advanced Filter con reglas fijas y con entradas, con AND y OR | Existe |
| TR1374 | Advanced Filter con reglas agrupadas | Existe |
| TR1460 | Record Selector devuelve los ids del registro y de la entidad | Existe |
| TR1467 | String Template sustituye todas las variables | Existe |
| TR1485 | User disponible en el selector de los disparadores de registro | Existe (parcial): falta el buscador del selector (UI) |
| TR1486 | Los cuatro disparadores sobre User, sin datos sensibles en el historial | Existe |
| TR1515, TR1516, TR1517 | Role Manager asigna, revoca y reemplaza un rol o una lista | Existe |
| TR1542 | Smart Fields: valor, edición, visibilidad y validez | Existe (parcial): falta que el formulario aplique las acciones (UI) |

---

## 6. Estado de implementación: paso 1 (2026-12-21)

### Tags aplicados a los tests existentes

| Archivo | Bloque o test | Tags |
|---|---|---|
| `APIs/critical-endpoints.api.spec.ts` | Los 6 `describe` P0 | `@api-critical` (y además `@security` en "Requests sin token") |
| | `GET /workflow: paginación…`, `GET /entities: lista…`, `Registro de entidad: POST → … → 404` | `@smoke` |
| `APIs/security-rbac-latency.api.spec.ts` | `OWASP API1/API5 · usuario de mínimo privilegio` | `@api-critical @security` |
| | `OWASP API4 · limit=…` | `@security` |
| | `Performance smoke · latencia…` | sin tag (nightly) |
| `APIs/tenant-isolation-contracts.api.spec.ts` | `Contratos · validación estricta con Zod` | `@api-critical` |
| | `OWASP API1 · aislamiento entre dominios` | `@api-critical @security` |
| `APIs/reports-critical.spec.ts` | `Reports · motor por API` (2026-12-22) | `@reports-critical` |
| `APIs/workflows.api.spec.ts` | `Con entidades temporales` (con gate, Fases 11A y 11B, 2026-12-30); el resto, sin tag | `@studio-schema` (nightly) |
| `APIs/data-integrity.api.spec.ts` | Dos bloques (Fase 10, 2026-12-29) | `@api-critical` en TR1005, TR1401 y TR1002/TR1026; `@studio-schema` (nightly, con gate) en BUG-15, BUG-16 y TR1355 |
| `login.spec.ts` | `Login` | `@core` |
| `dashboard/dashboard.spec.ts` | `TC1424 – Happy Path` | `@core` (la sesión en español queda en nightly) |
| `domains/domains.spec.ts` | `Settings › Domains` | `@core` |
| `entities/entities.spec.ts` | Bloque completo | `@core`; además `@smoke` en TR0857 y `@security` en TR0872 |
| `entities/entities-extended.spec.ts` | Bloque completo (Fase 6, 2026-12-22) | nightly |
| `entities/entities-relations.spec.ts` | Bloque completo (con gate, Fase 10, 2026-12-30) | `@studio-schema` (nightly) |
| `entities/entities-user-flows.spec.ts` | Bloque completo (con gate, Fase 10, 2026-12-30) | `@studio-schema` (nightly) |
| `workflows/workflows-extended.spec.ts` | WF-API-01, 02 y 03 (2026-12-28) y TR1182, TR1348 y TR1518 (2026-12-29), en cada `it` | `@core`; además `@security` en TR1348 y TR1518 |
| | El resto de los 2 bloques (Fase 7, 2026-12-22) | nightly |
| `categories/categories.spec.ts` | Los 2 bloques | `@core`; además `@security` en TR1102 |
| `notifications/notifications.spec.ts` | TC1186, TC1187/1188, TC1189, TC1190 | `@core` |
| | TC1353 (bloque User B) | `@core` |
| `profile/profile.spec.ts` | Bloque completo (usuario temporal con estado) | `@core` |
| `reports/reports.spec.ts` | `Settings › Reports (Report Builder)` | `@core @reports-critical` |
| `reports/reports-extended.spec.ts` | Bloque completo (Fase 9, 2026-12-28) | `@reports` (nightly) |
| `roles/role-assignments.spec.ts` | `Select Users` y `CRUD por UI` | `@core` (Select Domains y Select Categories quedan en nightly) |
| `roles/roles.spec.ts` | TC1499 Listado y TC1600 | `@core` |
| | TC1502 y TC1503 | `@core @security` |
| | TC1499 mockup, TC1500 y TC1501 | nightly |
| `settings/settings.spec.ts` | TC1581 y TC1584 | `@core`; se quitó `@smoke` del test de formato de TC1584 |
| `studio/studio.spec.ts` | Bloque completo (con gate) | `@studio-schema` (nightly; `@core` se quitó el 2026-12-29); además `@relations` en la relación M:1 y `@security` en los permisos parciales |
| `studio/studio-extended.spec.ts` | Bloque completo (con gate, Fase 8, 2026-12-28) | `@studio-schema` (nightly) |
| `users/users.spec.ts` | TC1527, TC1528 y Ciclo de vida | `@core` |
| | TR0977 | `@core @security` |
| | TC1525 | `@security` (además del `@core` heredado) |
| | TC1526 (paginación) | nightly |

**Control:** ningún `it.fails` lleva `@smoke`. Se verificó con `vitest list` cruzando cada test con su línea en el código.

### Scripts (`package.json`)

| Script | Comando |
|---|---|
| `test:smoke` (ya existía) | `vitest run -t "@smoke"` |
| `test:core` | `vitest run --no-file-parallelism -t "@smoke\|@core"` |
| `test:api-critical` | `vitest run tests/APIs -t "@api-critical"` |
| `test:reports-critical` | `vitest run --no-file-parallelism -t "@reports-critical"` |
| `test:relations` | `vitest run --no-file-parallelism -t "@relations"` |
| `test:security` | `vitest run --no-file-parallelism -t "@security"` |
| `test:studio-schema` | `vitest run --no-file-parallelism -t "@studio-schema"` |
| `test:nightly` | `vitest run --no-file-parallelism` |

### Conexión en CI (`.github/workflows/qa-suite.yml`)

| Disparador | `SUITE_MODE` | Paso API | Paso E2E | `DATASCEND_ALLOW_SCHEMA_CHANGES` |
|---|---|---|---|---|
| Manual (`suite_mode=smoke`) | `smoke` | `test:smoke:api` | `test:smoke:e2e` | `false` |
| Manual (`suite_mode=api-critical`) | `api-critical` | `test:api-critical` | se omite | `false` |
| `push` a `main` o manual (`core`, el valor por defecto) | `core` | `test:api-critical` | `test:core` | `false` |
| Manual (`suite_mode=reports-critical`) | `reports-critical` | `test:reports-critical` (`--passWithNoTests`) | `test:reports-critical` | `false` |
| `schedule` (02:00 CR) o manual (`nightly`) | `nightly` | `test:nightly` | `test:nightly` | **`true`**: `@studio-schema` corre, pero solo contra qaregression |

- Los `it.fails` no bloquean: pasan mientras el defecto siga presente y el resumen los cuenta como "Expected fail".
- Ninguno lleva `@smoke`.
- En `nightly`, `studio.spec` y `studio-extended.spec` crean y borran entidades. Por BUG-12, cada alta puede tardar unos 125 s (el `524`).

#### Qué corre un push a `main`

| | API | E2E | Total | `it.fails` |
|---|---|---|---|---|
| Local: `npm run test:core` | 8 (`@smoke`) | 138 | **146** | 3 |
| CI: push a `main` | 98 (`@api-critical`) | 138 | **236** | 12 |

Los 8 tests de API de `test:core` también llevan `@api-critical`, así que el push incluye todo lo de `test:core` más 90 tests de API. Para reproducir en local la misma selección que un push:

```bash
npm run test:api-critical
npm run test:core -- --exclude "tests/APIs/**"
```

- Son tests seleccionados, no ejecutados. TC1353 (notifications) se omite sin las credenciales de User B.
- `reports-critical.spec.ts` (25) no corre en el push: solo lleva `@reports-critical`. En CI corre en `nightly` y en el modo manual `reports-critical`.

### Fixture de Reports (`Exploratory/reports-fixture/`)

- `setup.mjs` es idempotente y está fijo a qaregression.
- **Completo desde el 2026-12-22**, cuando se desplegaron las self-relations en qaregression. Es estable: no se borra entre corridas.
- Contiene:
  - la entidad `QA Report Person` (`77d4bbff-23bd-4ebf-85f5-24ccc4937525`), con `name` requerido y las relaciones `father` y `mother` (M:1, Hierarchy);
  - el rol `QA Report OwnOnly` (Get Own y Create sobre la entidad, y Get sobre Custom queries);
  - el usuario OwnOnly, con credenciales en `.env` como `QA_OWN_EMAIL` y `QA_OWN_PASS`;
  - el reporte `QA Report Fixture` (LEFT `@2` father, LEFT `@3` mother).
- Para recrearlo: `DATASCEND_ALLOW_SCHEMA_CHANGES=true node Exploratory/reports-fixture/setup.mjs`. Sin esa variable, el script se detiene antes de cambiar el esquema.
- `reports-critical.spec.ts` no usa el usuario OwnOnly, sino usuarios temporales con el rol del fixture. Así corre en CI sin secretos nuevos.

### Conteo por tag (tests de Vitest existentes, 2026-12-30)

**Total: 429 tests** en 25 archivos (157 de API y 272 de E2E), con 37 `it.fails`. Un test puede llevar varios tags, así que las filas no se suman.

| Tag | Tests | API | E2E | `it.fails` |
|---|---|---|---|---|
| `@smoke` | 18 | 8 | 10 | 0 |
| `@core` (incluye smoke) | 146 | 8 | 138 | 3 |
| `@api-critical` | 98 | 98 | 0 | 9 |
| `@reports-critical` | 33 | 25 | 8 | 3 |
| `@reports` (solo nightly) | 9 | 0 | 9 | 1 |
| `@relations` | 1 | 0 | 1 | 0 |
| `@security` | 74 | 43 | 31 | 8 |
| `@studio-schema` | 61 | 11 | 50 | 14 |
| Sin tag (solo nightly) | 79 | 4 | 75 | 4 |

**Cómo se contó:** con la recolección real de Vitest (`npx vitest list --staticParse=false`) para qaregression, que registra los tests sin ejecutarlos. Por defecto, `vitest list` analiza el código sin ejecutarlo y cuenta cada `it.each` como un solo test, por lo que da menos. El total incluye los omitidos (`skip`, `todo` y bloques con `skipIf`): al ejecutarse, cada bloque corre solo si se cumple su gate, es decir, el fixture del ambiente, `DATASCEND_ALLOW_SCHEMA_CHANGES` o las credenciales de User B.

**Advertencia sobre `@core`:** sus 138 tests de E2E son ~51 % del E2E actual (272). Esto pasa porque las secuencias con estado se etiquetaron completas. Para acercarse al objetivo de ≤ 20 min, en el paso 2 se puede:
- Partir `@core` en 2 jobs, con cuentas separadas (prerrequisito 2).
- Bajar a nightly los bloques de menor riesgo dentro de `@core`: TC1528 (filtro), el listado y las validaciones de Categories, y TC1186.

---

## 7. Prerrequisitos para escalar

1. **Fixture de Reports por ambiente**, con la entidad `QA Report Person` y sus self-relations, el usuario `OwnOnly` y el reporte base con LEFT `@2`/`@3`. Listo en qaregression (2026-12-22). Falta en QA2 y QA3, donde los casos de API de `@reports-critical` se omiten.
2. **Una cuenta de QA por job** (smoke, core-A, core-B). Así se puede paralelizar y bajar `@core` de ~20 a ~12 min. Hoy todo va en serie por la cuenta compartida (`fileParallelism: false`).
3. **Smoke E2E en un solo archivo**, con un navegador y un login, para no pagar 7 arranques de Chrome con su login (~2–3 min).
4. **Renombrar los hallazgos exploratorios a `SR-BUG-*`** (§0), para no confundirlos con los `BUG-*` de `BACKEND_BUGS_REPORT.md`.
