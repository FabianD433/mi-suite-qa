# DatAscend API — Reporte de defectos de backend (QA2 y QA Regression)

| | |
|---|---|
| **Entorno** | `https://qa2.datascend.net` — API v1.1.0 (OpenAPI 3.0.0). Desde 2026-12-10 también `https://qaregression.datascend.net` (ambiente por defecto de la suite; BUG-10 solo allí) |
| **Fecha** | 2026-11-23 |
| **Detectado por** | Suites `tests/APIs/critical-endpoints.api.spec.ts`, `security-rbac-latency.api.spec.ts` y `tenant-isolation-contracts.api.spec.ts` (Vitest + `fetch` nativo + Zod) y sondeo manual de la API |
| **Usuario de prueba** | Cuenta administradora de QA (`.env` → `DATASCEND_EMAIL`) |
| **Estado en la suite** | Cada caso está marcado con `it.fails` y referencia su BUG-xx. Cuando se corrija el defecto, el caso empezará a fallar: es la señal para quitar el `.fails`. |

## Resumen

| Grupo | Defecto | Severidad | Casos `it.fails` |
|---|---|---|---|
| **1** | Exposición de SQL crudo de PostgreSQL en errores 500 | **Alta** (seguridad, CWE-209) | 4 |
| **2** | `TypeError` no controlado → 500 por falta de Auth Guard | **Alta** | 5 |
| **3** | Error de serialización circular → 500 al crear un registro con tipo inválido | Media | 1 |
| **4** | Códigos HTTP inconsistentes con la spec y con la semántica REST | Media / Baja | 5 |
| **5** | Paginación sin tope de `limit` (OWASP API4, consumo de recursos sin límite) | Media | 2 |
| **6** | Hash bcrypt de `password` expuesto en `GET /domains/{id}/users` (OWASP API3) | **Alta** (seguridad, CWE-200) | 1 |
| **7** | Contrato de respuesta inconsistente (`recordsTotal` en `/notifications`) | Baja | 1 |
| **8** | Aislamiento entre dominios: gestión de usuarios de otro dominio y respuestas engañosas en registros ajenos (OWASP API1, solo QA Regression) | **Alta** (10a) / Media (10b, 10c) | 4 (solo en QA Regression) |
| | **Total** | | **19 en QA2 · 23 en QA Regression** |

Además hay doce hallazgos fuera de los 4 grupos, que afectan la estabilidad de cualquier cliente (ver [Hallazgos adicionales](#hallazgos-adicionales)): BUG-05 (tokens de login inutilizables de forma intermitente), BUG-06 (500 en `/users/me` bajo concurrencia), BUG-11 (500 en `POST /users/login` con logins del mismo usuario en el mismo segundo, con el SQL en el body) y BUG-12 (`POST /entities/` termina en 524 y deja entidades huérfanas sin tabla física que `DELETE /entities/` no puede borrar ; las 3 entidades huérfanas ya no existen desde el 2026-12-17, y el `500` del listado `GET /entities/` sigue, ligado a la paginación `limit`/`page` y no a las huérfanas) y BUG-13 (`DELETE /users-data/{id}?force=true` termina en 524 sin borrar al usuario; **5 usuarios inactivados pendientes de borrado en backend**; no se reproduce desde el 2026-12-17) y BUG-14 (`POST /workflow` responde 500 con un `type` fuera del enum o un `id` que no es UUID), BUG-15 (`PUT /entities/{id}` sobrescribe otra entidad), BUG-16 (`active: false` en un rol desactiva el permiso en todos), BUG-17 (el nodo Role Manager expone SQL), BUG-18 (la clave guardada de una relación no coincide con el vínculo), BUG-19 (Extract Property de tipo array u object falla sin valor por defecto) y BUG-20 (la ejecución de prueba de un workflow hace llamadas externas reales). El 2026-12-17 se aisló el agotamiento del pool de Knex que bloqueó QA Regression (ver [Agotamiento del pool de Knex](#agotamiento-del-pool-de-knex-en-qa-regression--aislamiento-del-2026-12-17)): con el pool limpio no se reprodujo. El estado de las correcciones verificadas ese día está en el [Cierre del 2026-12-17](#cierre-del-2026-12-17--corridas-con-monitor-correcciones-verificadas-y-conclusión).

### Reproducción

```bash
BASE=https://qa2.datascend.net
TOKEN=$(curl -s -X POST "$BASE/api/v1/users/login" -H 'Content-Type: application/json' \
  -d '{"email":"<qa-email>","password":"<qa-password>"}' | jq -r .accessToken)
```

Ninguna reproducción modifica datos preexistentes. BUG-03 crea un registro solo si el defecto se corrige mal; la suite lo borra automáticamente.

---

## Grupo 1 — Exposición de SQL crudo / PostgreSQL en respuestas 500

**Severidad: Alta (seguridad).** Exposición de información, CWE-209 (*Generation of Error Message Containing Sensitive Information*). Cuando un parámetro de entrada no es válido, el backend no lo valida. La excepción de Knex/PostgreSQL se propaga hasta el cliente y se serializa en `message`, con:
- la sentencia SQL completa;
- el esquema (`dasec`), las tablas (`role`, `user`, `workflow`) y las columnas;
- el tipo de dato y la versión implícita del motor.

Esto le da a un atacante el mapa del modelo de datos y le confirma qué entradas llegan sin filtrar a la base. BUG-01b también muestra que `key` se interpola como **identificador de columna**: aunque el valor va parametrizado (`$1`), el nombre de columna no pasa por ninguna lista blanca, y ese es el patrón previo a una inyección SQL por identificador.

| ID | Endpoint | Reproducción | Esperado | Actual |
|---|---|---|---|---|
| BUG-01a ✅ **Corregido 2026-12-17** (QA Regression) | `GET /api/v1/roles/` | `curl -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/roles/?limit=-1&page=0"` | `400` "limit/page inválidos" | `500` — `error: select "dasec"."role".* from "dasec"."role" order by "dasec"."role"."id"::text ASC NULLS FIRST limit $1 offset $2 - LIMIT must not be negative` |
| BUG-01b ✅ **Corregido 2026-12-17** (QA Regression) | `GET /api/v1/users/` | `curl -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/users/?limit=1&page=1&key=qa_api_nonexistent_col&operator=eq&value=x&condition=AND&open_parens=0&close_parens=0"` | `400` "campo de filtro desconocido" | `500` — `error: select count(*) as "count" from "dasec"."user" where ("qa_api_nonexistent_col" = $1) and "dasec"."user"."active"::boolean = $2 - column "qa_api_nonexistent_col" does not exist` |
| BUG-01c ✅ **Corregido 2026-12-17** (QA Regression) | `GET /api/v1/users/{userId}` | `curl -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/users/not-a-uuid"` | `400` (id inválido) o `404` | `500` — `error: select TRUE from "dasec"."user" where "id" = $1 limit $2 - invalid input syntax for type uuid: "not-a-uuid"` |
| BUG-01d ✅ **Corregido 2026-12-17** (QA Regression) | `GET /api/v1/workflow/{id}` | `curl -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/workflow/not-a-uuid"` | `400` o `404` | `500` — `error: select * from "dasec"."workflow" where "id" = $1 limit $2 - invalid input syntax for type uuid: "not-a-uuid"` |

Formato de la respuesta actual:
```json
{ "error": true, "status": 500, "message": "error: select … - <detalle de PostgreSQL>", "errors": ["network.internal_server_error"] }
```

Contraste: `GET /api/v1/roles/not-a-uuid` ya responde `404` limpio, así que el patrón correcto existe en el código pero no se aplica de forma uniforme.

**Recomendación:**
1. Que el handler global de errores **nunca** devuelva `err.message` para errores 5xx. Debe responder un mensaje genérico con un `correlationId` y registrar el detalle solo en los logs.
2. Validar `limit` (entero ≥ 1, con tope máximo), `page` (entero ≥ 1) e ids de ruta (UUID) en la capa de validación del request, antes del repositorio.
3. Contrastar `key` y `sort_field` contra una **lista blanca** de columnas de la entidad, y responder `400` si no están.

**Pruebas:**
- `P0 · Validación de datos inválidos › GET /roles con limit negativo / page 0`
- `› GET /users con columna de filtro inexistente`
- `› GET /users/{id} con id no-UUID`
- `› GET /workflow/{id} con id no-UUID`

---

## Grupo 2 — `TypeError` no controlado → 500 por falta de Auth Guard

**Severidad: Alta.** Estos endpoints asumen que el middleware de autenticación ya pobló el usuario o la sesión, sin un guard que corte la petición con `401` cuando no hay credenciales válidas. El handler intenta leer propiedades de `undefined` y la excepción sale al cliente como 500 junto con el texto del `TypeError`.

Consecuencias:
- **Contrato roto.** Los clientes (frontend, integraciones, MCP) no pueden distinguir entre "sesión expirada, hay que reautenticar" y "fallo del servidor", y el flujo de reautenticación no se dispara.
- **Información interna expuesta.** El mensaje revela nombres de variables minificadas y la estructura del handler.
- **Ruido en monitoreo.** Cada request anónimo cuenta como 5xx en las alertas.

| ID | Endpoint | Reproducción | Esperado | Actual |
|---|---|---|---|---|
| BUG-02a ✅ **Corregido 2026-12-17** (QA Regression) | `GET /api/v1/users/me` | `curl "$BASE/api/v1/users/me"` <br> `curl -H "Authorization: Bearer invalid.token.value" "$BASE/api/v1/users/me"` | `401` | `500` — `TypeError: undefined is not an object (evaluating 'r.id')` |
| BUG-02b ✅ **Corregido 2026-12-17** (QA Regression) | `GET /api/v1/users/profile` | `curl "$BASE/api/v1/users/profile"` <br> `curl -H "Authorization: Bearer invalid.token.value" "$BASE/api/v1/users/profile"` | `401` | `500` — `TypeError: undefined is not an object (evaluating 'e.user.id')` |
| BUG-02c ✅ **Corregido 2026-12-17** (QA Regression) | `POST /api/v1/users/refresh` | `curl -X POST -H "Authorization: Bearer not.a.valid-token" "$BASE/api/v1/users/refresh"` | `401` `refresh.invalid_refresh_token` | `500` — `TypeError: undefined is not an object (evaluating 's.loginInfo')` |

Contraste dentro del mismo endpoint:
- `POST /users/refresh` **sin** header ya responde `401 refresh.invalid_refresh_token`. El fallo ocurre solo cuando el header existe pero el token no decodifica a una sesión.
- Con un token **revocado** (después de un logout), `/users/me` responde `401 login.invalid_token login.reauthenticate`. La rama correcta existe; lo que falta es el caso "token ausente o ilegible".

**Recomendación:** aplicar un guard de autenticación en estas rutas que responda `401` con `{ error: true, message: "login.invalid_token", errors: ["network.unauthorized"] }` antes de llegar al handler, y validar en el handler de refresh que la sesión exista antes de leer `loginInfo`.

**Pruebas:** 5 casos.
- `P0 · Requests sin token son rechazados › sin Authorization › GET /api/v1/users/me`
- `› sin Authorization › GET /api/v1/users/profile`
- `› con Bearer malformado › GET /api/v1/users/me`
- `› con Bearer malformado › GET /api/v1/users/profile`
- `P0 · Autenticación › refresh con un token malformado → 401`

---

## Grupo 3 — Error de serialización circular al crear un registro

**Severidad: Media.** `POST /api/v1/entities/{entity}` no valida el **tipo** de cada valor contra la definición del campo. Un objeto en un campo `string` llega a una capa interna (persistencia, auditoría o revisiones; la entidad tiene `audited`/`revisionTracking`) que hace `JSON.stringify` de una estructura con referencias cíclicas y falla con 500.

| ID | Endpoint | Reproducción | Esperado | Actual |
|---|---|---|---|---|
| BUG-03 | `POST /api/v1/entities/{entity}` | `curl -X POST -H "Authorization: Bearer $TOKEN" -H "domain: <domainId>" -H 'Content-Type: application/json' "$BASE/api/v1/entities/a1d50794-eeea-4e55-9b94-e25f9ed5b3ee?version=active" -d '{"name":{"qa_api":true}}'` (`name` es `string` en la entidad *Sprint*) | `400`/`422` "tipo inválido para `name`" | `500` — `TypeError: JSON.stringify cannot serialize cyclic structures.` |

Contraste: una propiedad **inexistente** (`{"qa_api_unknown_field":"x"}`) sí responde `400 Property [...] does not exists in entity [Sprint]`. Se valida la existencia del campo, pero no su tipo.

**Riesgo adicional:** hay que confirmar que el 500 ocurre **antes** del commit. En las ejecuciones de la suite no quedaron registros huérfanos, pero un fallo después del INSERT dejaría datos sin auditoría.

**Recomendación:** validar el tipo de cada valor contra el `type` del campo (string, number, boolean, date, multivalor) en el controlador de Entities-Data. Responder `400` con el campo y el tipo esperado.

**Prueba:** `P0 · Validación de datos inválidos › POST /entities/{entity} con tipo inválido (objeto en campo string) → 400/422`.

---

## Grupo 4 — Inconsistencia de códigos HTTP

**Severidad: Media (04a, 04b) / Baja (04c, 04d).** Las respuestas no siguen ni la spec OpenAPI publicada ni la semántica estándar. Los clientes deben tratar casos especiales, y las pruebas de contrato no pueden basarse en el código de estado.

| ID | Endpoint | Reproducción | Esperado | Actual | Impacto |
|---|---|---|---|---|---|
| BUG-04a | `POST /api/v1/users/login` | `curl -X POST -H 'Content-Type: application/json' "$BASE/api/v1/users/login" -d '{"email":"not-an-email","password":"x"}'` | `400`/`422`: es un error de validación del payload | `401` `type: "BadRequest"`, `message: "login.bad_email"`, `errors: ["network.bad_request"]` | El propio body dice *BadRequest* con status 401. El frontend lo confunde con credenciales erróneas y el rate-limit de fallos de autenticación cuenta errores de formato. |
| BUG-04b ✅ **Corregido 2026-12-17** (QA Regression) | `GET /api/v1/users/profile/api-keys` | `curl "$BASE/api/v1/users/profile/api-keys"` <br> `curl -H "Authorization: Bearer invalid.token.value" "$BASE/api/v1/users/profile/api-keys"` | `401` (la spec lo documenta) | `400` "User authentication required." `errors: ["network.bad_request"]` | Un cliente no dispara la reautenticación: un 400 se interpreta como un error propio del request. |
| BUG-04c ✅ **Corregido 2026-12-17** (QA Regression) | `POST /api/v1/users/logout` | `curl -i -X POST "$BASE/api/v1/users/logout"` | `401` (la spec lo documenta) | `204 No Content` | Bajo: el logout es idempotente. Pero el contrato documentado no se cumple y el cliente cree haber cerrado una sesión que no envió. |
| BUG-04d | `GET /api/v1/workflow/{id}` | `curl -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/workflow/00000000-0000-4000-8000-000000000000"` | `404` (la spec lo documenta) | `200` `{"message":"status_messages.workflow_getting_successfully","data":[]}` | El cliente no distingue entre "no existe" y "vacío". Además `data` es un array cuando para un recurso único debería ser un objeto. |

Nota sobre la spec: los endpoints de `Workflow` documentan `201` para respuestas de lectura (`GET /workflow`, `GET /workflow/{id}`). En la práctica responden `200`, así que conviene corregir también el OpenAPI.

**Recomendación:**
- 04a: mover la validación del formato del email al validador del request, que responde `400`.
- 04b: usar el mismo guard de autenticación que en el Grupo 2.
- 04c: exigir token y responder `401` si falta, o bien documentar en la spec que el logout es idempotente.
- 04d: responder `404` cuando el `SELECT` no devuelva filas.

**Pruebas:** 5 casos.
- `P0 · Autenticación › email con formato inválido → 400/422`
- `P0 · Requests sin token son rechazados › sin Authorization › GET /api/v1/users/profile/api-keys`
- `› con Bearer malformado › GET /api/v1/users/profile/api-keys`
- `› POST /users/logout sin token → 401 (spec)`
- `P0 · Validación de datos inválidos › GET /workflow/{id} con UUID inexistente → 404`

---

## Grupo 5 — Paginación sin tope de `limit` (OWASP API4)

Detectado el 2026-11-30 por `security-rbac-latency.api.spec.ts`. Los listados aceptan cualquier valor de `limit` y lo devuelven tal cual en `pagination.limit`, sin rechazarlo (`400`/`422`) ni acotarlo. Hoy QA2 tiene pocos registros (9 usuarios, 25 workflows), así que la respuesta es rápida. En un entorno con volumen real, un solo request autenticado obliga al backend a leer y serializar la tabla entera (CWE-770). Los listados de workflows ya ocupan unos 75 KB con 25 filas, porque incluyen el grafo completo de cada uno.

| ID | Endpoint | Reproducción | Esperado | Real |
|---|---|---|---|---|
| BUG-07a | `GET /api/v1/users/` | `curl -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/users/?limit=100000&page=1"` | `400`/`422`, o página acotada (p. ej. `limit` ≤ 1000) | `200` con `pagination.limit: 100000` |
| BUG-07b | `GET /api/v1/workflow` | `curl -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/workflow?limit=100000&page=1"` | `400`/`422`, o página acotada | `200` con `pagination.limit: 100000` |

No hay `500` ni SQL expuesto: un caso aparte, que pasa, lo verifica. **Recomendación:** validar `limit` en un rango (p. ej. `1..100`, o `1..1000` para exportaciones) en la capa de validación común de los listados, antes de llegar a Knex.

## Grupo 6 — Hash de password expuesto en miembros de dominio (OWASP API3)

Detectado el 2026-11-30 por `tenant-isolation-contracts.api.spec.ts`. El listado de miembros de un dominio serializa la entidad `user` completa, incluido el campo `password` con el hash bcrypt (`$2a$12$…`). Con el hash, un atacante puede montar un ataque de fuerza bruta offline contra las contraseñas. Además, el payload es un vector de exposición si el endpoint se cachea o se registra en logs.

| ID | Endpoint | Reproducción | Esperado | Real |
|---|---|---|---|---|
| BUG-08 | `GET /api/v1/domains/{domainId}/users` | `curl -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/domains/<domainId>/users?limit=50&page=1"` | Usuarios sin `password`, `hash` ni `salt` (como en `GET /users`) | `200` y cada usuario incluye `"password":"$2a$12$…"` |

En QA2, un usuario no administrador recibe `403` en este endpoint, así que hoy la exposición se limita a cuentas con permiso de administración de dominios. **Recomendación:** usar en este handler el mismo DTO/serializador que `GET /users` (lista blanca de campos), y revisar otros endpoints que devuelvan la entidad `user` sin transformar.

## Grupo 7 — Contrato de respuesta inconsistente

Detectado el 2026-11-30 por los esquemas Zod de `tests/APIs/schemas/api.schemas.ts`.

| ID | Endpoint | Reproducción | Esperado | Real |
|---|---|---|---|---|
| BUG-09 | `GET /api/v1/notifications` | `curl -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/notifications?limit=10&page=1"` | `recordsTotal` de primer nivel = total de registros, como en `/users`, `/roles` y `/workflow` | `recordsTotal: 10` (tamaño de la página) frente a `pagination.recordsTotal: 713` |

Un cliente que lea el `recordsTotal` de primer nivel, como ocurre en los demás listados, muestra contadores o paginación incorrectos. Además, `/notifications` es el único listado sin `recordsFiltered`.

## Grupo 8 — Aislamiento entre dominios en QA Regression (OWASP API1)

Detectado el 2026-12-10 por `tenant-isolation-contracts.api.spec.ts` al migrar la suite a QA Regression, y confirmado con un sondeo manual del mismo escenario. En QA2 estos casos pasan: se marcan con `it.fails` **solo en QA Regression** (`itKnownBugIn(['qaregression'])`), y en QA2 conservan la aserción normal.

**Escenario:**
- **Dominios:** Tenant A = `DatAscend` y Tenant B = `Domains D`, hermanos (mismo padre, `Multiplied`).
- **Usuarios:** uno temporal por tenant, cada uno asignado **solo** a su dominio (`GET /users-data/{id}/domains` → `[dominio]`).
- **Rol:** ambos tienen "Default role", el rol no admin con menos permisos que puede leer la entidad de pruebas. En QA Regression todos los roles no admin con esa lectura ("Default role" y "Lead") incluyen el permiso de sistema `user`.
- **Registros:** el admin crea uno en cada dominio.

| ID | Endpoint (como usuario del Tenant A) | Esperado | Real | ¿Modifica datos? | Severidad |
|---|---|---|---|---|---|
| BUG-10a | `GET /api/v1/users/` · `GET /api/v1/users/{idB}` · `DELETE /api/v1/users-data/{idB}?force=true` | No ve ni gestiona usuarios que solo pertenecen a otro dominio (`401`/`403`/`404`) | Lista y lee al usuario del Tenant B (`200`). **`DELETE … ?force=true` responde `204` y borra físicamente al usuario del B** | **Sí** (borrado físico) | **Alta** |
| BUG-10b | `PUT /api/v1/entities/{entity}/{idRegistroB}/domain` con `domain: <A>` y body `{"newDomain":"<A>"}` | `403`/`404` | `500` `"Not Found Error for entity: {id}"` (`network.internal_server_error`). Con `domain: <B>` responde `403` correctamente | No: el registro sigue en el B | Media |
| BUG-10c | `DELETE /api/v1/entities/{entity}/{idRegistroB}` con `domain: <A>` | `403`/`404` | `200` `"… with_id <idB> … deleted"`. Con `domain: <B>` responde `403` correctamente | No: el registro sigue existiendo | Media |

**Impacto:**
- **BUG-10a:** cualquier rol con el permiso de sistema `user` administra a todos los usuarios del tenant, sin importar a qué dominio pertenezcan. Un usuario restringido al dominio A puede ver, y borrar de forma permanente, a usuarios que solo pertenecen al dominio B. Si los usuarios son globales por diseño, hay que confirmarlo con producto y documentarlo. Aun así, el borrado físico por un usuario de otro dominio es un riesgo alto.
- **BUG-10b y BUG-10c:** no hay fuga ni modificación de datos (el filtro de dominio se aplica), pero la API miente sobre el resultado:
  - un `200 deleted` hace creer al cliente que el borrado ocurrió;
  - un `500` en vez de `404` es un error no controlado que, además, revela que el id existe en otro dominio (enumeración de recursos).

**Recomendación:**
- **BUG-10a:** acotar `GET/PUT/DELETE /users*` a los usuarios que comparten dominio con quien llama, o reservarlos a administradores globales.
- **BUG-10b y BUG-10c:** cuando el registro no existe en el dominio del header, responder `404` en `PUT /{id}/domain` y `DELETE /{id}`, igual que ya hacen `GET /{id}` y `PATCH ?filter[id]`.

---

## Hallazgos adicionales

Están fuera de los 4 grupos solicitados y no se marcan con `it.fails` porque son intermitentes.

### BUG-05 — Login devuelve tokens inutilizables de forma intermitente (Alta)

`POST /users/login` responde `200` con un `accessToken` bien formado. Una fracción de esos tokens es tratada **de forma permanente** como anónima:
- `403 You don't have access to this entity` en listados;
- `500 TypeError` en `/users/me` (ver BUG-02a).

Reproducción: 20 logins seguidos con la misma cuenta. Cada token se validó contra `GET /roles/?limit=1`, de inmediato, a los 5 s y a los 20 s:

```
t+0     ..X.X.X.X.X.X.XX.X.X      (. = 200, X = 403)
t+20s   ..X.X.X.X.X.X.XX.X.X      ← el mismo patrón: no es un retraso de propagación
```

El fallo es estable por token y no por request, con un patrón casi alternado. Eso apunta a una colisión o sobrescritura en el almacén de sesiones cuando hay varias sesiones del mismo usuario. Al inicio de la jornada no se reproducía, y apareció después de acumular muchas sesiones de la cuenta de QA. En una ejecución también se observó que el token admin pasó a `401 login.invalid_token login.reauthenticate` a mitad de la suite.

**Mitigación en la suite:** `validLogin()` comprueba cada token antes de usarlo y reintenta, y un `beforeEach` renueva la sesión admin si dejó de ser válida. Sin esto, los `it.fails` podrían "pasar" por una sesión caída en vez de por el defecto. El caso `el access token obtenido autentica requests protegidos` usa el login sin verificar a propósito, y **puede fallar de forma intermitente mientras BUG-05 exista**.

### BUG-06 — `/users/me` responde 500 bajo concurrencia (Media)

Con tokens válidos, varias llamadas **en paralelo** a `GET /users/me` devuelven `500 TypeError` en parte de los requests. Las mismas llamadas en serie devuelven siempre `200`. Esto sugiere estado compartido entre requests en el handler o en el middleware de sesión.

### BUG-11 — `POST /users/login` responde 500 con logins del mismo usuario en el mismo segundo, y filtra el SQL (Alta)

Detectado en QA Regression el 2026-12-16 (CI: `@smoke login válido devuelve 200…` falló con `500` en vez de `200`).

**Síntoma:** `POST /api/v1/users/login`, con credenciales válidas, responde `HTTP 500` de forma intermitente cuando el mismo usuario inicia sesión varias veces dentro del mismo segundo (logins concurrentes, o seguidos sin pausa). En 8 logins secuenciales sin pausa, 4 devolvieron `500`; en 8 logins en paralelo (reproducción de abajo), 7 de 8. Con una pausa de más de 1 s entre logins, todos devuelven `200`.

**Causa técnica:** dos logins del mismo usuario en el mismo segundo generan **JWT idénticos**. Probablemente los claims solo varían con `iat`/`exp`, que tienen resolución de segundos, y no hay un `jti` ni otro valor aleatorio. El `INSERT` de la sesión choca entonces con las restricciones de unicidad de la tabla `dasec.session`:

```
duplicate key value violates unique constraint "u_session_at"   (access_token)
duplicate key value violates unique constraint "u_session_rt"   (refresh_token)
```

La excepción no se controla y llega al cliente como `500`, con `errors: ["network.internal_server_error"]`.

**Riesgo de seguridad adicional:** igual que en el Grupo 1 (CWE-209), el `message` del `500` incluye la sentencia SQL completa. Expone el esquema, la tabla y todas las columnas de la sesión:

```json
{"error":true,"status":500,"message":"error: insert into \"dasec\".\"session\" (\"access_token\", \"created_at\", \"finished_at\", \"image\", \"refresh_token\", \"remoteaddr\", \"updated_at\", \"user_agent\", \"user_id\", \"username\") values ($1, $2, …, $10) returning * - duplicate key value violates unique constraint \"u_session_at\"","errors":["network.internal_server_error"]}
```

**2026-12-17, tras el redeploy:** el defecto sigue reproduciéndose. Con 4 y 6 logins en paralelo de la misma cuenta, solo uno responde `200` y el resto `500` (1×200 + 3×500, 1×200 + 5×500), y con 2 logins en paralelo ambos responden `200`. El body del `500` ya es genérico (`{"message":"status_messages.internal_server_error","errors":["network.internal_server_error"]}`), sin el SQL ni la mención a `u_session_at/rt`: la fuga de información parece corregida, pero la colisión sigue. Los logins fallidos no retienen conexiones del pool (ver [Agotamiento del pool de Knex](#agotamiento-del-pool-de-knex-en-qa-regression--aislamiento-del-2026-12-17)).

Además, que dos sesiones distintas puedan recibir el mismo token indica que los tokens son predecibles y no únicos por sesión. Si el `INSERT` no fallara (por ejemplo, sin la restricción), dos clientes compartirían la misma sesión, y un logout de uno revocaría la del otro. Posiblemente esto esté relacionado con BUG-05.

**Reproducción** (no modifica datos: solo crea sesiones de la cuenta de QA):

```bash
BASE=https://qaregression.datascend.net
BODY='{"email":"<qa-email>","password":"<qa-password>"}'
# 8 logins en paralelo: varios coinciden en el mismo segundo
for i in $(seq 8); do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST "$BASE/api/v1/users/login" \
    -H 'Content-Type: application/json' -d "$BODY" &
done; wait
# Esperado: 8 × 200 · Actual: mezcla de 200 y 500
# Para ver el body del 500 (con el SQL):
for i in 1 2 3; do curl -s -X POST "$BASE/api/v1/users/login" -H 'Content-Type: application/json' -d "$BODY" | jq -c 'select(.status==500)'; done
```

**Recomendación:**
- Incluir en cada token un `jti` aleatorio (UUID v4) o un identificador de sesión único, para que dos logins nunca produzcan el mismo JWT.
- Capturar los errores de la base de datos en el login y responder un error genérico sin el SQL, como ya se pide para el Grupo 1.

**Mitigación en la suite:** en `critical-endpoints.api.spec.ts`, cada `POST /users/login` de la misma cuenta espera al menos 1,1 s desde que terminó el anterior (`spacedLoginPost`). Así no hay dos logins en el mismo segundo, tampoco entre el `beforeAll` y el `@smoke` ni en los reintentos de `validLogin()`. Como respaldo, `login()` registra el body de cualquier `5xx`. Un `500` con `status_messages.internal_server_error`, el body genérico que devuelve el backend desde el 2026-12-17, se trata como posible colisión de BUG-11: se reintenta **una sola vez** en otro segundo y queda etiquetado en el log. Si vuelve a fallar, el test falla con ese body. No se marca con `it.fails` porque es intermitente. (Origen: fallo del `@smoke` de login en el job programado del 2026-12-18, con el `beforeAll` y el `@smoke` en el mismo segundo.)

### BUG-12 — `POST /entities/` termina en 524 y deja entidades huérfanas sin tabla física, que `DELETE /entities/` no puede borrar (Alta)

Detectado en QA Regression el 2026-12-16 al desarrollar `tests/studio/studio.spec.ts` (Studio, Fase 4).

**Síntoma:**

1. `POST /api/v1/entities/?version=active` (alta de una entidad desde Studio o por API) guarda los metadatos en ~2 s. La entidad aparece enseguida en `GET /api/v1/entities/` y `GET /api/v1/entities/{id}/fields` responde `200`. Pero la petición no responde: Cloudflare corta a los **~125 s con `524`**, y la UI muestra el toast "Error creating entity.".
2. En parte de los casos, la **tabla física de PostgreSQL no llega a crearse**. La entidad queda huérfana:
   - Listar sus registros responde `500` y filtra el SQL (igual que el Grupo 1, CWE-209):
     ```
     GET /api/v1/entities/{id}?version=active&page=1&limit=1   (header domain)
     500 — error: select count(*) as "count" from "public"."qa_e2e_rel_1797435306747" where … - relation "public.qa_e2e_rel_1797435306747" does not exist
     ```
   - Borrarla falla, y el mismo id sigue apareciendo en `GET /api/v1/entities/`:
     ```
     DELETE /api/v1/entities/?version=active&entities={id}
     404 — Not Found Error for entity {id}: status_messages.entity_does_not_exists
     ```
   - Studio (panel de la entidad → Delete) usa el mismo endpoint, así que **no hay forma de limpiarla ni por API ni por la UI**.
3. **Las entidades a medio crear rompen el listado de entidades completo.** Por la mañana, `GET /api/v1/entities/` respondía con normalidad e incluía las huérfanas (punto 1). A las 18:32 UTC del 2026-12-16 responde `500` en ~150 ms, sin cuelgue, y filtra un error interno de JavaScript (CWE-209, como el Grupo 2):
   ```
   GET /api/v1/entities/?version=active&limit=1&page=1   (sin header domain)
   500 — {"message":"TypeError: undefined is not an object (evaluating 'n.length')","error":true}
   ```
   - El fallo no es de un registro concreto: aun con `limit=1`, el endpoint cae al montar la respuesta, al leer la longitud (`.length`) de una propiedad que no existe. Lo más probable es la lista de campos o de relaciones de alguna de las 3 entidades huérfanas, que no tienen tabla física.
   - Sin el listado de entidades, todo lo que depende de él queda inutilizable en QA Regression: Studio, el menú lateral de entidades y los selectores de entidad relacionada en reportes y workflows.
   - ~~No hay acceso al backend para ver la traza, así que la relación con las 3 entidades es una deducción~~ (**descartada el 2026-12-17**, ver el último punto) (el listado funcionaba antes de crearlas y no hubo otros cambios de esquema). Para confirmarla: borrarlas en backend y repetir la petición, que debería volver a responder `200`.
   - Responde en ~150 ms, así que no hay señal de un bloqueo de base de datos en la lectura. Si `POST /entities/` sigue bloqueado no se puede comprobar sin crear otra entidad, y no se ha intentado.
   - **2026-12-17, tras el redeploy de QA Regression:** la misma petición (con token, sin header `domain`) sigue respondiendo `500`, en 136 ms, pero ahora con el mensaje genérico, sin el texto de la excepción:
     ```
     500 — {"error":true,"status":500,"message":"status_messages.internal_server_error","errors":["network.internal_server_error"]}
     ```
     El listado sigue roto con el pool limpio, aunque ya no filtra la excepción (el CWE-209 parece corregido en este endpoint). La petición falla rápido y **no satura el pool**: `environment-config/` respondió `200` en 111 ms justo después y en 225 ms a los 5 s.
   - **2026-12-17, 17:03 UTC: el `500` no lo causan las huérfanas, sino la paginación.** Las 3 entidades huérfanas ya no existen: `/fields` responde `404` y no aparecen en el listado. Aun así, `GET /entities/?version=active&limit=1&page=1` sigue respondiendo `500` (127 ms). La misma petición **sin** `limit`/`page` (`GET /entities/?version=active`, la que usan la suite de API y Studio) responde `200` con las 105 entidades. El fallo está en el manejo de los parámetros de paginación del listado de entidades.

**Cuándo ocurre (observado):**

| Alta | Cliente | ¿Tabla creada? |
|---|---|---|
| Exploración manual (mañana del 2026-12-16), 3 entidades | Esperó el `524` | Sí (registros creados y borrados con normalidad) |
| Ejecución 1 de la suite: entidad por la UI y por API | Cortó la conexión antes del `524` (recarga / navegación a los ~10 s) | **No** |
| Ejecución 2 de la suite: entidad por API desde Node | Esperó el `524` (125 s) | **No** |

**Causa probable** (sin acceso al backend; a confirmar):

- Los metadatos (`GET /entities/`, `/fields`) se confirman en una operación separada y anterior a la creación de la tabla, que tarda o se bloquea hasta el timeout.
- Si la creación de la tabla falla o se revierte (al cortarse la conexión o por otra causa), los metadatos no se revierten.
- ~~Desde que existe la primera entidad huérfana, ninguna alta nueva ha creado su tabla. Es posible que el proceso de alta recorra el esquema y falle por las huérfanas.~~ **Descartado el 2026-12-17:** con las 3 huérfanas todavía en el ambiente y el pool recién reiniciado, una alta aislada respondió `201` en 2,1 s y creó su tabla (ver [Agotamiento del pool de Knex](#agotamiento-del-pool-de-knex-en-qa-regression--aislamiento-del-2026-12-17), Prueba 3). El `524` y las altas a medias están más ligados al estado del pool que a las huérfanas.
- Por otro lado, `DELETE /entities/` parece validar la existencia de la entidad contra la tabla (o contra un estado que solo queda bien con la tabla), así que la considera inexistente aunque sus metadatos sigan publicados.

**Entidades huérfanas (QA Regression)** — **resuelto el 2026-12-17: ya no existen** (`GET /entities/{id}/fields` → `404` y ausentes de `GET /entities/`). Lo más probable es que backend las borrara durante el redeploy; está pendiente de confirmar. Todas eran temporales de la suite (prefijo `qa_e2e_`), sin registros, relaciones, menús ni traducciones asociadas:

| objectName | id |
|---|---|
| `qa_e2e_ent_1797434829019` | `1c240710-1461-4563-af1e-de054f79449e` |
| `qa_e2e_rel_1797434829019` | `a5d27397-5b1b-4eb6-a970-d2baaee8a8a7` |
| `qa_e2e_rel_1797435306747` | `309f7bcc-f2c9-4ff9-88fc-9f80c6b6ebc2` |

**Impacto:**
- Las entidades quedan visibles en Studio y en el selector de entidades relacionadas, pero inutilizables.
- Además tiran el listado completo de entidades (`GET /entities/` → `500 TypeError`, punto 3 del síntoma): el defecto deja de afectar solo a las entidades huérfanas y afecta a todo el ambiente. *(Corregido el 2026-12-17: el `500` del listado persiste sin las huérfanas y depende de `limit`/`page`; ver el punto 3 del síntoma.)*
- Tras una alta fallida, el usuario no puede reintentar con el mismo `objectName` ni borrar el resultado.
- Hasta que se corrija, la suite de Studio no puede correr contra QA Regression sin acumular basura de esquema.

**Reproducción** (CREA UNA ENTIDAD que quizá no se pueda borrar después: solo en un ambiente desechable y con aprobación del equipo de backend):

```bash
BASE=https://qaregression.datascend.net
NAME=qa_e2e_rel_$(date +%s%3N)
time curl -s -o /dev/null -w '%{http_code}\n' -X POST "$BASE/api/v1/entities/?version=active" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"object_name":"'$NAME'","object_label":"QA Probe","listAs":["name"],"fields":[
        {"name":"id","label":"id","type":"integer","required":true,"indexable":true,"editable":false,"comments":"Default Id field","len":0,"size":0},
        {"name":"name","label":"Name","type":"string","required":true,"indexable":true,"editable":true,"comments":"","len":0,"size":0}]}'
# Actual: 524 tras ~125 s (esperado: 201 en pocos segundos)
ID=$(curl -s -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/entities/?version=active" | jq -r --arg n "$NAME" '.data[]|select(.objectName==$n).id')
curl -s -H "Authorization: Bearer $TOKEN" -H "domain: <domainId>" "$BASE/api/v1/entities/$ID?version=active&page=1&limit=1" | jq -c '{status,message}'
# Actual: 500 "relation … does not exist" (esperado: 200 con data [])
curl -s -X DELETE -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/entities/?version=active&entities=$ID" | jq -c '{status,message}'
# Actual: 404 entity_does_not_exists (esperado: 200 y la entidad desaparece de GET /entities/)
```

**Recomendación:**
- Crear metadatos y tabla en una sola transacción (el DDL de PostgreSQL es transaccional), o compensar con el borrado de los metadatos si falla la creación de la tabla.
- Responder en cuanto termine la operación, o devolver `202` con un estado consultable si debe ser asíncrona, para que el `524` no la deje a medias.
- Que `DELETE /entities/` borre los metadatos aunque la tabla no exista (con `DROP TABLE IF EXISTS`).
- No incluir el SQL en el `500` del listado.
- Que `GET /entities/` tolere entidades con metadatos incompletos (omitirlas o marcarlas como dañadas) en lugar de caer con `TypeError`, y que no devuelva el texto de la excepción al cliente.
- Revisar el manejo de `limit`/`page` en `GET /entities/`: con `limit=1&page=1` responde `500` y sin paginación `200` (2026-12-17).

**Mitigación en la suite:**
- `tests/studio/studio.spec.ts` solo corre con `DATASCEND_ALLOW_SCHEMA_CHANGES=true`, y quedó suspendida contra QA Regression hasta que backend borrara las 3 entidades y corrigiera el alta. **El 2026-12-17 se volvió a ejecutar** con el flag: el alta respondió `201` en ~2 s y la limpieza dejó 0 entidades, roles y categorías temporales (ver el [Cierre del 2026-12-17](#cierre-del-2026-12-17--corridas-con-monitor-correcciones-verificadas-y-conclusión)).
- La suite espera a que cada `POST` de alta termine (no corta la conexión) y verifica que la tabla existe antes de continuar.
- La limpieza reconoce las entidades huérfanas (`404 entity_does_not_exists`). Si vienen de una ejecución anterior las avisa sin fallar; si las creó la ejecución actual, falla.

Ver también BUG-13: el mismo timeout `524` a los ~125 s afecta al borrado permanente de usuarios.

### BUG-13 — `DELETE /users-data/{id}?force=true` termina en 524 sin borrar al usuario, y los restos agotan el cupo de licencia (Alta)

Detectado en QA Regression el 2026-12-16, tras un run de GitHub Actions en el que `users.spec.ts` y `security-rbac-latency.api.spec.ts` fallaron con `403 status_messages.max_users_reached`.

> **Estado al 2026-12-17: no se reproduce.** Tras el redeploy de QA Regression, `DELETE /users-data/{id}?force=true` responde `204` en ~3 s y `GET /users/{id}` da `404` después. Se comprobó en el aislamiento del pool (Prueba 2, 3,4 s), en 3 reproducciones controladas (2,8–3,2 s) y en las 2 corridas de `users.spec.ts`, donde TC1452 borró sus usuarios y el `afterAll` no dejó ninguno activo.
> - Los 2 casos de TC1452 en `tests/users/users.spec.ts` ("con reasignación" y "sin reasignación") **dejaron de ser `it.fails`** en QA Regression y vuelven a ser guardas normales (`it`).
> - No hay confirmación de backend de que se haya corregido. Lo más probable es que el `524` fuera un síntoma del pool de Knex degradado del 2026-12-16 (ver [Agotamiento del pool de Knex](#agotamiento-del-pool-de-knex-en-qa-regression--aislamiento-del-2026-12-17)). Si reaparece, TC1452 fallará: es la señal para volver a investigar.
> - Siguen pendientes de borrar en backend los 5 usuarios de la tabla de abajo.

**Síntoma:**

- El borrado permanente de un usuario (`DELETE /api/v1/users-data/{id}?force=true`, el que usa la opción "Permanent Deletion" de la UI) no responde. Cloudflare corta a los **~125 s con `524`**, la misma firma que el `POST /entities/` de BUG-12.
- A diferencia de BUG-12, aquí **no se aplica nada**: `GET /api/v1/users/{id}` sigue respondiendo `200` con el usuario activo, también varios minutos después del corte.
- Probado a mano con 3 usuarios temporales, uno a uno: 3 × `524` y 3 × `200` al releer.
- Se repitió en el re-run de CI de las 16:39 UTC: sus 3 usuarios temporales tampoco se pudieron borrar. En la UI (Settings › Users › Delete › Permanent Deletion) se ve el error genérico "Intentar más tarde".
- Los usuarios no tenían dominios asignados (su dominio temporal ya estaba borrado). Los dos `qa-tenant-*` tenían 1 rol y el `qa-rbac-*` ninguno.
- **2026-12-17, con el pool recién reiniciado:** `DELETE /users-data/5e106970-…?force=true` sobre un usuario temporal inactivo respondió `204` en 3,4 s, y después `GET /users/{id}` dio `404`. El `524` no se reprodujo, así que no es intrínseco al endpoint. Los datos son compatibles con que solo aparezca cuando la base de datos ya está bloqueada o el pool degradado, pero eso no está confirmado: sería la misma causa compartida con BUG-12 que se describe abajo.
- La inactivación ligera de la UI ("Safe Inactivation", `DELETE /api/v1/users-data/{id}?force=false`) sí funciona: `200` `status_messages.user_inactivated_successfully` en ~0,2 s, y el usuario queda `active: false`.

**Impacto:**

- Los `afterAll` de las suites borran sus usuarios temporales con `force=true`. Cuando el borrado se cuelga, los usuarios se quedan activos.
- El tenant de QA Regression tiene un cupo de licencia muy pequeño: con 8 usuarios activos ya responde `403 max_users_reached`. Bastaron 3 restos para bloquear la creación de usuarios en `users.spec.ts`, `security-rbac-latency.api.spec.ts` y `tenant-isolation-contracts.api.spec.ts`.
- El fallo se encadena: un run que se encuentra con el cuelgue deja restos, y los runs siguientes fallan por el cupo.

**Causa probable** (sin acceso al backend; a confirmar): el borrado permanente reasigna o anula el `Owner` de los registros del usuario en todas las entidades (ver TC1452) antes de borrarlo. En este ambiente, esa operación, o la de alta de tablas de BUG-12, se bloquea en base de datos (bloqueo de tabla o transacción larga) hasta el timeout del proxy, y la transacción se revierte. Que ambos endpoints fallen igual el mismo día apunta a un bloqueo compartido en la base de datos de QA Regression.

**Usuarios temporales pendientes de borrar en backend (QA Regression)** — todos de la suite, ya **inactivados** el 2026-12-16 con `force=false` para liberar el cupo. Quedan **5**: `5e106970-f7a2-47ae-84d2-6b623f5624c8` (`qa-tenant-a-1797436267035@yopmail.com`) se borró el 2026-12-17 con `force=true` (`204`, ver [Agotamiento del pool de Knex](#agotamiento-del-pool-de-knex-en-qa-regression--aislamiento-del-2026-12-17)).

| Email | id |
|---|---|
| `qa-tenant-b-1797436267331@yopmail.com` | `f3b8d470-b146-48c1-b6c2-fa53b93bec9e` |
| `qa-rbac-low-1797436578082@yopmail.com` | `3becd6bb-9bb6-4c64-aa45-7e376fc995ff` |
| `qa-tenant-a-1797439173965@yopmail.com` | `5bc93f69-ca6c-48e5-a9b5-bdf1efa0988d` |
| `qa-tenant-b-1797439174241@yopmail.com` | `db75056e-9881-4850-aa55-867bcf5d9cd3` |
| `qa-rbac-low-1797439484480@yopmail.com` | `cee3b8ff-4061-41a5-93ac-49ed8ac44080` |

Tras cada inactivación (primero los 3 del run de las 15:51 UTC y después los 3 del re-run de las 16:39 UTC), el tenant volvió de 8 a 5 usuarios activos. Mientras no se corrija el defecto o se aplique la mitigación, **cada run de CI deja 3 usuarios activos más**.

**Reproducción** (solo sobre un usuario temporal propio; si el defecto existe, el usuario se queda y hay que inactivarlo):

```bash
BASE=https://qaregression.datascend.net
time curl -s -o /dev/null -w '%{http_code}\n' -X DELETE -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/users-data/<idTemporal>?force=true"
# Actual: 524 tras ~125 s (esperado: 200 en pocos segundos)
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/users/<idTemporal>" | jq -c '{status, active: .data[0].active}'
# Actual: 200 y active=true (esperado: 404)
curl -s -X DELETE -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/users-data/<idTemporal>?force=false" | jq -c '{status,message}'
# Inactivación: 200 user_inactivated_successfully en < 1 s
```

**Recomendación:**
- Revisar los bloqueos de la base de datos de QA Regression durante el borrado (`pg_stat_activity`, `pg_locks`). Hacer la reasignación de `Owner` por lotes o de forma asíncrona, devolviendo `202` con un estado consultable.
- Confirmar si el cupo de licencia cuenta solo usuarios activos. Si cuenta también inactivos, la inactivación no basta y hay que borrarlos en backend.

**Mitigación en la suite** (aplicada en `tests/support/userFixtures.ts`, `deleteOrInactivateUser`): en los `afterAll`, si el `DELETE ?force=true` no responde 200 o el usuario sigue existiendo, inactivarlo con `?force=false` para no consumir cupo, y avisar en el log.

### BUG-14 — `POST /workflow` responde 500 con un `type` fuera del enum o un `id` que no es UUID (Media)

Detectado en QA Regression el 2026-12-22 al desarrollar `tests/workflows/workflows-extended.spec.ts`. No se ha probado en otros ambientes.

**Síntoma:** con un body por lo demás válido, estos dos valores provocan un `500` en vez de un `400`. Se reprodujo en todos los intentos; el mismo body con `type: "Basic"` y un `id` UUID responde `201`.

| Caso | Valor enviado | Esperado | Actual |
|---|---|---|---|
| BUG-14a | `type: "QaInvalid"` (el OpenAPI declara el enum `Basic` \| `Entity`) | `400` indicando el campo inválido | `500` |
| BUG-14b | `id: "no-uuid"` | `400`, o ignorar el valor, porque el backend genera su propio id | `500` |

El body del `500` es genérico y no filtra SQL. No se crea ningún workflow:

```json
{"error":true,"status":500,"message":"status_messages.internal_server_error","errors":["network.internal_server_error"]}
```

**Causa probable** (sin acceso al backend; a confirmar): el endpoint valida el nombre, los nodos y las aristas (para esos casos responde `400`), pero no `type` ni `id`, y el valor inválido falla más adelante, posiblemente en la base de datos.

**Impacto:** el cliente no puede saber qué campo corregir, y un error de entrada se registra como un fallo del servidor.

**Reproducción** (no crea datos mientras el defecto exista; si se corrige, responde `400`):

```bash
BASE=https://qaregression.datascend.net
ENTITY=<id de una entidad interna>
curl -s -X POST "$BASE/api/v1/workflow" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{
  "name": "qa_e2e_wf_bug14", "type": "QaInvalid", "active": false,
  "createdAt": "2026-12-22T00:00:00.000Z", "updatedAt": "2026-12-22T00:00:00.000Z",
  "nodes": [
    {"id": "1", "type": "RecordCreated", "position": {"x": 0, "y": 0}, "data": {"entity": "'"$ENTITY"'", "hook": "after"}},
    {"id": "9", "type": "EndNode", "position": {"x": 300, "y": 0}, "data": {}}
  ],
  "edges": [{"id": "e1", "source": "1", "sourceHandle": "record", "target": "9", "targetHandle": "end"}]
}'
# Actual: 500 internal_server_error (esperado: 400)
# BUG-14b: mismo body con "type": "Basic" y "id": "no-uuid"
```

**Recomendación:** validar `type` contra el enum y `id` como UUID (o descartarlo) junto con las demás validaciones, y responder `400` con el campo afectado.

**En la suite:** BUG-14a está cubierto por `WF-API-05` (`it.fails`, solo en nightly). BUG-14b no tiene test.

### BUG-15 — `PUT /entities/{id}` con otro id en `properties.id` sobrescribe esa otra entidad (Crítica)

Detectado en QA Regression el 2026-12-29. Reporte completo: `Bug_Report_1_Entity_Overwrite_2026-12-29_EN.pdf`.

- **Síntoma:** `PUT /entities/{A}` con `{"properties":{"id":"{B}"}}` responde `200` y guarda en B la definición de A, incluido su `objectName`. Esperado: `400`, sin cambios.
- **Cómo se ve:** `GET /entities/` sigue mostrando la definición anterior de B hasta que se refresca la caché; el cambio aparece enseguida en `GET /revisions`. Después, A y B usan la misma tabla y los registros de B dejan de ser accesibles.
- **Reproducción:** solo con entidades temporales.
- **En la suite:** `tests/APIs/data-integrity.api.spec.ts` (BUG-15a y BUG-15b, `it.fails`, en nightly).

### BUG-16 — `POST /data-studio/{roleId}/permission` con `active: false` desactiva el permiso en todos los roles (Alta)

Detectado en QA Regression el 2026-12-29. Reporte completo: `Bug_Report_2_Shared_Permission_Flag_2026-12-29_EN.pdf`.

- **BUG-16a:** `active` se guarda en una fila que comparten todos los roles, así que enviarlo en `false` para el rol A también desactiva el permiso en el rol B.
- **BUG-16b:** con un rol inexistente responde `500`, pero guarda el cambio igual. Esperado: `404`, sin cambios.
- **Para revocar sin afectar a otros roles:** enviar `active: true` y `allowed: false`, como hace la UI.
- **En la suite:** `tests/APIs/data-integrity.api.spec.ts` (`it.fails`, en nightly).

### BUG-17 — El nodo Role Manager expone SQL en el historial si el usuario no existe (Media)

Detectado en QA Regression el 2026-12-29 al automatizar TR1518.

- **Síntoma:** al asignar un rol a un usuario inexistente, la ejecución queda en `FAILED` y no cambia ningún rol, pero el error que muestra el historial es el `INSERT` de PostgreSQL:

```
Failed to update roles: insert into "dasec"."user_role" ("active", "edate", "role_id", "sdate", "user_id") values ($1, $2, $3, $4, $5) returning * - insert or update on table "user_role" violates foreign key constraint "f_user_role_user_id"
```

- **Esperado (TR1518):** `User or Role not found`. Con un rol inexistente el mensaje es `Not Found Error for entity: {"id":"…"}`, sin SQL.
- **En la suite:** TR1518 en `tests/workflows/workflows-extended.spec.ts` (`it.fails`, en cada push).

### BUG-18 — La clave guardada de una relación (`<relación>_id`) no coincide con el vínculo (Media)

Detectado en QA Regression el 2026-12-30 al automatizar TR0877 y TR0891. El vínculo se guarda bien, pero el registro lleva además una clave (`one_b_id`, `rel_a_id`) que no se actualiza cuando el cambio llega desde otro registro.

- **BUG-18a (1:1):** C1 tiene asignado B1 y se asigna B1 a C2. `one_b` de C1 queda en `null`, pero `one_b_id` sigue con el id de B1. Esperado: las dos vacías. El listado y los filtros muestran bien a C2 como único dueño.
- **BUG-18b (1:M):** al vincular hijos desde el padre (`PATCH` del padre con `children_a: [{ record: { id }, operation: "add" }]`, lo que envía la pestaña), el hijo guarda `rel_a`, pero no `rel_a_id`. Después, `GET /entities/{padre}/{id}?enriched=true` y el listado con `enriched=true` no incluyen a esos hijos. Siguen igual a los 8 s y tras editar el título del hijo.
- **BUG-18b, relación definida como `one-to-many` (2026-12-30):** ocurre también al vincular desde el hijo. El hijo guarda el vínculo y el filtro lo encuentra, pero la lectura del padre con `enriched=true` no trae los hijos.
- **No ocurre** en una relación definida como `many-to-one` al vincular desde el hijo ni al crear padre e hijos juntos (`POST /entities/records/tree`): se guardan los dos valores y el padre devuelve sus hijos.
- **Impacto:** la pestaña de la UI muestra los hijos, porque filtra por `rel_a`. Un cliente que lea el padre por API los da por inexistentes. No se ha probado en Reports ni en Workflows.
- **Posible relación:** STX-07b (`studio-extended.spec.ts`), donde la clave también conserva el id anterior al cambiar una relación de M:1 a 1:1.
- **En la suite:** TR0891b (18a) y TR0877b (18b) en `tests/entities/entities-relations.spec.ts`, y STX-09b (18b) en `tests/studio/studio-extended.spec.ts` (`it.fails`, en nightly).

### BUG-19 — El nodo Extract Property falla con tipo array u object si no tiene valor por defecto (Media)

Detectado en QA Regression el 2026-12-30 al automatizar TR1277.

- **Síntoma:** con `defaultValueType: "array"` u `"object"` y sin `defaultValue` (o vacío), el nodo falla aunque la propiedad exista en la entrada. La ejecución queda en `FAILED` con `JSON Parse error: Unexpected identifier "undefined"` y el webhook responde `500 internal_server_error`.
- **Esperado:** `defaultValue` es opcional en `GET /workflow/nodes` y el workflow se guarda sin él (`201`). Si la propiedad existe, el nodo debe devolver su valor.
- **No ocurre** con `string`, `number`, `boolean` ni `date`.
- **Reproducción:** webhook → Extract Property `{"field":"items","defaultValueType":"array"}` → End Node, y llamar al webhook con `{"items":[1,2,3]}`.
- **Alternativa mientras tanto:** poner `[]` como valor por defecto (comprobado con array).
- **En la suite:** TR1277b en `tests/APIs/workflows.api.spec.ts` (`it.fails`, en nightly).

### BUG-20 — La ejecución de prueba de un workflow hace de verdad las llamadas del nodo Web Request (Alta, por confirmar)

Detectado en QA Regression el 2026-12-31 al automatizar TR1290.

- **Síntoma:** `POST /workflow/test` (botón "Run" del panel de Test) revierte los cambios en la base de datos, pero el nodo Web Request envía la petición HTTP. El servicio de destino la recibe y la procesa.
- **Esperado (TR1290):** "Nodes return mock/simulated responses without persisting real database changes or executing real actions".
- **Reproducción:**
  1. Crear y activar un workflow `<slug>`: webhook `POST` → End Node.
  2. Enviar la prueba de otro workflow, sin guardarlo:

```
POST /api/v1/workflow/test
{ "workflow": { "type": "Basic",
    "nodes": [ WebHook "1", WebRequest "2" { "method": "POST", "url": "<BASE_URL>/api/v1/workflow/webhook/<slug>", "headers": [Authorization, Content-Type] }, EndNode "9" ],
    "edges": [ "1.data → 2.body", "1.data → 9.end" ] },
  "triggerData": { "nodeId": "1", "prueba": true } }
```

  3. Respuesta: `200 workflow_tested_successfully`, `status: "SUCCESS"`, y el nodo Web Request devuelve la respuesta real del webhook (`status_messages.success`).
  4. `GET /workflow/{id}/history` del workflow de destino suma una ejecución real. Esperado: ninguna.
- **No ocurre** con Update Record, Create Record, Delete Record ni Send Notification: no dejan cambios, notificación en la app ni historial.
- **Impacto:** probar un workflow puede crear pedidos, cobros o mensajes en un sistema externo.
- **Por confirmar con desarrollo:** la documentación de la API solo promete revertir la base de datos ("using a database transaction that is rolled back"), así que podría ser intencional. No se han probado otros nodos con efectos externos (Send Email, WhatsApp, Push Notification, Upload File, AI Agent), para no enviar nada real.
- **En la suite:** TR1290b en `tests/APIs/workflows.api.spec.ts` (`it.fails`, en nightly).

### Agotamiento del pool de Knex en QA Regression — aislamiento del 2026-12-17

**Contexto:** el 2026-12-16 QA Regression quedó bloqueado: hasta `POST /users/login` y `GET /environment-config/` respondían `500 KnexTimeoutError: Knex: Timeout acquiring a connection. The pool is probably full`. Backend hizo redeploy para liberar el pool. El 2026-12-17 se probaron, una a una y sin paralelismo, las tres llamadas sospechosas (la Prueba 3, con el OK de backend), midiendo la salud del pool (`GET /api/v1/environment-config/`) antes y después de cada una. (`GET /api/v1/status` no existe en este backend: `404`.)

| Hora (UTC) | Llamada | Resultado | Tiempo | Pool después (`environment-config/`) |
|---|---|---|---|---|
| 14:42:20 | Línea base | `200` | 322 ms | — |
| 14:42:21 | `POST /users/login` | `200` | 519 ms | `200`, 104 ms |
| 14:42:21 | **Prueba 1:** `GET /entities/?version=active&limit=1&page=1` | `500` `status_messages.internal_server_error` | 136 ms | `200`, 111 ms · +5 s: `200`, 225 ms |
| 14:42:27 | **Prueba 2:** `DELETE /users-data/5e106970-…?force=true` (usuario temporal inactivo de BUG-13; sin cortar la conexión, timeout de 135 s) | `204`, y después `GET /users/{id}` → `404` | 3,4 s | inmediato: `200`, 111 ms · +30 s: `200`, 144 ms · +60 s: `200`, 413 ms |
| 15:51:54 | **Prueba 3:** `POST /entities/?version=active` con el payload mínimo de `createEntityViaApi` (`tests/studio/studio.spec.ts`): entidad `qa_probe_ent_1797522714901` con los campos `id` y `name`; sin cortar la conexión, timeout de 135 s | `201` `status_messages.entity_created`, con `id` `db702fb9-…`. Tabla física creada: `GET /entities/{id}?…&limit=1` (con header `domain`) → `200`, 0 registros | 2,1 s | inmediato: `200`, 136 ms · +30 s: `200`, 298 ms · +60 s: `200`, 148 ms |
| 15:55:09 | Limpieza de la Prueba 3: `DELETE /entities/?version=active&entities=db702fb9-…` | `200` `status_messages.entities_deleted`; después `/fields` → `404` | 363 ms | `200`, 109 ms |

**Pruebas de concurrencia y capacidad (2026-12-17, 16:10–16:25 UTC).** Script: [`Exploratory/knex-pool-probes/concurrency-probe.mjs`](../../Exploratory/knex-pool-probes/concurrency-probe.mjs) (tandas con `Promise.all`, un solo token reutilizado para las lecturas, 5 s de pausa entre tandas, corte automático si `environment-config/` falla, tarda más de 3 s o aparece `KnexTimeoutError`).

| Hora (UTC) | Tanda | N en paralelo | Resultado | Tiempos | Pool después (`environment-config/`) |
|---|---|---|---|---|---|
| 16:10:28 | `GET /entities/?version=active&limit=1&page=1` | 2 | 2×`500` | mín 158 · máx 201 ms | `200`, 99 ms |
| 16:10:34 | ídem | 4 | 4×`500` | mín 168 · máx 342 ms | `200`, 112 ms |
| 16:10:39 | ídem | 6 | 6×`500` | mín 178 · máx 337 ms | `200`, 160 ms |
| 16:10:45 | ídem | 10 | 10×`500` | mín 184 · máx 348 ms | `200`, 117 ms |
| 16:22:26 | `POST /users/login` (misma cuenta) | 2 | 2×`200` | mín 473 · máx 935 ms | `200`, 112 ms |
| 16:22:32 | ídem | 4 | 1×`200` · 3×`500` (BUG-11) | mín 541 · máx 669 ms | `200`, 110 ms |
| 16:22:38 | ídem | 6 | 1×`200` · 5×`500` (BUG-11) | mín 717 · máx 1136 ms | `200`, 100 ms · +30 s: `200`, 144 ms |
| 16:25:40 | **Capacidad:** `GET /environment-config/` | 10 | 10×`200` | mín 336 · mediana 503 · máx 693 · total 830 ms | — |

- Todos los `500` del listado y del login traen el mensaje genérico `status_messages.internal_server_error`, sin SQL ni texto de excepción.
- La prueba de capacidad se hizo después de los 8 logins fallidos. Si cada `500` de BUG-11 hubiera dejado una transacción abierta, en un pool de 10 conexiones solo quedarían 2 libres, y varias de las 10 lecturas simultáneas habrían esperado segundos o fallado. Respondieron todas en < 700 ms, así que **se descarta una fuga parcial**, con tres supuestos que backend debe confirmar con la configuración, sin acceso a PostgreSQL:
  1. `pool.max` de Knex ≤ 10 (con un pool mayor, una fuga de 8 no se vería con 10 peticiones).
  2. `GET /environment-config/` consulta la base de datos en cada petición, sin caché (lo indica que cayera con `KnexTimeoutError` durante el incidente).
  3. Hay una sola instancia del backend detrás del balanceador.

**Conclusiones:**
- **Las tres llamadas aisladas terminaron sin retener conexiones.** Con el pool limpio, el listado de entidades (BUG-12, punto 3) falla en ~140 ms, el borrado permanente de usuarios (BUG-13) termina bien en 3,4 s y el alta de entidades (BUG-12) termina bien en 2,1 s. En ningún caso `environment-config/` se degradó, ni justo después ni a los 30 o 60 s.
- Ni `POST /entities/` ni `DELETE /users-data/{id}?force=true` reprodujeron el `524` de forma aislada. El `524` no es intrínseco a esos endpoints: lo más probable es que sea un síntoma de un pool ya degradado (las peticiones esperan una conexión libre hasta el timeout de Cloudflare) y no su causa.
- **Tampoco lo reproducen las tandas en paralelo:** ni las lecturas (hasta 10 simultáneas), ni los logins concurrentes que provocan BUG-11 (hasta 6), ni la prueba de capacidad posterior degradaron el pool limpio. Los `500` de BUG-11 no retienen conexiones (con los supuestos de arriba).
- **Hipótesis que sigue abierta:** saturación del pool bajo la carga mixta y sostenida de una corrida real de CI (varias suites que combinan login, lecturas y escrituras durante minutos), o una condición del 2026-12-16 que hoy no se repite, como las altas de `POST /entities/` que entonces sí se colgaban hasta el `524`. Una vez saturado el pool, las operaciones largas (alta de tablas, reasignación de `Owner`) se quedarían a medias con el `524`, lo que explicaría BUG-12 y BUG-13. **No está confirmada.**
- **Siguiente paso:** (1) que backend confirme los 3 supuestos de configuración (`pool.max`, caché de `environment-config/` y número de instancias); (2) ~~decidir si se ejecuta una corrida real de CI contra QA Regression~~: **hecho el 2026-12-17**, sin reproducir el error (ver el [Cierre del 2026-12-17](#cierre-del-2026-12-17--corridas-con-monitor-correcciones-verificadas-y-conclusión)). Backend no tiene acceso a `pg_stat_activity` ni `pg_locks` en QA Regression, así que la reproducción final en `localhost` se puede hacer con los scripts de [`Exploratory/knex-pool-probes/`](../../Exploratory/knex-pool-probes/), sin dependencias (Node 18+), que no imprimen credenciales ni tokens:
  - `node Exploratory/knex-pool-probes/concurrency-probe.mjs .env --base=http://localhost:3000 --target=entities-list|login --waves=2,4,6,10`
  - `node Exploratory/knex-pool-probes/capacity-probe.mjs --base=http://localhost:3000 --n=10`
- **Para backend (en `localhost` o donde haya acceso a PostgreSQL):** mirar `pg_stat_activity` (número de conexiones por estado, sobre todo `idle in transaction`, y la consulta que las originó) y `pg_locks` mientras corren los scripts o la suite de API, y comparar el tamaño del pool de Knex (`pool.max`) con el pico de peticiones concurrentes. Revisar también que todas las rutas de error liberen la transacción (`trx.rollback()` / `.transacting(trx)`), como sugiere el propio mensaje de Knex.
- **Observación menor de la Prueba 3:** el campo `id` se envió como `type: "integer"` y la respuesta lo devuelve como `type: "string"`, con `primaryKey: true` y `unique: true`. Hay que confirmar con backend si esa normalización es intencional.

### Cierre del 2026-12-17 — corridas con monitor, correcciones verificadas y conclusión

**Corridas reales de la suite con monitor.** Un proceso aparte hizo un solo `GET /api/v1/environment-config/` cada 5 s (timeout 10 s), con corte automático de la suite si fallaba, superaba los 3 000 ms o devolvía `KnexTimeoutError`. Las peticiones `fetch` de Node (login, helpers de API y limpieza) se registraron con su spec y su test; el tráfico del navegador no. Las tres corridas fueron secuenciales y contra QA Regression:

| Corrida (UTC) | Duración | Muestras del monitor | Mín · mediana · p95 · máx | `KnexTimeoutError` / `524` | Tests |
|---|---|---|---|---|---|
| Suite de API (`vitest run tests/APIs`), 16:33–16:34 | 61 s | 12/12 `200` | 111 · 181 · 341 · **341 ms** | 0 / 0 (323 requests: 3×`500` ya conocidos, Grupo 3, BUG-11 y BUG-10b) | 74 ✓ · 17 fallos esperados · 12 ✗ |
| E2E sin Studio (`--exclude tests/APIs/** --exclude tests/studio/**`), 16:36–16:58 | 21 min | 257/257 `200` | 120 · 171 · 375 · **1 727 ms** | 0 / 0 | 142 ✓ · 6 fallos esperados · 18 omitidos · 2 ✗ |
| Studio (`DATASCEND_ALLOW_SCHEMA_CHANGES=true`), 17:00–17:03 | 2 min 20 s | 27/27 `200` | 140 · 170 · 380 · **679 ms** | 0 / 0 (`POST /entities/` → `201` en 1,9 s) | 7 ✓ · 1 ✗ |

- En la E2E hubo tres picos aislados por encima de 1 s, todos bajo el umbral: 16:43:46 (1 165 ms, `roles.spec.ts`), 16:50:01 (1 491 ms, `reports.spec.ts`) y 16:53:31 (1 727 ms, `notifications.spec.ts`). La muestra siguiente volvió en cada caso a ~170 ms.
- Los `DELETE /users-data/{id}?force=true` de los `afterAll` (9 en total entre API y E2E) respondieron `204` en 2,7–3,2 s, sin el `524` de BUG-13.
- **Limpieza de Studio verificada por API** tras la corrida: 0 entidades `qa_e2e_ent_*` / `qa_e2e_rel_*`, 0 roles `qa_e2e_role_studio_*` y 0 categorías `qa_e2e_cat_studio_*`.

**Correcciones de backend confirmadas por la suite de API** (specs actualizados el 2026-12-17: los 6 casos pasaron de `it.fails` a `it` como regresiones, y `expectRejectedWithoutData` acepta `data` ausente o `[]`):
- **6 `it.fails` que ahora pasan** (`Expect test to fail`): los defectos están corregidos en QA Regression.
  - BUG-02c: `POST /users/refresh` con token malformado → `401`.
  - BUG-04c: `POST /users/logout` sin token → `401`.
  - BUG-01a: `GET /roles` con `limit` negativo o `page=0` → `400`, sin SQL.
  - BUG-01b: `GET /users` con columna de filtro inexistente → `400`, sin SQL.
  - BUG-01c: `GET /users/{id}` con id no-UUID → `400`/`404`, sin SQL.
  - BUG-01d: `GET /workflow/{id}` con id no-UUID → `400`/`404`, sin SQL.
- **3 correcciones más, ocultas por la aserción anterior** (BUG-02a `/users/me`, BUG-02b `/users/profile`, BUG-04b `/users/profile/api-keys`): sin token o con un Bearer malformado ya responden `401` (`No auth token` / `invalid token`). Sus `it.fails` seguían "fallando como se esperaba" solo porque el body trae `data: []`; al aceptar `[]` pasan, y se convirtieron también en `it.each` de regresión (2026-12-17).
- **6 `GET` con Bearer malformado** (`/users/`, `/roles/`, `/notifications`, `/notifications/unread-count`, `/workflow`, `/entities/?version=active`): ahora responden `401` correctamente, pero con `data: []` en el body, y la aserción `toBeFalsy()` de la suite rechaza el array vacío. Es un cambio de formato de la respuesta, no un defecto de seguridad: hay que ajustar la aserción.
- Los `500` de `GET /entities/` (paginado) y de `POST /users/login` (BUG-11) ya no incluyen el SQL ni el texto de la excepción.

**Fallos de UI, sin relación con el pool** (estado al cierre del 2026-12-17):
- `tests/users/users.spec.ts` (TC1524, TC1453 y TC1525): timeout esperando que el checkbox del rol `role_bef233a6-…` quede marcado. **Resuelto.**
  - La causa era el tope de administradores del ambiente, no un bug (ver [Nota de ambiente: tope de administradores](#nota-de-ambiente--tope-de-administradores-en-qa-regression-no-es-un-bug)).
  - Al resolverlo aparecieron fallos que hasta entonces no se veían; se corrigieron en los tests: lista de inactivos paginada, `domain` de `recordOwner` y permiso de notificaciones.
  - `users.spec.ts` pasa completo: 30 ✓ y 4 omitidos.
- `tests/categories/categories.spec.ts:281`: `visible: false` tras recargar. **Resuelto.** La columna "Visible" del listado pasó de checkbox a texto "Yes"/"No"; el page object lee ahora ambos formatos, y los 7 tests pasan.
- `tests/notifications/notifications.spec.ts` (TC1365, visto en un job de CI): `timeout waiting for response to browsingContext.navigate`. No se reprodujo en local; `onDashboard()` reintenta hasta 3 veces ante ese error.
- `tests/studio/studio.spec.ts:567` (QAA Test Case, alta de un registro por UI desde el menú lateral): `fill: element not found`. **Pendiente de analizar.**

**Conclusión del día:** con el pool limpio, nada reprodujo el `KnexTimeoutError`:
- las 3 llamadas aisladas;
- las tandas en paralelo de lecturas (hasta 10) y de logins (hasta 6);
- la prueba de capacidad;
- la suite de API completa;
- 21 min de E2E;
- Studio con altas reales de entidades.

Lo que distingue al 2026-12-16 es que entonces `POST /entities/` se colgaba hasta el `524` y dejaba entidades huérfanas, y hoy termina en ~2 s. Una explicación posible es que el redeploy, o la limpieza de las huérfanas, eliminó lo que retenía conexiones, pero sin los logs de backend de ese día no se puede confirmar. Si vuelve a ocurrir, los scripts de [`Exploratory/knex-pool-probes/`](../../Exploratory/knex-pool-probes/) y el monitor permiten fechar el momento exacto de la degradación.

### Nota de ambiente — tope de administradores en QA Regression (no es un bug)

Verificado el 2026-12-17 con una reproducción controlada (1 usuario temporal, borrado después con `force=true`):

| Llamada | Status | Body |
|---|---|---|
| `PUT /api/v1/roles/{Default role}/users/{id}` (rol con `isAdmin: false`) | `200` | `status_messages.user_added_to_role_successfully` |
| `PUT /api/v1/roles/{Administrator}/users/{id}` (`bef233a6-…`, `isAdmin: true`) | **`403`** | `{"error":true,"status":403,"message":"status_messages.max_admin_users_reached","errors":["network.forbidden"]}` |

- La licencia del tenant limita los usuarios con un rol de administrador. Hoy hay 3 administradores activos y no se puede asignar Administrator a nadie más. La UI no muestra ningún toast de error: el switch simplemente vuelve a desactivarse.
- Es un límite de configuración, no un defecto. Junto con `max_users_reached` (tope de usuarios de la licencia, ver BUG-13; TC1526 lo detecta con 8), condiciona qué pueden hacer las suites en este ambiente.
- **Cambio en la suite:**
  - `tests/users/users.spec.ts` ya no asigna "Administrator" a sus usuarios temporales. Usa un rol temporal no administrador, `qa_e2e_role_users_<ts>`, creado por API en el `beforeAll` con los permisos mínimos: `Create` y `Get Own` sobre la entidad de registros, y `Get Own` sobre `notification`.
  - En el `afterAll`, el rol se quita a los usuarios que aún lo tengan (`DELETE /roles/{roleId}/users/{userId}`) y después se borra. El backend no borra un rol con usuarios asignados: `403 "Cannot delete a role with user assigned."`.
  - Si una asignación de rol vuelve a fallar, `setRoleOrDomain` muestra el status y el body del PUT.
- **Hallazgos al cambiar de rol** (comportamiento esperado de la app, no son bugs):
  - Un rol sin permiso sobre `notification` recibe `403 "You don't have access to this entity: [Notification]"` en `GET /notifications`.
  - Al editar un usuario (`PUT /users/{id}`), su sesión se invalida (`401 login.invalid_token login.reauthenticate`).
  - Los registros de un owner inactivo siguen siendo legibles para el admin (`200`, con y sin header `domain`). Responden `404` si se piden con otro dominio del admin, o `403 "Domain is inactive"` si ese dominio está inactivo.

### Observación — información de infraestructura en el JWT (Baja)

El payload del `accessToken` (que solo está codificado en base64, no cifrado) incluye el objeto `user` completo y `loginInfo.remoteAddr` con una IP interna de la red de contenedores (`172.21.x.x`). Se recomienda reducir los claims a `sub` y `exp`, más los mínimos imprescindibles.


QA Validation Summary — Auth Guard Enforcement & Runtime Error Sanitization (QA2)

Environment: QA2 ([https://qa2.datascend.net](https://qa2.datascend.net))

Validation Date: December 16, 2026

Status: PASSED — Ready for Closure

Verification Summary
Re-tested /users/me, /users/profile, and /users/refresh in an Incognito session (with credentials: 'omit') using missing Authorization headers, empty Bearer values, malformed tokens, and invalid JWT signatures. The authentication guard now rejects all unauthenticated or malformed requests with 401 Unauthorized before reaching controller logic, completely eliminating HTTP 500 responses and internal TypeError variable leaks (r.id, e.user.id, s.loginInfo).

Executed Test Cases (9/9 Passed)

TC 01 — GET /api/v1/users/me (No Authorization header): → 401 Unauthorized (No runtime/stack leak)

TC 02 — GET /api/v1/users/me (Bearer malformed_token): → 401 Unauthorized (No runtime/stack leak)

TC 03 — GET /api/v1/users/profile (No Authorization header): → 401 Unauthorized (No runtime/stack leak)

TC 04 — GET /api/v1/users/profile (Bearer malformed_token): → 401 Unauthorized (No runtime/stack leak)

TC 05 — POST /api/v1/users/refresh (Bearer malformed_token): → 401 Unauthorized (No runtime/stack leak)

TC 06 — POST /api/v1/users/refresh (No Authorization header): → 401 Unauthorized (No runtime/stack leak)

TC 07 — GET /api/v1/users/me (Empty Bearer  header): → 401 Unauthorized (No runtime/stack leak)

TC 08 — GET /api/v1/users/me (Invalid JWT signature): → 401 Unauthorized (No runtime/stack leak)

TC 09 — GET /api/v1/users/profile (Invalid JWT signature): → 401 Unauthorized (No runtime/stack leak)

Regression Check

Verified authenticated sessions continue receiving 200 OK on /users/me and /users/profile without regressions.

Conclusion: Authentication middleware validation and error sanitization are working as expected across all critical user endpoints. Moving ticket to Verified / Done.





Hola equipo, actualización urgente sobre QA Regression (qaregression.datascend.net):

El ambiente quedó completamente bloqueado porque se agotó el pool de conexiones de Knex hacia PostgreSQL; ahora incluso login y environment-config/ están devolviendo HTTP 500 con esta traza:

JSON
{
  "error": true,
  "status": 500,
  "type": "KnexTimeoutError",
  "message": "Knex: Timeout acquiring a connection. The pool is probably full. Are you missing a .transacting(trx) call?"
}
Para destrabarlo necesitamos:

Reiniciar el servicio/contenedor de backend en QA Regression para liberar las conexiones colgadas del pool de Knex/PostgreSQL.

Eliminar directamente en metadata los 9 registros huérfanos que originaron los locks y el 500 (TypeError) en GET /api/v1/entities/:

3 entidades sin tabla física (BUG-12): 1c240710-1461-4563-af1e-de054f79449e, a5d27397-5b1b-4eb6-a970-d2baaee8a8a7, 309f7bcc-f2c9-4ff9-88fc-9f80c6b6ebc2

6 usuarios temporales inactivos (BUG-13): 5e106970-f7a2-47ae-84d2-6b623f5624c8, f3b8d470-b146-48c1-b6c2-fa53b93bec9e, 3becd6bb-9bb6-4c64-aa45-7e376fc995ff, 5bc93f69-ca6c-48e5-a9b5-bdf1efa0988d, db75056e-9881-4850-aa55-867bcf5d9cd3, cee3b8ff-4061-41a5-93ac-49ed8ac44080