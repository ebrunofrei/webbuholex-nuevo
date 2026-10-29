# Official Ingestion

Documentación del proceso de ingestión oficial de registros jurisprudenciales en `C:\Projects\Buholex-rev\WebBuholex` al `HEAD 5763c5a`.

---

## 1. Identidad y Fuentes Oficiales
- `sourceReference` = identificador opaco de fuente dentro del dominio de ingestión (no es URL ni campo persistido en `JurisprudenceNewRecord`).
- `officialHtmlUrl` / `officialPdfUrl` = URLs oficiales reales del documento judicial/constitucional.
- `local filesystem path` = entrada operativa local; nunca constituye identidad jurídica.

---

## 2. Principios Congelados
- `official text may exist privately before publication`
- `official content presence != publication authorization`
- `INGESTION != PUBLICATION AUTHORIZATION != INSTITUTIONAL PUBLICATION WORKFLOW`
- `preview_ready means: normalized record conforms to exact canonical persistence contract (jurisprudenceNewRecordSchema)`
- `ingestion omission -> canonical resolutionNumber = null` (cuando no existe número de resolución independiente).

---

## 3. Dos Modalidades de Ingestión en el Repositorio

### 3.1 Pipeline de Ingestión de Dominio (`lib/jurisprudence-ingestion-pipeline.ts`)
1. Obtención de fuente oficial y cálculo de metadatos (`checksum`, `byteSize`, `mediaType`).
2. Normalización (`lib/jurisprudence-ingestion-normalization.ts`).
3. `Preview` en memoria contra `jurisprudenceNewRecordSchema`.
4. Confirmación y persistencia en `jurisprudence_internal` con estado inicial `draft`, `private`, `unverified` y `publicationAllowed = false`.
5. Prevención de duplicados mediante `idempotency key`, semántica de replay y restricción durable `deduplication_key`.

### 3.2 Ingesta Canónica de Producción (`e4bb9fa` — `lib/jurisprudence/jurisprudence-production-ingestion.ts`)
- Implementada mediante `lib/jurisprudence/jurisprudence-production-ingestion.ts`, `lib/jurisprudence/pdf-text-extractor.ts`, `scripts/extract-pdf-text.py` y `scripts/jurisprudence-ingest-production.ts`.
- Permite la extracción verificada de texto desde PDF oficial, reconciliación de hash `SHA-256`, validación estricta de estructura e ingesta transaccional controlada del **registro canónico interno** (`jurisprudence_internal.jurisprudence_records`, `jurisprudence_record_versions` y `jurisprudence_idempotency`) mediante `PostgresJurisprudenceRepository.create` / `api.createRecord`.
- **Invariantes de seguridad en código**: incluso cuando la ficha de entrada incluye metadatos como `approvedForPublication: true` y `humanReviewed: true`, `mapPilotRecordToCanonicalNewRecord` fuerza invariablemente `editorialStatus = "draft"`, `publicationStatus = "private"` y `officialContent.publicationAllowed = false`. Este flujo de ingesta **no escribe en `jurisprudence_public.jurisprudence_published_records`**, **no invoca el workflow institucional de publicación `D3-B6`** (`createJurisprudencePublicationExecutionRuntime`) y **no invoca el procesador de outbox**.

---

## 4. Pilotos Oficiales Registrados

1. **Piloto real ingerido en Production (`e4bb9fa`)**:
   - **`1417-2005-AA/TC`** (*Manuel Anicama Hernández contra la ONP* — Precedente vinculante sobre contenido constitucionalmente protegido del derecho a la pensión, ficha en `data/jurisprudence/records/1417-2005-AA-TC.json`).
2. **Fichas adicionales en `data/jurisprudence/records/`**:
   - `0008-2003-AI-TC.json` (`0008-2003-AI/TC`)
   - `0090-2004-AA-TC.json` (`0090-2004-AA/TC`)
3. **Pilotos históricos de persistencia interna en STAGING (`J2-A.3`)**:
   - `00001-2010-PI/TC`, `00005-2010-PI/TC` y `00002-2010-PI/TC` (mantenidos como privados/internos en STAGING tras `J2-WEB-HYGIENE-A1`).
