# BúhoLex — Plataforma Jurídica y Profesional Digital

BúhoLex es una plataforma jurídica y profesional digital desarrollada por EMCCON. Su arquitectura comprende una superficie pública institucional e informativa, un backoffice interno de operadores (`/admin`) y el **Espacio Virtual Inteligente del Usuario (EVII, `/app`)**, cuyo agente jurídico cognitivo de cara al usuario es **MisharuDeep**, sustentado internamente por el motor de razonamiento y control transaccional **Hermes**.

- **Repositorio canónico**: `C:\Projects\Buholex-rev\WebBuholex`
- **Rama canónica**: `main`
- **HEAD en repositorio**: `3aa6842eba0bc07ce7bf38613ca425f19aebc4c5` (`3aa6842` — `feat(hermes): implement typed commercial waiver repository and transaction foundation`)
- **Estado de código y repositorio**: `COMMITTED` (el paquete PKG2-P2 se encuentra formalmente commiteado en el HEAD `3aa6842`)
- **Baseline documental auditado**: arquitectura MisharuDeep/EVII/Hermes sincronizada con el commit de código `3aa6842`; la trazabilidad de su incorporación se consulta en el historial Git.
- **Baseline de producción**: `5763c5a` (deployment verificado e independiente en `https://www.buholex.com`; el HEAD actual no está desplegado)
- **Dominio canónico de Production**: `https://www.buholex.com` (Proyecto Vercel: `webbuholex-nuevo`)

---

## 1. Identidad de Producto y Fronteras de Sistema

Para preservar la coherencia arquitectónica y evitar distorsiones de marca o alcance:

1. **BúhoLex**: Es la plataforma jurídica integral y la marca institucional del ecosistema.
2. **Espacio Virtual Inteligente (EVII, `/app`)**: Es el área privada y autenticada de trabajo del cliente, donde residen sus proyectos, conversaciones, mensajes cifrados y herramientas de análisis.
3. **MisharuDeep**: Es la **identidad de producto del agente jurídico cognitivo** visible al usuario (`/app/asistente/`). Procesa consultas legales, contextualiza proyectos y cita fuentes verificadas.
4. **Hermes**: Es el **motor interno de razonamiento, control transaccional, contabilidad de cuotas y despacho de proveedores** (`lib/hermes/`, `hermes_control`). Hermes es el sustrato de ejecución y gobernanza, nunca la marca o identidad del agente de cara al usuario final.
5. **LitisBot**: Es un producto y plataforma LegalTech **independiente** (ADR-032). No se comercializa, anuncia ni aloja dentro del flujo principal de BúhoLex.
6. **`/asistente` (Público) vs `/app/asistente` (EVII)**:
   - `/asistente`: Página informativa institucional de orientación preliminar (`Estado: En preparación`). No ejecuta LLMs ni consume cuotas (ADR-033).
   - `/app/asistente`: Interfaz conversacional privada de **MisharuDeep** (`HermesAssistantInterface`), autenticada, con soporte de contextos duales (`general` vs `project`), mensajes cifrados con AES-256-GCM y control transaccional estricto.

---

## 2. Estado General de la Arquitectura y Despliegue

| Componente / Dimensión | Estado de Evidencia | Realidad Técnica en el Repositorio |
| :--- | :--- | :--- |
| **Superficie Pública y Cumplimiento Legal (`L1`)** | `PRODUCTION-VERIFIED` | Desplegado y verificado en `webbuholex-nuevo` (`https://www.buholex.com`). Términos V1.0, Privacidad V1.0, Cookies V1.0 (timestamp `2026-10-28T22:15:28-05:00`), Libro de Reclamaciones V2. |
| **Crawlability Foundation (`SEO-2A`)** | `PRODUCTION-VERIFIED` | `robots.txt` (`Allow: /`, `Disallow: /app/, /admin/, /editorial/, /api/, /auth/`), `sitemap.xml`, `X-Robots-Tag: noindex, nofollow, noarchive` verificado físicamente con `HTTP 307` en `/app` y `/admin`. |
| **Jurisprudencia Pública (Carril A)** | `PRODUCTION-VERIFIED` (Piloto) | Ingesta canónica en producción con piloto real `1417-2005-AA/TC`. Hub `/jurisprudencia` y `/jurisprudencia/[slug]` operativos. Publicación dinámica institucional completa: `COMMITTED` / pendiente verificación E2E viva. |
| **Interpretación Jurisprudencial Hermes (Carril B)** | `LAB-VERIFIED` / `COMMITTED` | `POST /api/jurisprudence/interpret` operativo con OpenAI (`gpt-6.1-sol`), grounding verbatim, binding de anclas `A1.13B` y capa de control `hermes_control` (migraciones 0041–0043). |
| **Fundación de Workspace Privado (EVII-01A/B)** | `COMMITTED` / `LAB-VERIFIED` | Esquema `workspace_private` (migraciones 0045–0054). Entidades `projects`, `conversations`, `messages`. Cifrado AES-256-GCM obligatorio en reposo para mensajes (cero texto plano). Claves foráneas compuestas anti-suplantación. |
| **Orquestación Conversacional TX1/TX2/TX3** | `COMMITTED` / `LAB-VERIFIED` | `PostgresWorkspaceConversationOrchestrator` y `PostgresWorkspaceCrossSchemaCoordinator`. Transacciones atómicas de reserva (TX1), despacho durable CAS a proveedor (TX2), y finalización criptográfica con compromiso de cuota (TX3). Replay idempotente fiel sin re-invocación a LLM. |
| **Interfaz Conversacional MisharuDeep (UI)** | `COMMITTED` / `LAB-VERIFIED` | `HermesAssistantInterface` en `/app/asistente` y `HermesProjectsManager` en `/app/proyectos`. Suite E2E de navegador autenticado en `tests/e2e/hermes/hermes-authenticated-browser.e2e.ts`. |
| **Proveedor Conversacional en Producción/Staging** | `BLOCKED` (Falta Proveedor) | El runtime prohíbe terminantemente `SimulatedWorkspaceConversationProvider` en producción/staging (`resolveWorkspaceConversationProviderPolicy`). Requiere cablear un adaptador LLM real autorizado para conversaciones de workspace. |
| **Resoluciones Administrativas Hermes** | `COMMITTED` / `LAB-VERIFIED` | `hermes_control.administrative_resolutions` (migración 0056) y runtime fail-closed (`POST /api/admin/hermes/resolutions`). Verificador `FailClosedHermesEvidenceVerifier` rechaza evidencia externa no conectada. |
| **Dispensas Comerciales Dual-Control (PKG-2)** | `COMMITTED` (P1 y P2) / `LAB-VERIFIED` | Migraciones 0057–0058 (`d37531e`) y repositorio tipado `HermesCommercialWaiverRepository` (`3aa6842`). Roles aislados `hermes_waiver_*`, `hermes_control_audit_owner`. 30 tests unitarios en memoria pasando; gate físico aislado en PG17 previamente reportado como superado. Sin cableado al coordinador positivo ni exposición HTTP. |
| **Billetera Comercial / Pagos Usuario Hermes** | `PLANNED` | `hermes_control` gestiona cuotas técnicas (`subject_entitlements`, `subject_quota_usage`). No existe billetera de recarga de saldo ni pasarela de compra de créditos para usuarios finales en `/app`. |

---

## 3. Arquitectura del Sistema y Flujo Transaccional

### 3.1 Diagrama de Dependencias y Fronteras

```mermaid
flowchart TD
    subgraph PublicZone ["Superficie Pública (buholex.com)"]
        PublicWeb["Next.js Pages (/, /servicios, /asistente)"]
        PublicJuris["Jurisprudencia Pública (/jurisprudencia/[slug])"]
        Complaints["Libro de Reclamaciones (/libro-de-reclamaciones)"]
    end

    subgraph AuthBoundary ["Frontera de Identidad y Sesión"]
        SessionMgr["getWorkspaceSession (Supabase Auth / Auth0)"]
        SubjectRepo["hermes_control.subject_identities (Mapeo canónico UUID)"]
    end

    subgraph EVII ["Espacio Virtual Inteligente (/app)"]
        UI_MisharuDeep["MisharuDeep UI (/app/asistente)"]
        UI_Projects["Gestor de Proyectos (/app/proyectos)"]
        HermesClient["Hermes Client (Fetch autenticado)"]
        API_Conv["POST /api/workspace/conversation"]
        API_Projects["/api/workspace/projects & conversations"]
    end

    subgraph RuntimeEngine ["Motor Hermes & Coordinador Transaccional"]
        Orchestrator["PostgresWorkspaceConversationOrchestrator"]
        CrossCoordinator["WorkspaceCrossSchemaCoordinator"]
        TX1["TX1: Reserva de Cuota & Mensaje Usuario"]
        TX2["TX2: CAS Lease & Despacho At-Most-Once"]
        TX3["TX3: Compromiso & Mensaje Asistente Cifrado"]
        LLMProvider["LLM Provider (Simulado en dev/test; Pendiente en prod)"]
    end

    subgraph DatabaseStorage ["PostgreSQL (Schemas Aislados con Roles NOLOGIN)"]
        WPrivate["workspace_private\n(projects, conversations, messages AES-256-GCM)"]
        HControl["hermes_control\n(subject_identities, entitlements, quota_usage, leases, analysis_operations)"]
        HAdmin["hermes_control.administrative_resolutions\n& commercial_waiver_approvals"]
    end

    PublicWeb --> SessionMgr
    PublicJuris --> SessionMgr
    UI_MisharuDeep --> HermesClient
    UI_Projects --> HermesClient
    HermesClient --> API_Conv
    HermesClient --> API_Projects
    API_Conv --> SessionMgr
    SessionMgr --> SubjectRepo
    API_Conv --> Orchestrator
    Orchestrator --> CrossCoordinator
    CrossCoordinator --> TX1
    CrossCoordinator --> TX2
    CrossCoordinator --> TX3
    TX1 --> HControl
    TX1 --> WPrivate
    TX2 --> LLMProvider
    TX3 --> HControl
    TX3 --> WPrivate
```

### 3.2 Ciclo de Vida Transaccional (TX1 -> TX2 -> TX3)

1. **TX1 (Reserva Atómica y Registro Inicial)**:
   - Rol de base de datos: `workspace_coordinator_runtime`.
   - Verifica existencia y estado activo del sujeto en `hermes_control.subject_entitlements`.
   - Evalúa disponibilidad de cuota en `hermes_control.subject_quota_usage` e incrementa `reserved_units`.
   - Cifra el mensaje del usuario con AES-256-GCM y lo persiste en `workspace_private.messages`.
   - Crea la operación en `hermes_control.analysis_operations` con estado `reserved`.
   - Emite un `executionToken` criptográfico vinculado al par `(operationId, subjectId)`.
2. **TX2 (Despacho Protegido con CAS Lease)**:
   - Verifica de manera atómica (Compare-And-Swap) que la operación continúe en `reserved`.
   - Registra el lease de concurrencia en `hermes_control.concurrency_leases` con expiración estricta (TTL).
   - Transiciona el estado a `provider_dispatch_started` e incrementa `provider_daily_usage`.
   - **Despacha hacia el proveedor LLM fuera de la transacción de base de datos** para evitar bloqueos prolongados.
   - Garantiza semántica *at-most-once*: ante fallas no controladas, la operación queda en `outcome_unknown`, requiriendo reconciliación cron o administrativa sin duplicar llamadas.
3. **TX3 (Finalización Atómica y Cierre de Ciclo)**:
   - Rol de base de datos: `workspace_coordinator_runtime`.
   - Valida el `executionToken` y la propiedad del sujeto.
   - Si la conversación fue cancelada o marcada para eliminación durante el vuelo del modelo, se ejecuta *drain-discard* (se contabiliza el costo pero se descarta la respuesta).
   - Cifra la respuesta de MisharuDeep con AES-256-GCM y la persiste en `workspace_private.messages`.
   - Transiciona la operación en `hermes_control.analysis_operations` a `completed_success`.
   - Liquida la cuota: decrementa `reserved_units` e incrementa `committed_units`.
   - Libera el lease en `hermes_control.concurrency_leases`.
4. **Manejo de Replay e Idempotencia**:
   - Reenvíos con la misma cabecera `Idempotency-Key` devuelven fielmente la respuesta ya descifrada sin re-invocar al LLM.
   - Solicitudes concurrentes en vuelo reciben `HTTP 409 Conflict` con directiva de espera.

---

## 4. Estado de Base de Datos, Esquemas y Migraciones

El repositorio contiene **59 migraciones canónicas** en `database/migrations/` (`0000_lowly_kat_farrell.sql` hasta `0058_hermes_commercial_waiver_role_isolation.sql`).

### 4.1 Esquemas Principales
- `complaints_private`: Libro de reclamaciones y auditoría.
- `authorization`: Operadores internos, roles y asignación de capacidades administrativas.
- `payments_private` / `payment_quotes`: Cotizaciones y pasarela de órdenes (Culqi).
- `jurisprudence_internal`: Modelos internos de ingesta, expedientes editoriales y autorización institucional.
- `jurisprudence_public`: Proyección pública optimizada para lectura, búsqueda y rate limiting por HMAC.
- `hermes_control`: Mapeo de sujetos, derechos (`subject_entitlements`), cuotas (`subject_quota_usage`), operaciones de análisis (`analysis_operations`), leases, límites diarios, resoluciones administrativas (`administrative_resolutions`) y dispensas comerciales dual-control (`commercial_waiver_approvals`, `commercial_waiver_approval_events`).
- `workspace_private`: Proyectos (`projects`), hilos conversacionales (`conversations`) y mensajes cifrados (`messages`).

### 4.2 Roles de Ejecución Mínimo Privilegio (NOLOGIN, via `SET LOCAL ROLE`)
- `workspace_coordinator_runtime`: Rol de coordinación cruzada autorizado exclusivamente sobre las tablas acopladas de `workspace_private` y `hermes_control`.
- `workspace_private_runtime`: Operaciones directas sobre el espacio privado del usuario.
- `hermes_control_runtime` / `hermes_control_admin_runtime`: Control de cuotas y liquidación administrativa.
- `hermes_waiver_requester_runtime`: Rol específico de solicitud de dispensas comerciales (`0058`).
- `hermes_waiver_approver_runtime`: Rol específico de aprobación dual-control de dispensas comerciales (`0058`).
- `hermes_control_audit_owner`: Rol propietario de la función de trigger de auditoría de dispensas (`0058`), con permisos estrictos de inserción en el ledger inmutable de eventos.

---

## 5. Paquete PKG2-P2 (Implementación y Cierre en Git — HEAD 3aa6842)

El paquete **PKG2-P2** (`feat(hermes): implement typed commercial waiver repository and transaction foundation`) se encuentra **COMMITTED** en el HEAD `3aa6842eba0bc07ce7bf38613ca425f19aebc4c5`, conteniendo exactamente los tres archivos validados:
- `lib/hermes/control/hermes-commercial-waiver-contracts.ts` (blob `7f9485f33fe14daeceac68de91cc7a9828791426`)
- `lib/hermes/control/hermes-commercial-waiver-repository.ts` (blob `0374087d73c6562af81c1c0c16f376dc1c0ea733`)
- `tests/hermes-commercial-waiver-repository.test.ts` (blob `590a77fcdbe2860addb8b28be4a9b965676e4633`)

**Evidencia y Estado de Verificación**:
- `COMMITTED / SOURCE REVIEW PASSED / ISOLATED POSTGRESQL 17 PHYSICAL GATE PREVIOUSLY REPORTED AS PASSED`.
- 30 pruebas unitarias en memoria pasando en `tests/hermes-commercial-waiver-repository.test.ts`.
- Validación estática de tipos sin aserciones inseguras (`as any`, `@ts-ignore`).
- Preservación estricta de `FailClosedHermesEvidenceVerifier` y cero acoplamiento prematuro al coordinador de liquidación positiva.
- Invariante de aislamiento: el paquete no expone endpoints HTTP ni modifica la autoridad de los coordinadores en vuelo.
- Paquetes posteriores PKG-3 a PKG-5 no están autorizados de forma anticipada.

---

## 6. Comandos de Validación Local

```bash
# Instalación de dependencias (fuera del sandbox si se añaden paquetes)
pnpm install

# Verificación estática y de tipos
pnpm lint
pnpm typecheck

# Suite de pruebas unitarias seguras (sin acceso a base de datos externa ni red)
pnpm test tests/hermes-commercial-waiver-repository.test.ts --run
pnpm test tests/hermes-administrative-contracts.test.ts --run
pnpm test tests/hermes-commercial-waiver-dual-control-schema.test.ts --run
pnpm test tests/hermes-commercial-waiver-role-isolation-schema.test.ts --run

# Compilación de producción
pnpm build
```

---

## 7. Reglas de Gobernanza Git y Gravity (Obligatorio)

El desarrollo del proyecto opera bajo un modelo de gobernanza estricto entre el agente de IA (**Gravity**) y el operador humano:

### 7.1 Rol y Restricciones de Gravity (IA)
- **Gravity audita, implementa, prueba, corrige y reporta** exclusivamente dentro del alcance autorizado en cada instrucción.
- **Gravity deja siempre los cambios en el working tree** para revisión humana previa.
- **NUNCA ejecuta** operaciones no autorizadas de `git add`, `git commit` ni `git push`.
- **NUNCA ejecuta** `git add .` (`NEVER USE git add .`).
- **NUNCA ejecuta** mutaciones ni despliegues no autorizados en infraestructura de STAGING ni de PRODUCTION, bases de datos remotas, Vercel, Supabase, Auth0, Culqi, migraciones de base de datos ni modificaciones de secretos o configuración de entorno.
- **NUNCA ejecuta** resets globales destructivos, comandos de limpieza indiscriminada (`git clean`) ni restauraciones destructivas (`git restore`) que descarten trabajo no respaldado.
- **NUNCA introduce** supresiones inseguras de TypeScript (`@ts-ignore`, `@ts-nocheck`, `as any`, casts infundados o escapes de tipos) en el código de producción.

### 7.2 Flujo Obligatorio del Operador Humano
1. **Revisar el informe de Gravity**: evaluar los archivos modificados, pruebas reportadas y conclusiones.
2. **Inspeccionar el working tree**: ejecutar `git status` y `git diff` para revisar cada línea modificada.
3. **Staging manual, selectivo y explícito**: agregar únicamente los archivos validados de forma individual (`git add <archivo>`).
4. **Revisión del índice**: ejecutar `git diff --cached` y `git diff --cached --check` para verificar exactamente qué se incluirá en el commit.
5. **Ejecutar validaciones locales**: `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` según corresponda.
6. **Commit manual**: el operador humano redacta el mensaje de commit y efectúa el commit final.

---

## 8. Riesgos Arquitectónicos Conocidos y Próximos Hitos

### 8.1 Riesgos / Bloqueos (P0 / P1 / P2)
- **P0 — Falta de Adaptador LLM Real para Conversaciones**: `SimulatedWorkspaceConversationProvider` está aislado y bloqueado en producción/staging por diseño. Para desplegar MisharuDeep conversacional en `/app/asistente`, se debe implementar y autorizar un adaptador real (ej. OpenAI/Anthropic con grounding y filtrado de prompts) conectado a `PostgresWorkspaceConversationOrchestrator`.
- **P1 — Billetera de Usuario y Recarga Inexistentes**: No existe un modelo de saldo/créditos de usuario final monetizable ni pasarela de pago para compra de cuotas de Hermes. El sistema opera actualmente con `monthly_quota` administrativa en `hermes_control.subject_entitlements`.
- **P2 — Exposición Administrativa de Dispensas (PKG-3 Pendiente)**: Con PKG2-P2 formalmente commiteado, el repositorio tipado existe pero permanece desacoplado del flujo HTTP externo. La exposición de endpoints administrativos (`PKG-3`, `/api/admin/hermes/waivers`) requiere diseño y autorización explícita independiente.

### 8.2 Siguiente Hito Recomendado
- **Cierre formal de PKG2-P2 en Git alcanzado** (`3aa6842`).
- **Definición de PKG-3**: Exposición HTTP controlada para el flujo de dispensas comerciales en `/api/admin/hermes/waivers` con doble operador autenticado (sujeto a autorización independiente).
- **Diseño del Adaptador LLM Conversacional Real** para MisharuDeep en EVII, como prioridad independiente con su propio gate de arquitectura, reemplazando el simulador en entornos no-locales. (Nota: no confundir con EVII-05, que en el Master Plan corresponde a Proyectos).

---

## 9. Documentación Técnica Canónica (Fuentes de Verdad)

### 9.1 Arquitectura, Identidad y Fronteras de Seguridad
- Resumen del Sistema: [docs/architecture/system-overview.md](docs/architecture/system-overview.md)
- Arquitectura Owl, Hermes, MisharuDeep y EVII: [docs/architecture/owl-hermes-architecture.md](docs/architecture/owl-hermes-architecture.md)
- Fronteras de Seguridad, Roles PostgreSQL y Cifrado AES-256-GCM: [docs/architecture/security-boundaries.md](docs/architecture/security-boundaries.md)
- Arquitectura de Autenticación y Áreas Privadas: [docs/auth-boundary-architecture.md](docs/auth-boundary-architecture.md)
- Guard de Rutas Privadas (`/app` y `/admin`): [docs/workspace-route-guard.md](docs/workspace-route-guard.md)
- Fronteras de Acceso del Producto: [docs/access-boundaries.md](docs/access-boundaries.md)
- Navegación Pública, Privada (`/app`) y Backoffice (`/admin`): [docs/public-workspace-navigation.md](docs/public-workspace-navigation.md)
- Contrato Funcional del Asistente Legal (MisharuDeep): [docs/assistant-functional-contract.md](docs/assistant-functional-contract.md)
- Roadmap Técnico y Dirección Funcional Preliminar de Hermes: [docs/roadmap/technical-roadmap.md](docs/roadmap/technical-roadmap.md)

### 9.2 Jurisprudencia (Carriles A y B)
- Arquitectura de Jurisprudencia: [docs/architecture/jurisprudence-architecture.md](docs/architecture/jurisprudence-architecture.md)
- Estado Detallado de Jurisprudencia: [docs/jurisprudence/current-status.md](docs/jurisprudence/current-status.md)
- Ingestión Oficial de Jurisprudencia: [docs/jurisprudence/official-ingestion.md](docs/jurisprudence/official-ingestion.md)
- Pipeline de Publicación de Jurisprudencia: [docs/jurisprudence/publication-pipeline.md](docs/jurisprudence/publication-pipeline.md)

### 9.3 Servicios, Libro de Reclamaciones y Analítica
- Estado Detallado de Servicios y Reencuadre `DEMAND-1`: [docs/services/current-status.md](docs/services/current-status.md)
- Libro de Reclamaciones y Release Productivo (`L1`): [docs/complaints-production-release.md](docs/complaints-production-release.md)
- Analítica Web y Modelo de Eventos: [docs/analytics-event-model.md](docs/analytics-event-model.md)

### 9.4 Freezes Históricos y Diseños Específicos de Hermes
- Congelamiento A2 de Hermes: [docs/hermes/HERMES-PROD-A2-FREEZE.md](docs/hermes/HERMES-PROD-A2-FREEZE.md)
- Congelamiento A2.4 de Hermes: [docs/hermes/HERMES-PROD-A2.4-FREEZE.md](docs/hermes/HERMES-PROD-A2.4-FREEZE.md)
- Diseño A2.5 de Hermes: [docs/hermes/HERMES-PROD-A2.5-DESIGN.md](docs/hermes/HERMES-PROD-A2.5-DESIGN.md)
- Controles de Seguridad A3.1 de Hermes: [docs/hermes/HERMES-PROD-A3.1-CONTROLS-DESIGN.md](docs/hermes/HERMES-PROD-A3.1-CONTROLS-DESIGN.md)
