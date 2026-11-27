# Owl, Hermes & Espacio Virtual Inteligente Architecture

Este documento establece el estado arquitectónico real en código al `HEAD b905eff9c73847acfae59a245fd990319b68c08e` (`b905eff`, `C:\Projects\Buholex-rev\WebBuholex`, rama `main`), incorporando el paquete commiteado `PKG2-P2` (Repositorio tipado de dispensas comerciales), la identidad de producto del agente **MisharuDeep**, la consolidación de la **Sala de Deliberación** (`31c174d` — `F2-UX-I3-I3`), el **Renderizador Markdown GFM Fiel de Misharu** (`b905eff` — `F2-UX-I3-A3-R1`) y el motor transaccional interno **Hermes**.

---

## 1. Identidades, Roles y Sistema Operativo Cognitivo

- **MisharuDeep**: Es el **agente jurídico cognitivo de BúhoLex**, identidad funcional y comercial visible al usuario dentro del Espacio Virtual Inteligente (`/app/asistente/`). Procesa consultas legales, contexto de expedientes, proyectos y citas normativas con plena autonomía argumentativa.
- **Sala de Deliberación**: Es la experiencia integral de trabajo en `/app/asistente`, estructurada a ancho completo con compositor de 860px, autoexpansión vertical, panel contextual bajo demanda (`aria-modal="true"`), protección de borradores y renderizado tipográfico CommonMark/GFM fiel.
- **Hermes (Denominación técnica heredada)**: Corresponde a la denominación técnica de componentes de ejecución, control transaccional, cuotas, persistencia y operaciones administrativas (`lib/hermes/`, `hermes_control`). Se conserva por compatibilidad técnica y será objeto de refactorización progresiva cuando corresponda intervenir dichos componentes en la preparación para producción; su presencia en el código representa compatibilidad técnica, no una segunda identidad de agente jurídico cognitivo ni un motor cognitivo independiente y permanente de MisharuDeep.
- **Espacio Virtual Inteligente (EVII, `/app`)**: Área de trabajo autenticada del cliente.
- **LitisBot**: Plataforma LegalTech externa e independiente (ADR-032).
- **Owl**: Módulo de admisión estructural previa (`POST /api/owl/admission`).

---

## 2. Clasificación Estricta de Capacidades al `HEAD b905eff`

| Capacidad / Componente | Estado en `WebBuholex` (`b905eff`) | Realidad en el Código Actual |
| :--- | :--- | :--- |
| **Owl Admission (`POST /api/owl/admission`)** | `LAB-VERIFIED (SIMULADO)` | Flujo estructural `OwlAnalysisEntry -> POST /api/owl/admission -> simulateOwlOrchestration`; admisión Zod sin persistencia ni LLM real. |
| **Hermes — Interpretación Jurisprudencial (`POST /api/jurisprudence/interpret`)** | `CODE_COMMITTED` / `LAB-VERIFIED` | Runtime real (`HERMES-PROD-A2` a `A3.1`): OpenAI (`gpt-6.1-sol`), grounding verbatim exacto, `A1.13B` reference binding y panel en `/jurisprudencia/[slug]`. |
| **Capa de Control Hermes (`hermes_control` en PostgreSQL)** | `CODE_COMMITTED` / `LAB-VERIFIED` | Migraciones `0041`–`0043`: `subject_identities`, `subject_entitlements`, `subject_quota_usage`, `analysis_operations`, leases y cron de reconciliación. |
| **Fundación de Workspace Privado (`workspace_private`)** | `CODE_COMMITTED` / `LAB-VERIFIED` | Migraciones `0045`–`0054`: tablas `projects`, `conversations` y `messages`. Aislamiento estricto por `subject_id` y claves foráneas compuestas anti-suplantación. |
| **Cifrado de Mensajes en Reposo** | `CODE_COMMITTED` / `LAB-VERIFIED` | Cifrado autenticado AES-256-GCM (`lib/security/workspace-message-encryption.ts`). Prohibición estricta de texto plano en base de datos. |
| **Pipeline Conversacional TX1/TX2/TX3** | `CODE_COMMITTED` / `LAB-VERIFIED` | Orquestación end-to-end (`PostgresWorkspaceConversationOrchestrator`): TX1 reserva cuota, TX2 despacho CAS at-most-once, TX3 finalización con cifrado y compromiso. Replay fiel sin re-invocación a LLM. |
| **Sala de Deliberación MisharuDeep (`/app/asistente`)** | `CODE_COMMITTED` / `IMPLEMENTED LOCAL CODE` | Componente `HermesAssistantInterface`: ancho completo, compositor de 860px, alternancia de contexto (`general` vs `project`), descarte preventivo de borradores en cambio de contexto, panel contextual bajo demanda con `aria-modal="true"`, foco atrapado y backdrop (`31c174d`). Suite de 157 pruebas pasando. |
| **Renderizador Markdown GFM Fiel de Misharu** | `CODE_COMMITTED` / `IMPLEMENTED LOCAL CODE` | Componente `MisharuRenderer` (`b905eff`): compilación AST con `react-markdown` y `remark-gfm`, autonomía argumentativa, saneamiento estricto `safe-url.ts` (límite 2048), imágenes inertes accesibles, tablas GFM responsive y 27 pruebas dedicadas pasando ([misharu-markdown-renderer-architecture.md](misharu-markdown-renderer-architecture.md)). |
| **Gestión de Proyectos (`/app/proyectos`)** | `CODE_COMMITTED` / `LAB-VERIFIED` | Componente `HermesProjectsManager`: listado, creación, archivado y enlace de apertura directa hacia MisharuDeep (`/app/asistente?projectId=...`). |
| **Proveedor Conversacional de Producción/Staging** | `BLOCKED` (Falta Proveedor) | `SimulatedWorkspaceConversationProvider` está estrictamente restringido a entorno local/test. Producción y Staging fallan cerrado (`real_conversational_provider_missing`) hasta implementar un adaptador LLM real para workspace (EVII-03). |
| **Resoluciones Administrativas Hermes** | `CODE_COMMITTED` / `LAB-VERIFIED` | Migración `0056` (`hermes_control.administrative_resolutions`), endpoint `POST /api/admin/hermes/resolutions`, y verificador fail-closed `FailClosedHermesEvidenceVerifier`. |
| **Dispensas Comerciales Dual-Control (PKG-2)** | `CODE_COMMITTED` (P1 y P2) / `LAB-VERIFIED` | Migraciones `0057`–`0058` (`d37531e`) y repositorio tipado `HermesCommercialWaiverRepository` (`3aa6842`). 30 pruebas unitarias pasando; gate físico en PG17 previamente reportado como superado. Sin cableado al coordinador positivo ni exposición HTTP. |
| **Circuito Económico de Billetera / Compra de Créditos** | `PLANNED` | `hermes_control` administra cuotas técnicas. No existe checkout ni pasarela integrada para recarga de saldo por el usuario en `/app`. |

---

## 3. Arquitectura Implementada de Hermes al `HEAD b905eff`

### 3.1 Pipeline de Interpretación Jurisprudencial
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

### 3.2 Pipeline Conversacional de MisharuDeep (EVII-01B / EVII-04)
```text
Client (/app/asistente -> HermesAssistantInterface)
  -> POST /api/workspace/conversation { conversationId, clientMessageId, content, idempotencyKey }
  -> Server-Side Session Gate (getWorkspaceSession) -> extractHermesSubjectIdentity
  -> PostgresWorkspaceConversationOrchestrator:
       1. TX1 (PostgresWorkspaceTx1Service):
          - Verifica cuota (hermes_control.subject_quota_usage) e incrementa reserved_units.
          - Cifra mensaje de usuario (AES-256-GCM) y lo persiste en workspace_private.messages.
          - Inserta hermes_control.analysis_operations (status: 'reserved').
          - Emite executionToken criptográfico.
       2. TX2 (PostgresWorkspaceTx2Service):
          - CAS atómico: evalúa status='reserved', adquiere lease y marca 'provider_dispatch_started'.
          - Incrementa provider_daily_usage.
          - DESPACHO FUERA DE DB hacia Provider Port (Simulado en local/test; Pendiente en Prod).
       3. TX3 (PostgresWorkspaceTx3Service):
          - Valida executionToken y ausencia de mutaciones concurrentes o cancelación.
          - Cifra respuesta de MisharuDeep (AES-256-GCM) y la persiste en workspace_private.messages.
          - Marca operation status='completed_success'.
          - Liquida cuota: decrementa reserved_units, incrementa committed_units.
          - Libera lease en hermes_control.concurrency_leases.
  -> Respuesta descifrada segura retornada al cliente.
```

### 3.3 Capa de Presentación: Sala de Deliberación y Renderizador Markdown Fiel
Una vez descifrado el mensaje en el cliente (`HermesAssistantInterface`), la presentación visual se procesa mediante:
- **Sala de Deliberación**: Sala a ancho completo con compositor de 860px, encabezado contextual con metadatos del expediente/proyecto y guardia de procesamiento activo (`isProcessing`), panel lateral bajo demanda con aislamiento modal accesible (`aria-modal="true"`), foco atrapado y backdrop, y diálogo accesible de protección de borradores.
- **Renderizador Markdown Fiel (`MisharuRenderer`)**: Compilación AST con `react-markdown` y `remark-gfm` que garantiza la autonomía discursiva de MisharuDeep sin plantillas rígidas, neutraliza HTML no autorizado, trata imágenes como marcadores inertes accesibles (evitando la carga automática de imágenes remotas no autorizadas desde la interfaz), sanea enlaces con `safe-url.ts` (límite 2048 caracteres, esquemas `http:`/`https:`) y renderiza tablas GFM con envoltorio de desplazamiento horizontal `tableWrapper` ([misharu-markdown-renderer-architecture.md](misharu-markdown-renderer-architecture.md)).

### 3.4 Principios Inmutables de Gobernanza Cognitiva
- `LLM proposes`
- `Application verifies`
- `Domain decides`
- `Guards permit or reject`
- `LLM citation != verified citation`

---

## 4. Reconciliación Arquitectónica de `A0.4B — ConversationState Transaction`

El antecedente técnico histórico conocido como **`A0.4B — ConversationState Transaction`** describía los requisitos de un motor conversacional seguro: persistencia multi-turno, `userMessageId` server-side, estado `ConversationState` owner-scoped, hito `CONVERSATION_SAVED`, claim atómico CAS hacia `PROVIDER_STARTED`, `executionToken`, replay de estado guardado sin repetir inferencia, garantía at-most-once, manejo de `outcome_unknown` (409) y cifrado obligatorio en reposo sin texto plano.

Al contrastar estos requisitos históricos con la implementación real del repositorio canónico al `HEAD b905eff` (evolución continua desde `3aa6842`), la correspondencia debe diferenciarse rigurosamente entre garantías equivalentes verificadas y capacidades que mantienen trabajo pendiente o divergencias:

### 4.1 Garantías Equivalentes Verificadas en Código y Tests
1. **Aislamiento por Sujeto y Alcance (Owner-Scoped Conversations)**:
   - Implementado en `workspace_private.conversations` (`database/schema/workspace-private.ts`), anclado por `subject_id` hacia `hermes_control.subject_identities(id) ON DELETE RESTRICT`.
   - Claves foráneas compuestas `(project_id, subject_id)` impiden asociar conversaciones con proyectos de otro sujeto.
   - Evidencia: `tests/workspace-private-foundation.test.ts`, `tests/workspace-conversation-management.test.ts`.
2. **Persistencia Cifrada en Reposo (Cero Texto Plano)**:
   - Implementado en `workspace_private.messages` mediante envolvente criptográfico autenticado AES-256-GCM (`key_version`, `algorithm`, `nonce`, `ciphertext`, `auth_tag`).
   - Evidencia: `lib/security/workspace-message-encryption.ts`, `tests/workspace-private-messages.test.ts`.
3. **Idempotencia Atómica**:
   - Implementado en `PostgresWorkspaceTx1Service` ligando la cabecera `Idempotency-Key` a la restricción `UNIQUE(subject_id, idempotency_key)` en `hermes_control.analysis_operations`.
   - Evidencia: `lib/workspace/workspace-tx1-service.ts`, `tests/workspace-conversation-tx1.test.ts`.
4. **Despacho Protegido con CAS Lease (Compare-And-Swap)**:
   - Implementado en `PostgresWorkspaceTx2Service`, condicionando atómicamente la transición de estado a `status = 'reserved'` y adquiriendo lease en `hermes_control.concurrency_leases` con TTL estricto.
   - Evidencia: `lib/workspace/workspace-tx2-service.ts`, `tests/workspace-conversation-tx2.test.ts`.
5. **Garantía At-Most-Once Dispatch**:
   - El lease CAS y el incremento de `provider_daily_usage` se confirman antes del despacho externo. La invocación al proveedor ocurre **fuera de la transacción de base de datos**, asegurando que ante desconexiones no se repitan despachos sin control.
   - Evidencia: `lib/workspace/workspace-conversation-orchestrator.ts`, `tests/workspace-conversation-orchestrator.test.ts`.
6. **Token Criptográfico de Ejecución (`executionToken`)**:
   - Generado en TX1 con firma HMAC-SHA256 y verificado estrictamente en TX3 (`PostgresWorkspaceTx3Service`) antes de registrar la respuesta del modelo y comprometer la cuota.
   - Evidencia: `lib/workspace/workspace-tx1-service.ts`, `lib/workspace/workspace-tx3-service.ts`, `tests/workspace-conversation-tx3.test.ts`.
7. **Replay Fiel sin Re-Invocación**:
   - Reenvíos con la misma clave de idempotencia sobre operaciones en `completed_success` recuperan y descifran directamente el mensaje guardado sin re-invocar al proveedor ni alterar cuotas.
   - Evidencia: `PostgresWorkspaceConversationOrchestrator.processConversationMessage`, `tests/workspace-conversation-orchestrator.test.ts`.
8. **Manejo de Resultado Incierto (`outcome_unknown`)**:
   - Si el despacho falla o queda interrumpido, la operación pasa a `outcome_unknown`, rechazando reintentos inmediatos con conflicto (409) para proteger al usuario y requiriendo reconciliación cron o administrativa.
   - Evidencia: `lib/hermes/control/hermes-post-dispatch-reconciler.ts`, `tests/hermes-post-dispatch-reconciler.test.ts`.

### 4.2 Capacidades que Requieren Verificación Independiente o Implementación Pendiente
1. **Equivalencia de `userMessageId`**: `NOT VERIFIED / DIVERGENTE`
   - En `workspace_private.messages`, cada mensaje tiene un `id: uuid` primario autogenerado server-side y el cliente transmite un `clientMessageId` para reconciliación optimista. La equivalencia estricta con el identificador literal `userMessageId` del diseño histórico no está formalmente unificada.
2. **Conversaciones con Documentos / Adjuntos**: `NOT YET IMPLEMENTED`
   - El esquema conversacional actual (`workspace_private.messages`) procesa exclusivamente texto plano cifrado. No existen esquemas de adjuntos, canalizaciones de subida, antivirus, extracción textual ni indexación vectorial de documentos conversacionales en el workspace.
3. **Ciclo de Vida de Documentos Privados**: `NOT YET IMPLEMENTED`
   - La ruta `/app/documentos` continúa renderizando `WorkspacePlaceholder`. El almacenamiento cifrado de archivos privados de proyectos y su ciclo de vida permanecen sin implementar.
4. **Equivalencia Literal del Estado `ConversationState`**: `DIVERGENTE / REEMPLAZADO POR ARQUITECTURA MULTI-ESQUEMA`
   - No existe una tabla ni clase única llamada `ConversationState` con estados literales `CONVERSATION_SAVED` o `PROVIDER_STARTED`. La arquitectura actual distribuye el estado entre `workspace_private.conversations` (hilos), `workspace_private.messages` (turnos cifrados) y `hermes_control.analysis_operations` (máquina de estados: `reserved` → `provider_dispatch_started` → `completed_success` / `outcome_unknown`).
5. **Integración de Proveedor Conversacional Real en Producción**: `NOT YET IMPLEMENTED / BLOCKED`
   - El entorno actual utiliza `SimulatedWorkspaceConversationProvider`, que está estrictamente prohibido en producción y staging (`resolveWorkspaceConversationProviderPolicy`). La integración de un adaptador LLM real para workspace está pendiente de diseño y autorización.

---

## 5. Proyectos y Documentos: Estado en Código y Dirección Funcional

### 5.1 Dirección Funcional Aprobada
En el Espacio Virtual Inteligente (`/app`), **Proyectos** opera como la unidad persistente de contexto y trabajo bajo la secuencia funcional:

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
- **Estado físico verificado en `C:\Projects\Buholex-rev\WebBuholex` al `HEAD 3aa6842`**:
  - **IMPLEMENTADO en `WebBuholex`**: la ruta privada `/app/proyectos` renderiza el componente activo `HermesProjectsManager` (`app/app/proyectos/page.tsx`), permitiendo crear, listar, archivar proyectos y enlazarlos directamente hacia MisharuDeep (`/app/asistente?projectId=...`).
  - **PENDIENTE en `WebBuholex`**: la ruta privada `/app/documentos` (`app/app/documentos/page.tsx`) existe dentro del shell autenticado de `/app`, protegida por `middleware.ts` y `requireWorkspaceSession("/app")`, pero actualmente renderiza únicamente el componente `WorkspacePlaceholder`.
  - **NO LOCALIZADO EN EL REPOSITORIO CANÓNICO (`NEEDS_VERIFICATION`)**: los hooks `useCaseDocuments` y `useArchivedCaseDocuments`, las tarjetas archivadas compactas, el estado `pending` por documento y las mutaciones `archive/restore` asociadas en nuestros antecedentes a la serie `CP4.87–CP4.88 / CP4.*` —incluido el commit de referencia `031f4c1`— no han sido localizados en el working tree actual ni en el historial Git disponible del repositorio canónico `C:\Projects\Buholex-rev\WebBuholex`. Deben tratarse como antecedentes funcionales conocidos y no como código cuya ubicación física haya sido acreditada.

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
- **Estado real al `HEAD 3aa6842`**:
  - **NO existe todavía una wallet de créditos ni un sistema de billing/recarga operativo para Hermes** en el código actual.
  - En `database/schema/hermes-control.ts` existen únicamente las tablas de control de cuota periódica por unidades de operación (`subject_entitlements` y `subject_quota_usage`) para interpretación jurisprudencial, y en `database/schema/payments.ts` existe el dominio separado de órdenes de pago puntuales con Culqi (`payments_private`).
  - La integración de créditos de consumo medido, saldo/wallet y recarga forma parte del alcance pendiente de **Hermes V1**.
- **Distinción frente al mercado externo de tokens**: los créditos internos de consumo de Hermes en BúhoLex no guardan relación con criptoactivos ni implican la emisión de un token propio (ver [docs/roadmap/technical-roadmap.md](../roadmap/technical-roadmap.md)).
