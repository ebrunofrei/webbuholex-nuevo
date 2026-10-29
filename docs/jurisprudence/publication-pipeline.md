# Publication Pipeline

El pipeline de publicación implementa el flujo controlado para evaluar y, cuando corresponde, materializar la exposición pública de registros de Jurisprudencia en `C:\Projects\Buholex-rev\WebBuholex` (`HEAD 5763c5a`).

---

## 1. Estado Operativo en Production vs. Publicación Dinámica Institucional

- **Deployment general de Production (`HEAD 5763c5a`)**: activo y verificado en `https://www.buholex.com`.
- **Piloto real en Production (`e4bb9fa`)**: existe un piloto real de jurisprudencia (`1417-2005-AA/TC`) ya ingerido en Production mediante el flujo canónico `lib/jurisprudence/jurisprudence-production-ingestion.ts`.
- **Workflow dinámico administrativo (`D3-B6` / Outbox / Cron Host)**:
  - La composición completa del runtime institucional (`createJurisprudencePublicationExecutionRuntime`: editorial → dossier → authorization → publication command → outbox → processor → public projection) está implementada y probada en código (`CODE_AVAILABLE` / `TESTED`).
  - El host protegido del cron de publicación (`/api/internal/cron/jurisprudence-publication`) está disponible y probado en código (`CODE_AVAILABLE` / `TESTED`); su estado actual de programación/activación en Production no ha sido verificado en vivo durante esta actualización documental (`NOT_LIVE_VERIFIED`).
  - Asimismo, **no toda la publicación dinámica está terminada**: la validación E2E viva completa del workflow administrativo de governance/publication runtime (`D3-B6`) continúa como trabajo pendiente.

---

## 2. Flujo del Pipeline Institucional
`publication command -> outbox -> processor -> public projection`

### Componentes y Responsabilidades
- **Publication command**:
  - Valida versión fuente, dossier, autorización vigente y precondiciones de publicación.
  - Crea durablemente el estado transaccional (`execution`, `event`, `idempotency`, `outbox`).
  - No escribe por sí mismo en `jurisprudence_public.jurisprudence_published_records`.
- **Outbox**:
  - Handoff transaccional durable entre el comando de publicación y el procesador.
- **Single-message & Batch Processor**:
  - Procesa registros elegibles del outbox, revalida bloqueos de publicación y materializa o retira la proyección pública únicamente cuando está autorizado.
- **Recovery / Dead-letter (`0028`)**:
  - Enlace durable de recuperación sobre elementos fallidos del outbox con restricciones contra duplicidad.
- **Public Exposure Barrier (`0024`)**:
  - Barrera final (`CODE_AVAILABLE` / `TESTED`) que garantiza que ningún registro en estado `draft`, `in_review`, `rejected` o sin autorización válida se filtre a `jurisprudence_public.jurisprudence_published_records`.
- **Protected Cron Host**:
  - Código disponible y testeado (`Authorization: Bearer <JURISPRUDENCE_PUBLICATION_CRON_SECRET>`); su programación y activación operativa son independientes de la presencia del código (`CODE_AVAILABLE != ENABLED != ACTIVATED`).
