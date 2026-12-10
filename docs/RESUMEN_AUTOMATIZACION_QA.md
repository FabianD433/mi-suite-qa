# Automatización QA de DatAscend: resumen ejecutivo

**Repositorio:** `mi-suite-qa` · **Corte:** 2026-12-10 (commit `0e0eea4`) · **Ambientes:** QA2 (por defecto) y QA3

> **Método:** inventario obtenido con el colector de Vitest (`vitest/node`, sin ejecutar casos) y revisión del código. Los `it.each` / `describe.each` se expandieron a mano con el tamaño de sus tablas. Los totales de API coinciden con el último resultado documentado de la suite crítica: 69 casos, de los cuales 54 validan el comportamiento correcto y 15 son `it.fails`.

---

## 1. Resumen ejecutivo

- **245 tests automatizados** en **9 archivos `.spec.ts`**: **103 de API** y **142 E2E de UI**.
- **235 se ejecutan en cada corrida**: 212 validan el comportamiento correcto y 23 son `it.fails`, es decir, defectos conocidos que siguen presentes. Hay 7 omitidos (`skip`) y 3 pendientes de verificación manual (`todo`).
- **34 de los 34 casos vigentes de QA Touch** están automatizados (100 %) en 5 módulos: Dashboard, Notifications, Settings, Users y Roles. Otros 3 casos de Users son obsoletos y están marcados como `skip`.
- **Pack `@smoke` de 15 casos** (5 de API y 10 E2E) para verificar rápido después de un deploy.
- **Pipeline en GitHub Actions:** corre en cada push a `main`, cada noche a las 02:00 (Costa Rica) y bajo demanda, con selector **QA2/QA3** y **full/smoke**. Publica un resumen ejecutivo automático en cada corrida.
- **Valor ya entregado:** **más de 35 defectos documentados**. **6 hallazgos son de severidad Alta**, entre ellos exposición de SQL y del hash de contraseñas en respuestas de la API, e IDs de registro no únicos. Además, 23 casos `it.fails` vigilan de forma continua los defectos conocidos.

---

## 2. Tabla resumen por módulo

| Módulo | Archivos | Tests | Activos ✅ | `it.fails` ⚠️ | `skip` | `todo` | `@smoke` | Casos QA Touch | Cobertura QA Touch |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|
| **APIs** (backend) | 3 | 103 | 84 | 19 | 0 | 0 | 5 | n/a (inventario OpenAPI) | P0 completo* |
| **Dashboard** (Logout) | 1 | 9 | 9 | 0 | 0 | 0 | 1 | 1 | 1/1 · **100 %** |
| **Login** (raíz `tests/`) | 1 | 3 | 3 | 0 | 0 | 0 | 1 | n/a | n/a |
| **Notifications** | 1 | 28 | 22 | 1 | 3 | 2 | 1 | 12 | 12/12 · **100 %** |
| **Roles** | 1 | 36 | 36 | 0 | 0 | 0 | 1 | 6 | 6/6 · **100 %** |
| **Settings** (Profile Preferences) | 1 | 32 | 27 | 3 | 1 | 1 | 1 | 7 | 7/7 · **100 %** |
| **Users** | 1 | 34 | 31 | 0 | 3 | 0 | 5 | 11 (8 vigentes) | 8/8 · **100 %** |
| **Total** | **9** | **245** | **212** | **23** | **7** | **3** | **15** | **37 exportados / 34 vigentes** | **34/34 · 100 %** |

\* Cubre los bloques P0 del inventario de endpoints críticos (`tests/APIs/API_CRITICAL_ENDPOINTS.md`): autenticación, perfil y permisos, paginación y filtros, rechazo sin token, datos inválidos y CRUD temporal. Ese inventario cubre 102 de las 242 operaciones de la spec OpenAPI.

**Leyenda:**
- **Activos:** validan el comportamiento correcto.
- **`it.fails`:** defectos conocidos. El caso pasa mientras el defecto exista y se pone en rojo cuando el equipo lo corrige; esa es la señal para quitar el `.fails`.
- **`skip`:** casos condicionales u obsoletos.
- **`todo`:** verificación manual, por ejemplo prompts nativos del sistema operativo.

### Tiempos de ejecución

| Modo | Alcance | Tiempo | Origen del dato |
|---|---|---|---|
| **`@smoke`** | 15 casos (5 de API + 10 E2E) | **≈ 3–5 min** | Estimado. Domina el arranque de Chrome y el login de cada archivo E2E. |
| **Regresión completa: API** | 103 casos | **≈ 1 min** | README: ~30–40 s solo para la suite crítica. |
| **Regresión completa: E2E** | 142 casos, en serie | **≈ 12–16 min** | ~11 min registrados en el workflow antes de incorporar Roles. El bloque TC1600 de Roles tardó ~60 s en local. |
| **Regresión completa total** | 245 casos | **≈ 13–17 min** | Estimado. El valor real lo publica el resumen de cada corrida en GitHub Actions. |

> Recomendación: tomar los tiempos reales de las próximas corridas nocturnas desde el `GITHUB_STEP_SUMMARY`, que mide la duración de cada suite con reloj de pared.

---

## 3. Inventario detallado por módulo

### 3.1 APIs (`tests/APIs/`): 3 archivos · 103 tests (84 activos + 19 `it.fails`)

| Archivo | Tests | Activos | `it.fails` | `@smoke` |
|---|---:|---:|---:|---:|
| `critical-endpoints.api.spec.ts` | 69 | 54 | 15 | 2 |
| `security-rbac-latency.api.spec.ts` | 16 | 14 | 2 | 1 |
| `tenant-isolation-contracts.api.spec.ts` | 18 | 16 | 2 | 2 |

**Qué valida:**
- **Autenticación P0:** login, refresh con rotación de tokens, logout con revocación, cookie `HttpOnly; Secure`, credenciales incompletas o erróneas y JSON malformado.
- **Perfil y permisos:** `/users/me` sin campos sensibles, coherencia entre roles y permisos, 404 para UUID inexistentes.
- **Paginación y filtros:** páginas sin solapamiento, página fuera de rango, operadores `eq`, orden asc/desc y filtros `type`/`read`.
- **Requests sin token (negativos):** 9 GET protegidos × 2 variantes (sin header y con Bearer malformado), más token revocado; todos deben responder 401/403 sin datos ni 5xx.
- **Validación de datos inválidos:** 400/422 controlados, sin SQL ni stack traces.
- **CRUD temporal:** Role, API key y registro de entidad (`POST → GET → PUT/PATCH → filtro → DELETE → 404`) sobre recursos `qa_api_*`.
- **RBAC / OWASP API1-API5:** un usuario de mínimo privilegio no puede crear, editar ni borrar usuarios o roles, ni escalar sus propios privilegios (`isAdmin`/`roles` en el body).
- **Aislamiento multi-tenant (IDOR):** el Tenant A no lee, modifica, mueve ni borra registros o usuarios del Tenant B.
- **Contratos estrictos con Zod:** esquemas de users, roles, workflow, notifications y login. Incluye un test que comprueba que el propio esquema rechaza campos sensibles añadidos o tipos cambiados.
- **Rendimiento y consumo de recursos:** latencia base de 4 GET autenticados, y `limit=100000` sin 5xx ni fuga de SQL (OWASP API4).

**`@smoke`:**
- Login válido con tokens y cookie segura.
- `GET /users/me` sin datos sensibles.
- `POST /users` con usuario de mínimo privilegio → 401/403.
- Contrato Zod de `GET /users`.
- IDOR: leer un registro del Tenant B por ID → 403/404.

**Guardas de seguridad de la suite:**
- `PUT`/`PATCH`/`DELETE` solo se envían mediante `mutate()`, que bloquea ids no creados por la propia ejecución y las rutas masivas. Un test verifica esta guarda.

### 3.2 Dashboard (`tests/dashboard/`): 1 archivo · 9 tests

- **QA Touch:** TC1424 (Logout, Happy Path).
- **Qué valida:**
  - Menú de usuario: Profile, Settings, Change Password y Logout.
  - Petición de logout al backend y redirección exacta al login.
  - Borrado de `token`/`refreshToken`.
  - Invalidación del token en el backend (401).
  - Acceso directo a 3 rutas protegidas → redirige al login.
  - El botón "Atrás" no devuelve al dashboard.
  - Flujo completo en español.
- **`@smoke`:** opciones del menú de usuario.

### 3.3 Login (`tests/login.spec.ts`): 1 archivo · 3 tests

- **Qué valida:**
  - Login válido → dashboard.
  - Usuario inexistente → permanece en `/auth/login`.
  - La API responde 404 para un usuario inexistente. Este caso documenta un riesgo de enumeración de usuarios.
- **`@smoke`:** login con credenciales válidas.

### 3.4 Notifications (`tests/notifications/`): 1 archivo · 28 tests (22 activos, 1 `it.fails`, 3 `skip`, 2 `todo`)

- **QA Touch:** TC1186, TC1187, TC1188, TC1189, TC1190, TC1191, TC1192, TC1353, TC1365, TC1431, TC1494, TC1495.
- **Qué valida:**
  - Visibilidad y accesibilidad de la campana.
  - Apertura y cierre del drawer.
  - Coherencia exacta de la UI con `GET /notifications`: orden, texto, tipo y estado.
  - Scroll con carga paginada.
  - Mensajes sin HTML crudo y truncado con tooltip.
  - Dismiss, Delete, Dismiss All y Delete All con confirmación.
  - Permiso nativo del navegador y suscripción Push (clave VAPID, Service Worker `/sw.js` y `PushManager`).
- **Estrategia segura:** por defecto, las acciones destructivas se **interceptan** y no se envían al backend. Con `NOTIFICATIONS_DESTRUCTIVE=true` se ejecutan contra el backend real.
- **Condicionales:**
  - TC1353 y TC1431 (flujo entre User A y User B) requieren los secrets de User B.
  - La verificación de borrado permanente tras recargar solo corre en modo destructivo.
- **`todo`:** prompt nativo del sistema operativo y push recibido en el sistema operativo; se verifican a mano.
- **`@smoke`:** TC1187, apertura del drawer con su título y controles.

### 3.5 Roles (`tests/roles/`): 1 archivo · 36 tests (36 activos)

- **QA Touch:** TC1499, TC1500, TC1501, TC1502, TC1503, TC1600.
- **Qué valida:**
  - Listado de roles (solo lectura).
  - Workspace de permisos fiel al mockup: secciones colapsables, 7 columnas de acción y footer.
  - Búsqueda en tiempo real en todas las secciones, incluido el caso sin resultados.
  - Filtro Type: System, Internal y External.
  - Acciones globales: Grant System Access, Remove All Permissions y Full Data Access.
  - Assign All y Revoke All por sección.
  - Save en **una sola petición**, con toast y verificación del estado persistido por API.
  - Cancel revierte al último estado guardado.
  - Guardia de cambios sin guardar (TC1600): modal Stay/Leave, `beforeunload` nativo, y navegación libre después de guardar.
- **Aislamiento de datos:**
  - Cada bloque trabaja sobre un rol temporal `qa_e2e_role_*` que crea y borra por sí mismo.
  - Al terminar, la suite compara una foto de los roles del sistema tomada al inicio. Si alguno cambió, la suite falla.
- **`@smoke`:** TC1499, listado de roles.

### 3.6 Settings · Profile Preferences (`tests/settings/`): 1 archivo · 32 tests (27 activos, 3 `it.fails`, 1 `skip`, 1 `todo`)

- **QA Touch:** TC1580, TC1581, TC1582, TC1583, TC1584, TC1585, TC1586.
- **Qué valida:**
  - Antes del login, la app sigue el idioma del navegador y el tema del sistema operativo.
  - Persistencia en servidor de idioma, zona horaria y tema: sobrevive al borrado de cookies y localStorage y se ve igual en otra sesión.
  - Cambio de idioma en toda la app sin recargar.
  - Zona horaria: la pantalla muestra la hora del dispositivo y el perfil guarda la zona elegida.
  - Buscador de zonas horarias: 9 búsquedas y formato `IANA/Zona (UTC±HH:MM)`.
  - Dark Mode en 4 vistas, dropdowns y drawers.
  - Actualización dinámica sin perder el filtro activo ni el drawer abierto.
- **Condicional:** valores por defecto de un usuario nuevo (TC1580); requiere los secrets `DATASCEND_NEW_USER_*`.
- **`todo`:** ejecución en el backend de un ítem programado con la zona Asia/Tokyo.
- **`@smoke`:** TC1584, formato de todas las zonas horarias.

### 3.7 Users (`tests/users/`): 1 archivo · 34 tests (31 activos, 3 `skip` obsoletos)

- **QA Touch:**
  - Vigentes: TC1452, TC1453, TC1523, TC1524, TC1525, TC1526, TC1527, TC1528.
  - Obsoletos (`skip`): TC1450, TC1451, TC1454.
- **Qué valida:**
  - Pantalla Users: título, columnas, menú ⋮ y paginación.
  - Filtro por Email: Equals y Like, y limpieza del filtro.
  - Paginación con datos sembrados.
  - Creación de usuario en vista única.
  - Edición con las pestañas Roles y Domains.
  - Edición por otro usuario: conserva la contraseña y el usuario recibe una notificación.
  - Inactivación segura: el usuario inactivo no puede iniciar sesión y sus registros conservan el Owner.
  - Reactivación, también en español.
  - Borrado permanente con y sin reasignación de registros.
- **Limpieza:** usuarios `qa-users-*` y registros temporales, borrados al final y con un barrido de restos.
- **`@smoke` (5):**
  - Settings → `/settings/users`.
  - Elementos de la pantalla Users.
  - Lista sin filtros.
  - Filtro Email "Equals to".
  - Formulario "Add User".

---

## 4. Arquitectura y capacidades de la suite

| Capacidad | Implementación |
|---|---|
| **Stack** | TypeScript 7 + Vitest 5 + **Vibium**, que controla Chrome for Testing y captura diálogos nativos como `beforeunload`. API con `fetch` nativo, sin navegador. |
| **Page Object Model** | 9 Page Objects en `tests/support/pages/`: `LoginPage`, `AppShell`, `ConfirmModal`, `FilterDrawer`, `TreeSelect`, `UsersListPage`, `UserFormPage`, `NotificationsDrawer` y `RolesPage`. |
| **Contratos estrictos** | Esquemas **Zod** en `tests/APIs/schemas/api.schemas.ts`. Detectan campos sensibles añadidos, tipos cambiados e inconsistencias de contrato. |
| **Sesiones y SPA** | `tests/support/session.ts` y `datascend.ts` gestionan el login con sesión reutilizable. Detectan recargas espontáneas de la SPA con una marca en `window`, reintentan la navegación y renuevan el token si deja de ser válido (mitigación de BUG-05). |
| **Observabilidad en el navegador** | Init scripts registran las peticiones `/api/` y todos los toasts, incluso los que se cierran solos. Así las aserciones verifican la red y la UI a la vez. |
| **Limpieza automática de datos** | Prefijos `qa_api_*`, `qa_e2e_role_*` y `qa-users-*`. Se borran en `finally`/`afterAll`, con barrido de restos. Roles además compara una foto de los datos preexistentes. |
| **Defectos como pruebas vivas** | `it.fails` mantiene la suite en verde mientras el defecto exista y avisa automáticamente cuando se corrige. |
| **CI/CD (GitHub Actions)** | `qa-suite.yml` corre en cada push a `main`, cada noche a las 08:00 UTC (02:00 Costa Rica) y con `workflow_dispatch`, con selector **QA2/QA3** y modo **full/smoke**. Pasos: typecheck, smoke test de Chrome, suite de API y suite E2E en serie. Publica el reporte HTML y capturas de los fallos como artifact (14 días). La concurrencia está limitada por ambiente para no compartir la cuenta. |
| **Resumen ejecutivo automático** | Un reporter propio (`ci-results-reporter.ts`) genera el JSON y la corrida publica en `GITHUB_STEP_SUMMARY` una tabla de Passed, Failed, Expected fail y Skipped, con duración real, ambiente y fallos inesperados. |

---

## 5. Hallazgos y defectos detectados en DatAscend

### 5.1 Severidad Alta

| ID | Área | Defecto | Detectado por |
|---|---|---|---|
| BUG-01 (a–d) | API | Errores 500 que **exponen SQL crudo de PostgreSQL**: esquema, tablas y consultas (CWE-209). | Suite de API (`it.fails`) |
| BUG-02 (a–c) | API | **Falta de Auth Guard:** `TypeError` → 500 en lugar de 401 en `/users/me`, `/users/profile` y `/refresh`. | Suite de API (`it.fails`) |
| BUG-08 | API | `GET /domains/{id}/users` devuelve el **hash bcrypt de la contraseña** (OWASP API3, CWE-200). | Contratos / multi-tenant |
| BUG-05 | API | Login devuelve de forma **intermitente tokens inutilizables**. Afecta a cualquier cliente con varias sesiones. | Suite de API |
| D1 | External Entities (MySQL) | Una PK compuesta con FK genera **IDs no únicos**: View y Edit abren **otro registro**. | Exploratorio con Vibium |
| D2 | External Entities (MySQL) | Un emoji en un campo de texto → 500 que **muestra SQL en la UI**. | Exploratorio con Vibium |

### 5.2 Severidad Media

| ID | Área | Defecto |
|---|---|---|
| BUG-03 | API | Un tipo inválido en `POST /entities/{e}` provoca un error de serialización circular → 500. |
| BUG-04a/b | API | Códigos HTTP incorrectos: email inválido → 401 en vez de 400; api-keys sin token → 400 en vez de 401. |
| BUG-06 | API | `/users/me` responde 500 bajo concurrencia. |
| BUG-07 | API | Paginación sin tope de `limit` (OWASP API4): permite descargar tablas completas. |
| N2 / TC1771 | External Entities | El editor de layouts abre con el canvas vacío en lugar del layout por defecto. TC1771 falla por esto. |
| N4 | External Entities | No se puede dejar vacío el "Default sorting attribute" aunque la importación lo deja nulo; bloquea guardar. |
| TC1584 | Settings · Profile | El buscador de zonas horarias no encuentra nombres legibles como "Costa Rica" o "New York". |
| TC1582 | Settings · Profile | Etiquetas de tema, menú y paginador siguen en inglés con la app en español. |
| TC1502 | Roles | "Grant System Access" activa también los permisos de entidades internas y externas, no solo los de sistema. Diverge del caso; hay que confirmarlo con Producto por su impacto en permisos. |

### 5.3 Severidad Baja (resumen)

- **API:**
  - BUG-04c/d: logout sin token → 204; workflow inexistente → 200.
  - BUG-09: `recordsTotal` inconsistente en `/notifications`.
  - El JWT incluye una IP interna de la red de contenedores.
- **External Entities:** N3, N5, N6, N7, D3, D4 y D6. Son problemas de etiquetas, mensajes engañosos, falta de confirmación al cancelar y títulos técnicos.
- **Roles:**
  - Toast con errata: "Succesfully updated permissions."
  - La búsqueda compara solo por prefijo.
  - Las secciones del Configurator difieren del mockup.
- **Notifications:** el estado vacío no muestra la ilustración esperada.

**Total documentado:**
- **API:** 7 grupos de defectos más 2 hallazgos adicionales (BUG-05 y BUG-06) en `tests/APIs/BACKEND_BUGS_REPORT.md`, con 19 casos `it.fails`.
- **Exploratorio de Entities:** 11 hallazgos (TC1771–TC1779), en `Exploratory/Reports/testcase_report_09-12-26.md`.
- **UI:** 3 defectos vigilados con 4 casos `it.fails` en Settings y Notifications, más las divergencias de Roles.

---

## 6. Riesgos y próximos pasos recomendados

1. **Automatizar los hallazgos del exploratorio de Entities:**
   - Unicidad de IDs (D1) y Unicode/utf8mb4 (D2). Son tests de API rápidos y de alto valor.
   - TC1773, TC1774 y TC1775 como candidatos E2E de solo lectura para `@smoke`.
2. **Configurar los secrets opcionales** (`DATASCEND_USER_B_*`, `DATASCEND_NEW_USER_*`) para que corran en CI los 3 casos condicionales.
3. **Cuenta compartida:** la suite E2E usa una sola cuenta admin por ambiente. Evitar corridas locales mientras corre la de CI. A medio plazo, conviene tener cuentas dedicadas por suite.
4. **BUG-05 (tokens intermitentes)** es la principal fuente de inestabilidad. Está mitigado en la suite, pero corregirlo en el backend reduciría los reintentos.
5. **Medir los tiempos reales** de `@smoke` y de la regresión completa en las próximas corridas y actualizar la sección 2.
6. **Ampliar API al P1** del inventario (49 operaciones: estructura de entidades, layouts, workflows), con revisión de seguridad para `deploy`, `packages/install` y los borrados masivos.
