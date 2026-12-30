# QA Automation Suite - DatAscend (`mi-suite-qa`)

Suite de pruebas automatizadas **API + End-to-End (E2E)** para la plataforma **DatAscend** (`qaregression.datascend.net`), desarrollada en **TypeScript**, **Vitest** y **Vibium (WebDriver BiDi)** bajo arquitectura **Page Object Model (POM)** e integrada con **GitHub Actions**.

---

## 🛠️ Tecnologías y Arquitectura

* **Lenguaje:** TypeScript
* **Test Runner & Reportes:** Vitest (con generación de reportes HTML autocontenidos)
* **Browser Automation (E2E):** Vibium (WebDriver BiDi sobre Chromium/Chrome)
* **Patrón de diseño:** Page Object Model (`tests/support/pages/`) + helpers de sesión y cliente HTTP (`tests/support/`) + capa de pruebas de contratos y seguridad REST (`tests/APIs/`)
* **CI/CD y Control de Versiones:** Git, GitHub y GitHub Actions (`.github/workflows/qa-suite.yml`)

---

## 📋 Requisitos Previos

Asegúrate de contar con lo siguiente instalado en tu entorno local:

* **Node.js** (Versión 18 o superior)
* **npm** (Incluido con Node.js)
* **Git**
* **Google Chrome o Chromium** instalado

---

## 🚀 Instalación y Configuración Inicial

### 1. Clonar el Repositorio
```bash
git clone [https://github.com/FabianD433/mi-suite-qa.git](https://github.com/FabianD433/mi-suite-qa.git)
cd mi-suite-qa
```

### 2. Instalar Dependencias
```bash
npm install
```

### 3. Configurar Variables de Entorno (`.env`)
Crea un archivo `.env` en la raíz del proyecto (al mismo nivel que `package.json`, excluido de Git) y agrega las credenciales de acceso a QA Regression:

```env
DATASCEND_BASE_URL=https://qaregression.datascend.net
DATASCEND_EMAIL=tu_usuario@dominio.com
DATASCEND_PASSWORD=tu_contraseña
# NOTIFICATIONS_DESTRUCTIVE=false # Cambiar a true solo para pruebas destructivas reales
```

> **Nota de seguridad:** Nunca subas el archivo `.env` ni credenciales reales al repositorio. En CI/CD se gestionan mediante **GitHub Repository Secrets** (`DATASCEND_EMAIL` y `DATASCEND_PASSWORD`).

---

## 📊 Current Automation Coverage

**429 tests** (157 de API y 272 de E2E) en 25 archivos, de los cuales **37 son `it.fails`** (defectos conocidos o pendientes de confirmar), al 2026-12-30. Mapeo detallado por TR: [`docs/TEST_SUITES_STRATEGY.md`](docs/TEST_SUITES_STRATEGY.md).

### Suite Overview

| Suite | Trigger | Schema Changes | What's Included |
|---|---|---|---|
| **Light** (`@core` + `@api-critical`) | Cada push a `main` (salvo si solo cambian `.md`) o manual (`core`) | No | **236 tests**, 12 `it.fails`: 98 de API (`@api-critical`) y 138 de E2E (`@core`, incluye `@smoke`) |
| **Nightly** (`@studio-schema` + suite completa) | Diario a las 02:00 (Costa Rica) o manual (`nightly`) | Sí: crea y borra entidades temporales, solo en qaregression | **429 tests**, 37 `it.fails`: todo lo de Light, 61 de `@studio-schema` y el resto de la regresión (Reports ampliado, casos sin tag) |

Un `it.fails` pasa mientras el defecto exista y falla cuando se corrige. El total incluye 7 tests que se omiten si falta su requisito (p. ej. las credenciales de User B) o que están como `todo`.

### Coverage by Module

🌙 = solo Nightly · ◐ = una parte corre en Light y el resto en Nightly · sin marca = todo corre en Light

* **Acceso y sesión:** login, logout y rutas protegidas. `login.spec.ts`, `dashboard.spec.ts` ◐
* **Usuarios y perfil:** ciclo de vida del usuario, inactivación, borrado con reasignación, avatar y preferencias de notificación. `users.spec.ts` ◐, `profile.spec.ts`
* **Roles, dominios y categorías:** permisos, asignaciones y menú lateral según el rol. `roles.spec.ts` ◐, `role-assignments.spec.ts` ◐, `domains.spec.ts`, `categories.spec.ts`
* **Preferencias:** idioma, zona horaria y dark mode. `settings.spec.ts` ◐
* **Notificaciones:** campana, drawer, lectura, borrado y push. `notifications.spec.ts` ◐
* **Entities**
  * Alta, edición y borrado de registros: `entities.spec.ts`
  * Paginación, orden, filtros y campos requeridos: `entities-extended.spec.ts` 🌙
  * Relaciones 1:1, 1:M, M:1 y M:M entre registros: `entities-relations.spec.ts` 🌙 (**BUG-18**)
  * Cambio de owner, menciones, filtros guardados y archivos: `entities-user-flows.spec.ts` 🌙
* **Studio**
  * Entidad de principio a fin (atributos, traducciones, permisos y borrado): `studio.spec.ts` 🌙
  * Validaciones, layouts y crear, cambiar o borrar relaciones: `studio-extended.spec.ts` 🌙 (**BUG-18**)
* **Reports**
  * Crear, ejecutar, editar y borrar reportes con variables y los 6 tipos de sección: `reports.spec.ts`
  * Motor por API (joins, operadores, agregaciones, permisos y CSV): `reports-critical.spec.ts` 🌙 (también manual, `reports-critical`)
  * Duplicado, orden, fechas dinámicas y Home Report: `reports-extended.spec.ts` 🌙
* **Workflows**
  * Ciclo de vida, disparadores, "Run As User", Role Manager y editor: `workflows-extended.spec.ts` ◐ (**BUG-17**)
  * Nodos por API (Map, Advanced Filter, Relationship y Role Manager, Record Selector, String Template, Schedule Trigger y Smart Fields), disparadores sobre usuarios, permisos y borrado de entidades vinculadas: `workflows.api.spec.ts` 🌙 (**BUG-19**)
* **API: contratos, seguridad e integridad**
  * Autenticación, validación y CRUD de endpoints críticos: `critical-endpoints.api.spec.ts`
  * Contratos y aislamiento entre dominios: `tenant-isolation-contracts.api.spec.ts`
  * Mínimo privilegio, límites de página y latencia: `security-rbac-latency.api.spec.ts` ◐
  * Revisiones, dominios inactivos, roles en uso y acceso Anonymous: `data-integrity.api.spec.ts` ◐ (**BUG-15**, **BUG-16**)

**Bugs clave con `it.fails`** (detalle en [`BACKEND_BUGS_REPORT.md`](tests/APIs/BACKEND_BUGS_REPORT.md)):

| Bug | Qué ocurre | `it.fails` | Corre en |
|---|---|---:|---|
| BUG-15 | `PUT /entities/{id}` puede sobrescribir otra entidad | 2 | Nightly |
| BUG-16 | `active: false` en un rol desactiva el permiso en todos | 2 | Nightly |
| BUG-17 | El nodo Role Manager expone SQL en el error | 1 | Light y Nightly |
| BUG-18 | La clave o la lectura de una relación no coincide con el vínculo guardado | 3 | Nightly |
| BUG-19 | Extract Property de tipo array u object falla sin valor por defecto | 1 | Nightly |

---

## 🧪 Ejecución de Pruebas

### 🔌 Suite de APIs (Contratos, Seguridad y Manejo de Errores)
Ejecuta las pruebas críticas de backend sin abrir navegador (~30–40 segundos):
```bash
npm run test:api
```
*(O directamente con `npx vitest run tests/APIs`)*

### 🟢 Suite E2E Completa (En Serie)
Ejecuta todos los módulos E2E (`login`, `dashboard`, `settings`, `users`, `notifications`) de forma secuencial para evitar colisiones de sesión en QA Regression:
```bash
npx vitest run --exclude "tests/APIs/**" --no-file-parallelism
```

> ⚠️ **Advertencia operativa:** Evita ejecutar la suite E2E en local mientras haya un workflow activo corriendo en GitHub Actions, ya que ambos comparten la misma cuenta administrativa en `qaregression.datascend.net` y pueden pisar preferencias de idioma, tema o datos de prueba en curso.

### 🎯 Suites por tag

| Selección | Tests | `it.fails` |
|---|---:|---:|
| `@smoke` (`npm run test:smoke`) | 18 | 0 |
| `@core`, incluye `@smoke` (`npm run test:core`) | 146 | 3 |
| `@api-critical` (`npm run test:api-critical`) | 98 | 9 |
| `@studio-schema` (`npm run test:studio-schema`) | 61 | 14 |
| Todo (`npm run test:nightly`) | 429 | 37 |

`@studio-schema` necesita `DATASCEND_ALLOW_SCHEMA_CHANGES=true`; sin esa variable, esos tests se omiten.

`npm run test:core` por sí solo **no** equivale a un push: en CI, la parte de API usa `@api-critical`. Para reproducir en local la misma selección:
```bash
npm run test:api-critical
npm run test:core -- --exclude "tests/APIs/**"
```

### 🔍 Ejecutar un Módulo E2E Específico
Si deseas validar únicamente una sección del sistema:

* **Módulo de Usuarios:**
  ```bash
  npx vitest run tests/users/users.spec.ts
  ```
* **Módulo de Settings:**
  ```bash
  npx vitest run tests/settings/settings.spec.ts
  ```
* **Módulo de Notifications:**
  ```bash
  npx vitest run tests/notifications/notifications.spec.ts
  ```
* **Módulo de Dashboard:**
  ```bash
  npx vitest run tests/dashboard/dashboard.spec.ts
  ```
* **Módulo de Login / Auth:**
  ```bash
  npx vitest run tests/login.spec.ts
  ```

### 🖥️ Modo Interfaz Gráfica (Vitest UI)
Abre un dashboard interactivo en el navegador para ver tiempos de ejecución, logs y correr pruebas bajo demanda:
```bash
npx vitest --ui
```
*Nota: Si solicita autenticación en el navegador, copia la URL completa con el token que se despliega en la consola (ej. `http://localhost:51204/__vitest__/?token=...`).*

---

## 📂 Estructura del Proyecto

```text
mi-suite-qa/
├── .github/
│   └── workflows/
│       └── qa-suite.yml              # Pipeline CI/CD (push a main + ejecución nocturna)
├── tests/
│   ├── APIs/                         # Pruebas REST de contratos, auth y seguridad
│   │   ├── critical-endpoints.api.spec.ts
│   │   └── BACKEND_BUGS_REPORT.md    # Reporte técnico de defectos detectados en QA2 y QA Regression
│   ├── dashboard/
│   │   └── dashboard.spec.ts         # Widgets, navegación principal y logout
│   ├── notifications/
│   │   └── notifications.spec.ts     # Drawer de notificaciones, lectura y eliminación
│   ├── settings/
│   │   └── settings.spec.ts          # Preferencias de perfil, i18n, dark mode y timezone
│   ├── users/
│   │   └── users.spec.ts             # CRUD completo de usuarios, filtros, paginación y roles
│   ├── login.spec.ts                 # Flujos de autenticación e inicio de sesión
│   └── support/
│       ├── datascend.ts              # Configuración base, lanzamiento Vibium, esperas y anti-overlay
│       ├── session.ts                # Cliente HTTP api(), loggedInPage y helpers de navegación
│       └── pages/                    # Capa Page Object Model (POM)
│           ├── AppShell.ts           # Cabecera global, menú de usuario, idioma, tema y toasts
│           ├── ConfirmModal.ts       # Modales de confirmación (.modal.show)
│           ├── FilterDrawer.ts       # Panel lateral de filtros dinámicos
│           ├── LoginPage.ts          # Formulario y acciones de autenticación
│           ├── NotificationsDrawer.ts# Campana y panel lateral de notificaciones
│           ├── TreeSelect.ts         # Selectores jerárquicos (.p-treeselect-panel)
│           ├── UserFormPage.ts       # Formulario de creación/edición de usuarios, roles y dominios
│           └── UsersListPage.ts      # Tabla de usuarios, menú contextual (⋮) y paginación
├── .env                              # Variables de entorno locales (ignorado por Git)
├── package.json                      # Dependencias y scripts del proyecto
└── vitest.config.ts                  # Configuración principal de Vitest y reportes HTML
```

---

## ⚙️ CI/CD en GitHub Actions

El workflow `.github/workflows/qa-suite.yml` automatiza la ejecución completa en la nube sobre `ubuntu-latest`:

* **Disparadores:** Automático en cada `push` a `main`, ejecución programada diaria (2:00 AM hora Costa Rica) y ejecución manual (`workflow_dispatch`).
* **Entorno Headless Linux:** Configura automáticamente `VIBIUM_CHROME_ARGS` (`--no-sandbox --disable-setuid-sandbox --disable-dev-shm-usage --window-size=1440,900`) y las dependencias de sistema de Chromium.
* **Evidencia y Reportes:** Al finalizar cada corrida (pase o falle), sube como artifact (`qa-reports`) los reportes HTML autocontenidos de API y E2E junto con capturas de pantalla automáticas ante cualquier fallo, retenidos por 14 días.

---

## 🌐 Flujo de Trabajo Git

1. **Revisar estado de cambios:**
   ```bash
   git status
   ```
2. **Preparar los archivos modificados:**
   ```bash
   git add .
   ```
3. **Crear el commit siguiendo Conventional Commits:**
   ```bash
   git commit -m "feat(e2e): agregar nuevas pruebas automatizadas del módulo X"
   ```
4. **Enviar los cambios a GitHub (dispara el pipeline CI automáticamente):**
   ```bash
   git push origin main
   ```