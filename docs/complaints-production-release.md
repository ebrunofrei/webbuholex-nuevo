# Libro de Reclamaciones y Documentos Legales (`L1`) — Estado en Production y Runbook

Este documento registra el estado canónico cerrado del carril **L1 Legal / Privacy / Complaints** al `HEAD 5763c5a` (`C:\Projects\Buholex-rev\WebBuholex`) y conserva el checklist operativo de migración y verificación en Production.

---

## 1. Estado Canónico en Production (`HEAD 5763c5a`)

- **L1 LEGAL / PRIVACY / COMPLAINTS**: `CLOSED` (`85ccd1a`)
- **LEGAL DOCUMENTS V1.0**: `PUBLISHED` (`5763c5a`)
- **LEGAL DATES GATE**: `CLOSED` (`5763c5a`)
- **VERCEL PRODUCTION DEPLOYMENT & PUBLIC SMOKE**: `PASS` (`https://www.buholex.com`)

### 1.1 Documentos Legales V1.0 Publicados (`lib/legal/legal-documents.ts`)
Están publicados y verificados en Production:
1. **Política de Privacidad V1.0** (`/privacidad`)
2. **Términos y Condiciones V1.0** (`/terminos`)
3. **Aviso de Cookies V1.0** (`/cookies`)

- **Timestamp oficial congelado**:
  - `publishedAt`: `"2026-10-28T22:15:28-05:00"`
  - `effectiveAt`: `"2026-10-28T22:15:28-05:00"`
- **Invariante obligatorio**: no modificar estas fechas ni sustituirlas por fechas dinámicas.

### 1.2 Estado Real Actual del Libro de Reclamaciones (`/libro-de-reclamaciones` y `POST /api/complaints`)
Las decisiones técnicas y normativas implementadas y verificadas al `HEAD 5763c5a` incluyen:
- **Payload V2** (`schemaVersion: 2`) con preservación de lectura y compatibilidad para el **histórico V1** (`database/mappers/complaints.ts`);
- **`truthfulnessConfirmed` obligatorio** (`z.literal(true)` en `declarations.truthfulnessConfirmed`);
- **Privacidad presentada informativamente**: se informa el tratamiento de datos conforme a la Política de Privacidad V1.0 sin exigir un consentimiento ficticio que condicione el derecho legal a reclamar;
- **Versiones legales server-authoritative**: el servidor inyecta `legalContext` desde `LEGAL_DOCUMENTS.privacy` (`version`, `publishedAt`, `effectiveAt`, `canonicalPath`), nunca desde el cliente;
- **`legalContext` protegido dentro del snapshot**: incluido dentro del `payloadSnapshot` canónico y cubierto por `payloadHash` (SHA-256);
- **`submittedAt` server-authoritative**: calculado en servidor con reloj inyectado y zona horaria `America/Lima`;
- **Calendario nacional actualizado**: cálculo de plazo legal de 15 días hábiles (`lib/complaints/complaint-deadline.ts`, `lib/complaints/complaint-holidays.ts`) considerando feriados nacionales actualizados;
- **Receipt HTML descargable e imprimible**: constancia generada server-side desde el snapshot (`lib/complaints/complaint-receipt.ts`) con descarga/impresión inmediata para el consumidor;
- **Idempotencia segura**: deduplicación mediante `idempotencyKeyHash` (HMAC versionado); **no se utiliza la `idempotencyKey` como credencial de acceso** (el token privado `privateToken` y su `privateTokenHash` están completamente separados y no se re-emiten en replays `already_exists`);
- **Minimización estricta de metadatos**: **no se captura IP ni User-Agent** en la persistencia del reclamo;
- **Estado del envío de correo electrónico**: **NO implementado físicamente todavía**. El campo `emailDeliveryRequested` registra la preferencia declarativa en el snapshot/recibo, pero no existe envío transaccional de correo en el runtime actual.

---

## 2. Estado Operativo Verificado vs. Runbook de Aprovisionamiento de Base de Datos Productiva

### A. Estado Actual Verificado (`CURRENT VERIFIED STATE`)
- Production se encuentra operativo (`https://www.buholex.com`) y la superficie del Libro de Reclamaciones (`/libro-de-reclamaciones`, `POST /api/complaints`) ha sido desplegada y verificada.
- Esta actualización documental no verificó de manera independiente cada acción administrativa histórica out-of-band de aprovisionamiento inicial; por ello, el procedimiento siguiente se documenta como runbook operativo sin marcas de completitud histórica sobre pasos administrativos externos.

### B. Runbook para el Aprovisionamiento de una Base de Datos Productiva Nueva o Reconstruida
El procedimiento requerido para aprovisionar o reconstruir una base de datos productiva incluye:
- Crear/configurar la base de datos productiva PostgreSQL.
- Configurar las contraseñas de `complaints_api_login` y `complaints_worker_login` out-of-band.
- Configurar los secretos requeridos y `DATABASE_MIGRATION_URL`.
- Configurar los identificadores del target productivo (`COMPLAINTS_PRODUCTION_PROJECT_REF`, `COMPLAINTS_PRODUCTION_DATABASE`, `COMPLAINTS_PRODUCTION_ALLOWED_HOST`).
- Configurar la confirmación estricta de migración (`COMPLAINTS_PRODUCTION_CONFIRM=I_AM_SURE_I_WANT_TO_MIGRATE_PRODUCTION`).
- Ejecutar `pnpm run db:migrate:production`:
  1. **First Production Migration**: para bases de datos productivas vírgenes (cuando `complaints_private` NO existe, el journal físico `drizzle.__drizzle_migrations` NO existe y ninguno de los roles/logins Complaints existe; cualquier rastro parcial falla cerrado), aplica las migraciones y crea el `environment_marker` validando la identidad.
  2. **Subsequent Production Migrations**: para instalaciones existentes, exige estrictamente que el `environment_marker` pre-exista y apunte a `production` antes de aplicar cualquier migración estructural.
- Verificar roles (`complaints_api_runtime`, `complaints_outbox_worker`, `complaints_admin_runtime`, `complaints_admin_read_runtime`, `complaints_admin_detail_read_runtime`), memberships, ACL, revocación de `PUBLIC`, aislamiento de workers y `environment_marker`.
- Realizar la verificación smoke controlada (pipeline real, transacción controlada, recibo HTML y smoke HTTP post-deploy en `https://www.buholex.com/libro-de-reclamaciones`).
