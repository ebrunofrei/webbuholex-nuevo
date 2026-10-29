# Owl, Hermes & Espacio Virtual Inteligente Architecture

Este documento establece el estado arquitectónico real en código al `HEAD 5763c5a` (`C:\Projects\Buholex-rev\WebBuholex`, rama `main`) y la dirección funcional aprobada para **Hermes** como núcleo del **Espacio Virtual Inteligente (`/app`)**, diferenciando estrictamente lo **EXISTENTE / IMPLEMENTADO**, lo **PARCIAL**, lo **PLANEADO** y los antecedentes que requieren verificación o reconciliación técnica (`NEEDS_VERIFICATION`).

---

## 1. Decisión Funcional Principal: Hermes como Sistema Operativo Cognitivo

Por decisión funcional aprobada de producto:

- **Hermes NO será simplemente un chatbot ni una página aislada.**
- **Hermes será progresivamente el SISTEMA OPERATIVO COGNITIVO del Espacio Virtual Inteligente (`/app`).**
- Toda la complejidad técnica (orquestación de modelos, fronteras de contexto, verificación de citas, control de cuotas, indexación y ejecución de herramientas) deberá quedar detrás de Hermes.
- El usuario interactuará principalmente con:
  - conversación;
  - proyectos;
  - documentos;
  - conocimiento;
  - jurisprudencia;
  - herramientas;
  - automatizaciones;
  - agentes;
  - futuras capacidades profesionales.
- Hermes podrá progresivamente orquestar dichas capacidades sin obligar al usuario a navegar por módulos técnicos separados.

> [!IMPORTANT]
> **Regla de Honestidad Documental**: Esta es la dirección funcional aprobada para el desarrollo del Espacio Virtual Inteligente. **No todas estas capacidades están implementadas al `HEAD 5763c5a`.** La tabla siguiente clasifica el estado real de cada componente en el repositorio canónico.

---

## 2. Clasificación Estricta de Capacidades al `HEAD 5763c5a`

| Capacidad / Componente | Estado en `WebBuholex` (`5763c5a`) | Realidad en el Código Actual |
| :--- | :--- | :--- |
| **Owl Admission (`POST /api/owl/admission`)** | `EXISTENTE (SIMULADO)` | Flujo estructural `OwlAnalysisEntry -> POST /api/owl/admission -> simulateOwlOrchestration`; no ejecuta un LLM real ni persiste conversaciones. |
| **Hermes — Interpretación Jurisprudencial (`POST /api/jurisprudence/interpret`)** | `EXISTENTE / VERIFICADO` | Runtime real (`HERMES-PROD-A2` a `A3.1`): adaptador OpenAI (`gpt-6.1-sol`), grounding verbatim exacto, `A1.13B` reference binding, resolución exclusiva por slug público y panel frontend en `/jurisprudencia/[slug]`. |
| **Capa de Control Hermes (`hermes_control` en PostgreSQL)** | `EXISTENTE / VERIFICADO` | Migraciones `0041`–`0043` y `lib/hermes/control/*`: `subject_identities`, `subject_entitlements`, `subject_quota_usage`, `analysis_operations`, `concurrency_leases`, `provider_daily_usage`, lease fencing y cron reconciliador (`/api/internal/cron/hermes-reconciliation`). |
| **Preservación de Intención post-Login (`returnTo`)** | `EXISTENTE / VERIFICADO` | `HERMES-PROD-A2.4`: `sanitizeSafeReturnTo` admite `/app`, `/app/*`, `/admin`, `/admin/*` y `/jurisprudencia/<slug>?intent=analyze` sin exponer IDs canónicos ni auto-disparar gasto en el montaje. |
| **Área Privada `/app` (Espacio Virtual Inteligente)** | `PARCIAL (SHELL + GUARD)` | El shell autenticado de `/app` está protegido por `middleware.ts` y `app/app/layout.tsx` (`HTTP 307` verificado en Production). Las diez rutas funcionales representadas en `workspaceNavigation` renderizan actualmente `WorkspacePlaceholder`; el árbol `/app` contiene además rutas especiales de compatibilidad/autorización (`/app/reclamos`, `/app/reclamos/[complaintId]`, `/app/admin/sandbox/culqi-token`) que son guards/redirecciones server-side y no vistas `WorkspacePlaceholder`. |
| **Conversación Persistente Multi-Turno en `/app` (`ConversationState`)** | `PENDIENTE EN WEBBUHOLEX` | No implementada aún en `WebBuholex`. Ver sección 4 sobre reconciliación con el antecedente `A0.4B — ConversationState Transaction`. |
| **Proyectos y Documentos Operativos en `/app` (`CP4.*`)** | `PENDIENTE EN WEBBUHOLEX` | En `WebBuholex` (`/app/proyectos`, `/app/documentos`) solo existen placeholders. Ver sección 5 sobre reconciliación con el antecedente `CP4.87–CP4.88` / `CP4.*`. |
| **Jurisprudencia como Herramienta / RAG Integrado en Conversación Hermes** | `PLANEADO` | Hoy Hermes analiza una resolución pública individual vía `/api/jurisprudence/interpret`. Su invocación como herramienta conversacional/RAG dentro de `/app` es dirección futura (Hermes V1+). |
| **Circuito de Consumo Medido, Créditos, Wallet y Recarga/Pago** | `PLANEADO / PENDIENTE` | `hermes_control` modela cuotas por unidad para interpretación jurisprudencial; no existe aún wallet de créditos de usuario ni pasarela de recarga integrada para Hermes en `/app`. |
| **Automatizaciones, Agentes y Verticales Profesionales Multidisciplinarios** | `PLANEADO` | Dirección funcional preliminar para Hermes V1.5, V2, V2.5 y V3. |

---

## 3. Arquitectura Implementada de Hermes al `HEAD 5763c5a`

### 3.1 Pipeline de Interpretación Jurisprudencial (`HERMES-PROD-A2` / `A2.4` / `A2.6`)
```text
Client (/jurisprudencia/[slug] -> JurisprudenceAnalysisPanel)
  -> POST /api/jurisprudence/interpret { slug } + Header Idempotency-Key
  -> Server-Side Auth Session Gate (getWorkspaceSession: Supabase Auth | Auth0)
  -> Strict Body & Origin Validation
  -> Public Slug Resolver (jurisprudence_public.jurisprudence_published_records ONLY)
  -> Rate Limiter (jurisprudence_public.jurisprudence_rate_limits: IP HMAC + Global)
  -> Hermes Control Layer (hermes_control.*)
  -> JurisprudenceInterpretationOrchestrator
  -> OpenAI Hermes Adapter (model port)
  -> Structured Output Validation + Verbatim Quote Grounding + A1.13B Numeric Anchor Binding
  -> Safe Public Response (verificationStatus: "machine_generated_unverified", sin recordId/recordVersion)
```

### 3.2 Principios Inmutables de Gobernanza Cognitiva
- `LLM proposes`
- `Application verifies`
- `Domain decides`
- `Guards permit or reject`
- `LLM citation != verified citation`

---

## 4. Reconciliación Técnica: `A0.4B — ConversationState Transaction` y Conexión con Hermes V1

### 4.1 Conexión Conceptual con el Espacio Virtual Inteligente
`ConversationState` **no debe tratarse como un desarrollo aislado sin relación con el Espacio Virtual Inteligente**. Dentro de la arquitectura objetivo de BúhoLex, la transacción de estado conversacional constituye la base de persistencia, idempotencia y despacho seguro para las conversaciones multi-turno con y sin adjuntos de **Hermes V1** dentro de `/app`.

### 4.2 Auditoría y Estado Reconciliado al `HEAD 5763c5a` (`C:\Projects\Buholex-rev\WebBuholex`)

Los objetivos conocidos de la línea técnica **`A0.4B — ConversationState Transaction`** son:
- idempotencia con y sin adjuntos;
- `userMessageId` generado server-side;
- `ConversationState` owner-scoped y session-aware;
- milestone `CONVERSATION_SAVED`;
- claim atómico CAS → `PROVIDER_STARTED`;
- `executionToken`;
- replay de estado `SAVED` sin repetir reasoning;
- garantía *at-most-once dispatch* hacia el proveedor;
- si alcanza `PROVIDER_STARTED` y luego falla: `409` / outcome unknown;
- V2: cifrado obligatorio y prohibición de texto plano en almacenamiento documental (`no plaintext Mongo`).

Al contrastar estos objetivos contra el código físico del repositorio canónico `C:\Projects\Buholex-rev\WebBuholex` (`HEAD 5763c5a`), el estado exacto es el siguiente:

1. **IMPLEMENTADO Y VERIFICADO en `WebBuholex` (equivalente en el carril de operaciones de análisis jurisprudencial `hermes_control` sobre PostgreSQL)**:
   - Idempotencia por operación (`Idempotency-Key` + `UNIQUE(subject_id, idempotency_key)` en `hermes_control.analysis_operations`);
   - Aislamiento owner-scoped mediante `subject_id` interno vinculado a `(provider, provider_subject_id)` en `hermes_control.subject_identities`;
   - Máquina de estados server-side (`reserved` → `provider_dispatch_started` → `completed_success` | `completed_validation_failure` | `completed_grounding_failure` | `outcome_unknown` | `released`);
   - Transacción atómica de frontera antes del proveedor (`provider_daily_usage` + marca durable `provider_dispatch_started`) que garantiza *at-most-once provider dispatch*;
   - Fenced terminal finalization por lease (`lease_id`) y cron reconciliador de despachos huérfanos (`/api/internal/cron/hermes-reconciliation`);
   - Si el despacho queda en `outcome_unknown` o ya fue completado/en progreso, el servidor rechaza re-ejecutar el proveedor (`409 operation_in_progress`, `409 operation_already_completed`, `502 provider_outcome_unknown`);
   - Privacidad en `hermes_control`: no se persiste texto plano de prompts ni de respuestas jurídicas en las tablas de control.
2. **PENDIENTE / NO LOCALIZADO EN EL REPOSITORIO CANÓNICO (`NEEDS_VERIFICATION`)**:
   - Los artefactos específicos de `A0.4B — ConversationState Transaction` (`ConversationState`, `CONVERSATION_SAVED`, `PROVIDER_STARTED`, `executionToken`, `userMessageId`, adjuntos conversacionales y cifrado V2 / no plaintext Mongo) no han sido localizados en el working tree actual ni en el historial Git disponible del repositorio canónico `C:\Projects\Buholex-rev\WebBuholex` al `HEAD 5763c5a`; quedan registrados como antecedentes funcionales/técnicos conocidos que deberán ser reconciliados durante la auditoría previa al Plan Maestro de Hermes V1.
3. **DEUDA TÉCNICA Y REQUISITO DE RECONCILIACIÓN PARA HERMES V1**:
   - El futuro **Plan Maestro de Implementación del Espacio Virtual Inteligente y Hermes** deberá reconciliar formalmente el contrato transaccional de `ConversationState` (`A0.4B`: soporte de sesiones multi-turno, `userMessageId`, adjuntos, replay de respuestas guardadas y cifrado en reposo) con la infraestructura PostgreSQL `hermes_control` ya existente en `WebBuholex`, evitando motores de idempotencia duplicados o almacenes desconectados.

---

## 5. Proyectos y Documentos: Estado al `HEAD 5763c5a` y Dirección Funcional

### 5.1 Dirección Funcional Aprobada
En el Espacio Virtual Inteligente (`/app`), **Proyectos** será la unidad persistente de trabajo bajo la secuencia funcional:

```text
Proyecto
  → memoria / contexto
  → conversaciones
  → documentos
  → resultados
  → automatizaciones futuras
```

Los **Documentos** estarán preferentemente integrados dentro de proyectos y conversaciones con Hermes, en lugar de operar únicamente como un repositorio aislado.

### 5.2 Reconciliación con Antecedentes `CP4.87–CP4.88` y `CP4.*`
- **Antecedente conocido (`CP4.87–CP4.88` y `CP4.*` posterior)**: incluye funcionalidades de `archive/restore` de documentos de caso/proyecto, tarjetas archivadas compactas, estado `pending` por documento, hooks `useCaseDocuments` y `useArchivedCaseDocuments`, mutaciones de `archive/restore` y evoluciones posteriores de la serie `CP4.*`.
- **Estado físico verificado en `C:\Projects\Buholex-rev\WebBuholex` al `HEAD 5763c5a`**:
  - **IMPLEMENTADO en `WebBuholex`**: las rutas privadas `/app/proyectos` (`app/app/proyectos/page.tsx`) y `/app/documentos` (`app/app/documentos/page.tsx`) existen dentro del shell autenticado de `/app`, protegidas por `middleware.ts` y `requireWorkspaceSession("/app")`, pero actualmente renderizan únicamente el componente `WorkspacePlaceholder`.
  - **NO LOCALIZADO EN EL REPOSITORIO CANÓNICO (`NEEDS_VERIFICATION`)**: los hooks `useCaseDocuments` y `useArchivedCaseDocuments`, las tarjetas archivadas compactas, el estado `pending` por documento y las mutaciones `archive/restore` asociadas en nuestros antecedentes a la serie `CP4.87–CP4.88 / CP4.*` —incluido el commit de referencia `031f4c1`— no han sido localizados en el working tree actual ni en el historial Git disponible del repositorio canónico `C:\Projects\Buholex-rev\WebBuholex` al `HEAD 5763c5a`. Deben tratarse como antecedentes funcionales conocidos y no como código cuya ubicación física haya sido acreditada.

---

## 6. Objetivo Económico del Espacio Virtual Inteligente y Créditos de Hermes

### 6.1 Circuito Monetizable Objetivo (`PENDIENTE DE COMPLETAR`)
El objetivo prioritario de desarrollo para el Espacio Virtual Inteligente (`/app`) y Hermes V1 es dejar operativo de extremo a extremo el siguiente circuito:

```text
usuario autenticado
  → Hermes
  → conversación
  → adjuntos / documentos
  → análisis
  → consumo medido
  → créditos / saldo
  → pago o recarga
  → nueva utilización
```

### 6.2 Reglas de Diseño de Créditos y Estado Real en Código
- **Desacoplamiento conceptual obligatorio**: los créditos visibles al usuario en el Espacio Virtual Inteligente deben permanecer conceptualmente desacoplados de:
  - tokens de OpenAI;
  - tokens de NVIDIA;
  - costo interno del proveedor de IA;
  - número bruto de tokens de modelo.
- **Estado real al `HEAD 5763c5a`**:
  - **NO existe todavía una wallet de créditos ni un sistema de billing/recarga operativo para Hermes** en el código actual.
  - En `database/schema/hermes-control.ts` existen únicamente las tablas de control de cuota periódica por unidades de operación (`subject_entitlements` y `subject_quota_usage`) para interpretación jurisprudencial, y en `database/schema/payments.ts` existe el dominio separado de órdenes de pago puntuales con Culqi (`payments_private`).
  - La integración de créditos de consumo medido, saldo/wallet y recarga forma parte del alcance pendiente de **Hermes V1**.
- **Distinción frente al mercado externo de tokens**: los créditos internos de consumo de Hermes en BúhoLex no guardan relación con criptoactivos ni implican la emisión de un token propio (ver [docs/roadmap/technical-roadmap.md](../roadmap/technical-roadmap.md)).
