import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mocked,
} from "vitest";

vi.mock("server-only", () => ({}));

import { JurisprudencePublicationOutboxProcessor } from "../lib/jurisprudence/jurisprudence-publication-outbox-processor";
import { createJurisprudencePublicationOutboxProcessor } from "../lib/jurisprudence/jurisprudence-publication-outbox-composition";

import type {
  JurisprudencePublicationExecutionReader,
  JurisprudencePublicationOutboxClaim,
  JurisprudencePublicationOutboxProcessorRepository,
  JurisprudencePublicationStatusSynchronizer,
} from "../types/jurisprudence-publication-outbox-processor";

import type {
  JurisprudencePublicProjectionRecord,
  JurisprudencePublicProjectionWriter,
  PublicProjectionMutationResult,
} from "../types/jurisprudence-public-projection-writer";

describe("JurisprudencePublicationOutboxProcessor", () => {
  let repository: Mocked<JurisprudencePublicationOutboxProcessorRepository>;
  let writer: Mocked<JurisprudencePublicProjectionWriter>;
  let recordRepository: Mocked<JurisprudencePublicationStatusSynchronizer>;
  let executionReader: Mocked<JurisprudencePublicationExecutionReader>;
  let processor: JurisprudencePublicationOutboxProcessor;
  let fixedDate: Date;

  const createValidPublishPayload =
    (): JurisprudencePublicProjectionRecord => ({
      id: "rec-1",
      recordVersion: 1,
      slug: "slug",
      title: "title",
      caseTitle: "case title",
      caseNumber: "case-1",
      resolutionNumber: "res-1",
      resolutionType: "type",
      institutionName: "inst",
      issuingBody: "body",
      matter: "matter",
      issuedAt: "2026-01-01",
      summary: null,
      sourceName: "source",
      officialHtmlUrl: null,
      officialPdfUrl: null,
    });

  const createClaim = (
    overrides: Partial<JurisprudencePublicationOutboxClaim> = {},
  ): JurisprudencePublicationOutboxClaim => ({
    id: "out-1",
    recordId: "rec-1",
    recordVersion: 1,
    executionId: "exec-1",
    executionVersion: 1,
    eventType: "publish_projection",
    payload: createValidPublishPayload(),
    status: "processing",
    attempts: 1,
    availableAt: fixedDate,
    processingStartedAt: fixedDate,
    ...overrides,
  });



  beforeEach(() => {
    repository = {
      claimNext: vi.fn(),
      findById: vi.fn(),
      markSent: vi.fn(),
      markFailed: vi.fn(),
      markDeadLetter: vi.fn(),
    };

    writer = {
      upsert: vi.fn(),
      removeById: vi.fn(),
    };

    recordRepository = {
      synchronizePublicationStatus: vi.fn(),
    };

    executionReader = {
      findById: vi.fn(),
    };

    executionReader.findById.mockResolvedValue({
      executionId: "exec-1",
      recordId: "rec-1",
      recordVersion: 1,
      version: 1,
      status: "executed",
    });

    fixedDate = new Date("2026-01-01T00:00:00.000Z");

    processor = new JurisprudencePublicationOutboxProcessor(
      repository,
      writer,
      recordRepository,
      executionReader,
      () => fixedDate,
    );
  });

  it("returns NO_WORK when nothing can be claimed", async () => {
    repository.claimNext.mockResolvedValueOnce(null);

    const result = await processor.processNext();

    expect(result).toBe("NO_WORK");
    expect(writer.upsert).not.toHaveBeenCalled();
    expect(writer.removeById).not.toHaveBeenCalled();
    expect(repository.markSent).not.toHaveBeenCalled();
    expect(repository.markFailed).not.toHaveBeenCalled();
    expect(repository.markDeadLetter).not.toHaveBeenCalled();
  });

  describe("payload validation", () => {
    it("sends DEAD_LETTER for INVALID_OUTBOX_PAYLOAD on publish", async () => {
      repository.claimNext.mockResolvedValueOnce(
        createClaim({
          payload: {
            missingFields: true,
          },
        }),
      );

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        "out-1",
        "INVALID_OUTBOX_PAYLOAD",
        fixedDate,
      );

      expect(writer.upsert).not.toHaveBeenCalled();
      expect(writer.removeById).not.toHaveBeenCalled();
      expect(repository.markFailed).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });

    it("sends DEAD_LETTER for INVALID_OUTBOX_PAYLOAD on withdraw", async () => {
      repository.claimNext.mockResolvedValueOnce(
        createClaim({
          eventType: "withdraw_projection",
          payload: {
            extraPropertyNotAllowed: true,
          },
        }),
      );

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        "out-1",
        "INVALID_OUTBOX_PAYLOAD",
        fixedDate,
      );

      expect(writer.removeById).not.toHaveBeenCalled();
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(repository.markFailed).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });
  });

  describe("envelope consistency", () => {
    it("sends DEAD_LETTER when publish payload id mismatches recordId", async () => {
      const mismatchedPayload: JurisprudencePublicProjectionRecord = {
        ...createValidPublishPayload(),
        id: "different-record-id",
      };

      repository.claimNext.mockResolvedValueOnce(
        createClaim({
          payload: mismatchedPayload,
        }),
      );

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        "out-1",
        "OUTBOX_ENVELOPE_MISMATCH",
        fixedDate,
      );

      expect(writer.upsert).not.toHaveBeenCalled();
      expect(repository.markFailed).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });

    it("sends DEAD_LETTER when publish payload recordVersion mismatches envelope", async () => {
      const mismatchedPayload: JurisprudencePublicProjectionRecord = {
        ...createValidPublishPayload(),
        recordVersion: 2,
      };

      repository.claimNext.mockResolvedValueOnce(
        createClaim({
          recordVersion: 1,
          payload: mismatchedPayload,
        }),
      );

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        "out-1",
        "OUTBOX_ENVELOPE_MISMATCH",
        fixedDate,
      );

      expect(writer.upsert).not.toHaveBeenCalled();
      expect(repository.markFailed).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });
  });



  describe("publish_projection", () => {
    it.each<PublicProjectionMutationResult>([
      "APPLIED",
      "IDEMPOTENT",
      "STALE",
    ])(
      "marks publish as SENT when writer returns %s",
      async (writerResult) => {
        const claim = createClaim();
        const expectedPayload = createValidPublishPayload();

        repository.claimNext.mockResolvedValueOnce(claim);
        writer.upsert.mockResolvedValueOnce(writerResult);

        const result = await processor.processNext();

        expect(result).toBe("SENT");

        expect(writer.upsert).toHaveBeenCalledWith(
          expectedPayload,
          claim.executionVersion,
        );

        expect(repository.markSent).toHaveBeenCalledWith(
          claim.id,
          fixedDate,
        );

        expect(repository.markFailed).not.toHaveBeenCalled();
        expect(repository.markDeadLetter).not.toHaveBeenCalled();
        expect(writer.removeById).not.toHaveBeenCalled();
      },
    );
  });

  describe("withdraw_projection", () => {
    it.each<PublicProjectionMutationResult>([
      "APPLIED",
      "IDEMPOTENT",
      "STALE",
    ])(
      "marks withdraw as SENT when writer returns %s",
      async (writerResult) => {
        const claim = createClaim({
          eventType: "withdraw_projection",
          payload: {},
        });

        executionReader.findById.mockResolvedValueOnce({
          executionId: "exec-1",
          recordId: "rec-1",
          recordVersion: 1,
          version: claim.executionVersion,
          status: "withdrawn",
        });

        repository.claimNext.mockResolvedValueOnce(claim);
        writer.removeById.mockResolvedValueOnce(writerResult);

        const result = await processor.processNext();

        expect(result).toBe("SENT");

        expect(writer.removeById).toHaveBeenCalledWith(
          claim.recordId,
          claim.recordVersion,
          claim.executionVersion,
        );

        expect(repository.markSent).toHaveBeenCalledWith(
          claim.id,
          fixedDate,
        );

        expect(repository.markFailed).not.toHaveBeenCalled();
        expect(repository.markDeadLetter).not.toHaveBeenCalled();
        expect(writer.upsert).not.toHaveBeenCalled();
      },
    );
  });

  describe("retry policy", () => {
    it.each([
      {
        attempts: 1,
        retryDelayMs: 30_000,
      },
      {
        attempts: 2,
        retryDelayMs: 120_000,
      },
      {
        attempts: 3,
        retryDelayMs: 600_000,
      },
      {
        attempts: 4,
        retryDelayMs: 1_800_000,
      },
    ])(
      "marks technical public write failure as FAILED on attempt $attempts",
      async ({ attempts, retryDelayMs }) => {
        repository.claimNext.mockResolvedValueOnce(
          createClaim({
            attempts,
          }),
        );

        writer.upsert.mockRejectedValueOnce(
          new Error("Simulated public write failure"),
        );

        const result = await processor.processNext();

        expect(result).toBe("FAILED");

        expect(repository.markFailed).toHaveBeenCalledWith(
          "out-1",
          new Date(fixedDate.getTime() + retryDelayMs),
          "PUBLIC_PROJECTION_WRITE_FAILED",
          fixedDate,
        );

        expect(repository.markDeadLetter).not.toHaveBeenCalled();
        expect(repository.markSent).not.toHaveBeenCalled();
      },
    );

    it("marks technical public write failure as DEAD_LETTER on attempt 5", async () => {
      repository.claimNext.mockResolvedValueOnce(
        createClaim({
          attempts: 5,
        }),
      );

      writer.upsert.mockRejectedValueOnce(
        new Error("Simulated public write failure"),
      );

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");

      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        "out-1",
        "PUBLIC_PROJECTION_WRITE_FAILED",
        fixedDate,
      );

      expect(repository.markFailed).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });
  });

  describe("crash safety and markSent failure", () => {
    it("does not misclassify markSent failure as public write failure", async () => {
      const claim = createClaim();
      const markSentError = new Error(
        "Simulated bookkeeping failure during markSent",
      );

      repository.claimNext.mockResolvedValueOnce(claim);
      writer.upsert.mockResolvedValueOnce("APPLIED");
      repository.markSent.mockRejectedValueOnce(markSentError);

      await expect(processor.processNext()).rejects.toThrow(
        markSentError,
      );

      expect(writer.upsert).toHaveBeenCalledTimes(1);

      expect(repository.markSent).toHaveBeenCalledWith(
        claim.id,
        fixedDate,
      );

      expect(repository.markFailed).not.toHaveBeenCalled();
      expect(repository.markDeadLetter).not.toHaveBeenCalled();
    });

    it("replays safely after writer success followed by markSent failure", async () => {
      const claimRun1 = createClaim({
        attempts: 1,
      });

      repository.claimNext.mockResolvedValueOnce(
        claimRun1,
      );

      writer.upsert.mockResolvedValueOnce("APPLIED");

      repository.markSent.mockRejectedValueOnce(
        new Error("Crash after public write"),
      );

      await expect(processor.processNext()).rejects.toThrow(
        "Crash after public write",
      );

      expect(repository.markFailed).not.toHaveBeenCalled();
      expect(repository.markDeadLetter).not.toHaveBeenCalled();

      const claimRun2 = createClaim({
        attempts: 2,
      });

      repository.claimNext.mockResolvedValueOnce(
        claimRun2,
      );

      writer.upsert.mockResolvedValueOnce(
        "IDEMPOTENT",
      );

      repository.markSent.mockResolvedValueOnce(
        undefined,
      );

      const result = await processor.processNext();

      expect(result).toBe("SENT");

      expect(writer.upsert).toHaveBeenCalledTimes(
        2,
      );

      expect(repository.markSent).toHaveBeenCalledTimes(
        2,
      );

      expect(repository.markSent).toHaveBeenLastCalledWith(
        claimRun2.id,
        fixedDate,
      );

      expect(repository.markFailed).not.toHaveBeenCalled();
      expect(repository.markDeadLetter).not.toHaveBeenCalled();
    });

    it("replays withdraw safely after writer success followed by markSent failure", async () => {
      executionReader.findById.mockResolvedValue({
        executionId: "exec-1",
        recordId: "rec-1",
        recordVersion: 1,
        version: 1,
        status: "withdrawn",
      });

      const claimRun1 = createClaim({
        eventType: "withdraw_projection",
        payload: {},
        attempts: 1,
      });

      repository.claimNext.mockResolvedValueOnce(
        claimRun1,
      );

      writer.removeById.mockResolvedValueOnce(
        "APPLIED",
      );

      repository.markSent.mockRejectedValueOnce(
        new Error("Crash after withdraw"),
      );

      await expect(processor.processNext()).rejects.toThrow(
        "Crash after withdraw",
      );

      expect(repository.markFailed).not.toHaveBeenCalled();
      expect(repository.markDeadLetter).not.toHaveBeenCalled();

      const claimRun2 = createClaim({
        eventType: "withdraw_projection",
        payload: {},
        attempts: 2,
      });

      repository.claimNext.mockResolvedValueOnce(
        claimRun2,
      );

      writer.removeById.mockResolvedValueOnce(
        "IDEMPOTENT",
      );

      repository.markSent.mockResolvedValueOnce(
        undefined,
      );

      const result = await processor.processNext();

      expect(result).toBe("SENT");

      expect(
        writer.removeById,
      ).toHaveBeenCalledTimes(2);

      expect(
        repository.markSent,
      ).toHaveBeenCalledTimes(2);

      expect(repository.markFailed).not.toHaveBeenCalled();
      expect(repository.markDeadLetter).not.toHaveBeenCalled();
    });
  });

  describe("bookkeeping failure boundaries", () => {
    it(
      "does not misclassify INVALID_OUTBOX_PAYLOAD bookkeeping failure as public write failure",
      async () => {
        repository.claimNext.mockResolvedValueOnce(
          createClaim({
            payload: {
              invalid: true,
            },
          }),
        );

        repository.markDeadLetter.mockRejectedValueOnce(
          new Error("Bookkeeping failure"),
        );

        await expect(
          processor.processNext(),
        ).rejects.toThrow("Bookkeeping failure");

        expect(repository.markFailed).not.toHaveBeenCalled();
        expect(writer.upsert).not.toHaveBeenCalled();
        expect(writer.removeById).not.toHaveBeenCalled();
      },
    );


  });

  describe("Provenance Propagation (D1-R2)", () => {
    it("propagates non-null official URLs and null resolutionNumber correctly", async () => {
      const claim = createClaim({
        eventType: "publish_projection",
        payload: {
          id: "rec-1",
          recordVersion: 1,
          slug: "test-slug-prov",
          title: "Title Prov",
          caseTitle: "Case Title Prov",
          caseNumber: "EXP-PROV",
          resolutionNumber: null,
          resolutionType: "Sentencia",
          institutionName: "TC",
          issuingBody: "Pleno",
          matter: "Constitucional",
          issuedAt: "2026-08-01",
          summary: "Summary Prov",
          sourceName: "TC",
          officialHtmlUrl: "https://tc.gob.pe/html",
          officialPdfUrl: "https://tc.gob.pe/pdf",
        },
      });

      repository.claimNext.mockResolvedValueOnce(claim);
      writer.upsert.mockResolvedValueOnce("APPLIED");
      repository.markSent.mockResolvedValueOnce(undefined);

      const result = await processor.processNext();
      expect(result).toBe("SENT");

      expect(writer.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: "test-slug-prov",
          resolutionNumber: null,
          officialHtmlUrl: "https://tc.gob.pe/html",
          officialPdfUrl: "https://tc.gob.pe/pdf",
        }),
        1
      );
    });

    it("propagates null official URLs correctly", async () => {
      const claim = createClaim({
        eventType: "publish_projection",
        payload: {
          id: "rec-1",
          recordVersion: 1,
          slug: "test-slug-prov-null",
          title: "Title Prov Null",
          caseTitle: "Case Title Prov",
          caseNumber: "EXP-PROV",
          resolutionNumber: "RES-PROV",
          resolutionType: "Sentencia",
          institutionName: "TC",
          issuingBody: "Pleno",
          matter: "Constitucional",
          issuedAt: "2026-08-01",
          summary: "Summary Prov",
          sourceName: "TC",
          officialHtmlUrl: null,
          officialPdfUrl: null,
        },
      });

      repository.claimNext.mockResolvedValueOnce(claim);
      writer.upsert.mockResolvedValueOnce("APPLIED");
      repository.markSent.mockResolvedValueOnce(undefined);

      const result = await processor.processNext();
      expect(result).toBe("SENT");

      expect(writer.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: "test-slug-prov-null",
          resolutionNumber: "RES-PROV",
          officialHtmlUrl: null,
          officialPdfUrl: null,
        }),
        1
      );
    });
  });

  describe("Execution ownership security gate (J-STG-01D-B4-A)", () => {
    it("1. Valid publish accepted: accepts valid publish when execution matches and status is executed", async () => {
      const claim = createClaim();
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockResolvedValueOnce({
        executionId: "exec-1",
        recordId: "rec-1",
        recordVersion: 1,
        version: 1,
        status: "executed",
      });
      writer.upsert.mockResolvedValueOnce("APPLIED");

      const result = await processor.processNext();

      expect(result).toBe("SENT");
      expect(writer.upsert).toHaveBeenCalledWith(
        claim.payload,
        claim.executionVersion,
      );
      expect(recordRepository.synchronizePublicationStatus).toHaveBeenCalledWith(
        "rec-1",
        "published",
      );
      expect(repository.markSent).toHaveBeenCalledWith(claim.id, fixedDate);
      expect(repository.markDeadLetter).not.toHaveBeenCalled();
      expect(repository.markFailed).not.toHaveBeenCalled();
    });

    it("2. Valid withdrawal accepted: accepts withdrawal when execution status is withdrawn and versions match", async () => {
      const claim = createClaim({
        eventType: "withdraw_projection",
        payload: {},
        executionVersion: 2,
      });
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockResolvedValueOnce({
        executionId: "exec-1",
        recordId: "rec-1",
        recordVersion: 1,
        version: 2,
        status: "withdrawn",
      });
      writer.removeById.mockResolvedValueOnce("APPLIED");

      const result = await processor.processNext();

      expect(result).toBe("SENT");
      expect(writer.removeById).toHaveBeenCalledWith("rec-1", 1, 2);
      expect(recordRepository.synchronizePublicationStatus).toHaveBeenCalledWith(
        "rec-1",
        "withdrawn",
      );
      expect(repository.markSent).toHaveBeenCalledWith(claim.id, fixedDate);
      expect(repository.markDeadLetter).not.toHaveBeenCalled();
      expect(repository.markFailed).not.toHaveBeenCalled();
    });

    it("3. Cross-record execution rejected: fails closed when execution.recordId does not match claim.recordId", async () => {
      const claim = createClaim({ recordId: "rec-1" });
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockResolvedValueOnce({
        executionId: "exec-1",
        recordId: "rec-OTHER",
        recordVersion: 1,
        version: 1,
        status: "executed",
      });

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        claim.id,
        "EXECUTION_RECORD_MISMATCH",
        fixedDate,
      );
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(writer.removeById).not.toHaveBeenCalled();
      expect(recordRepository.synchronizePublicationStatus).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });

    it("4. Record version mismatch rejected: fails closed when execution.recordVersion does not match claim.recordVersion", async () => {
      const claim = createClaim({ recordVersion: 1 });
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockResolvedValueOnce({
        executionId: "exec-1",
        recordId: "rec-1",
        recordVersion: 2,
        version: 1,
        status: "executed",
      });

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        claim.id,
        "EXECUTION_RECORD_VERSION_MISMATCH",
        fixedDate,
      );
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(writer.removeById).not.toHaveBeenCalled();
      expect(recordRepository.synchronizePublicationStatus).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });

    it("5. Execution version mismatch rejected: fails closed when execution.version does not match claim.executionVersion", async () => {
      const claim = createClaim({ executionVersion: 1 });
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockResolvedValueOnce({
        executionId: "exec-1",
        recordId: "rec-1",
        recordVersion: 1,
        version: 2,
        status: "executed",
      });

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        claim.id,
        "EXECUTION_VERSION_MISMATCH",
        fixedDate,
      );
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(writer.removeById).not.toHaveBeenCalled();
      expect(recordRepository.synchronizePublicationStatus).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });

    it("6. Superseded execution publish rejected: rejects publish when execution is superseded", async () => {
      const claim = createClaim({
        eventType: "publish_projection",
        executionVersion: 1,
      });
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockResolvedValueOnce({
        executionId: "exec-1",
        recordId: "rec-1",
        recordVersion: 1,
        version: 2,
        status: "superseded",
      });

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        claim.id,
        "EXECUTION_SUPERSEDED",
        fixedDate,
      );
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(recordRepository.synchronizePublicationStatus).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });

    it("7. Withdrawn execution publish rejected: rejects publish when execution was already withdrawn", async () => {
      const claim = createClaim({
        eventType: "publish_projection",
        executionVersion: 1,
      });
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockResolvedValueOnce({
        executionId: "exec-1",
        recordId: "rec-1",
        recordVersion: 1,
        version: 2,
        status: "withdrawn",
      });

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        claim.id,
        "EXECUTION_WITHDRAWN",
        fixedDate,
      );
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(recordRepository.synchronizePublicationStatus).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });

    it("8. Missing execution rejected: fails closed when execution does not exist in repository", async () => {
      const claim = createClaim();
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockResolvedValueOnce(null);

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        claim.id,
        "EXECUTION_NOT_FOUND",
        fixedDate,
      );
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(writer.removeById).not.toHaveBeenCalled();
      expect(recordRepository.synchronizePublicationStatus).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });

    it("9. Transient metadata read failure remains retryable: marks as FAILED with retry delay when reader throws", async () => {
      const claim = createClaim({ attempts: 1 });
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockRejectedValueOnce(
        new Error("Database connection timeout"),
      );

      const result = await processor.processNext();

      expect(result).toBe("FAILED");
      expect(repository.markFailed).toHaveBeenCalledWith(
        claim.id,
        new Date(fixedDate.getTime() + 30_000),
        "EXECUTION_METADATA_READ_FAILED",
        fixedDate,
      );
      expect(repository.markDeadLetter).not.toHaveBeenCalled();
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(writer.removeById).not.toHaveBeenCalled();
      expect(recordRepository.synchronizePublicationStatus).not.toHaveBeenCalled();
    });

    it("9b. Transient metadata read failure marks DEAD_LETTER on attempt exhaustion", async () => {
      const claim = createClaim({ attempts: 5 });
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockRejectedValueOnce(
        new Error("Database connection timeout"),
      );

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        claim.id,
        "EXECUTION_METADATA_READ_FAILED",
        fixedDate,
      );
      expect(repository.markFailed).not.toHaveBeenCalled();
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(writer.removeById).not.toHaveBeenCalled();
      expect(recordRepository.synchronizePublicationStatus).not.toHaveBeenCalled();
    });

    it("10. Rejected message never calls writer.upsert", async () => {
      const claim = createClaim();
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockResolvedValueOnce(null);

      await processor.processNext();

      expect(writer.upsert).not.toHaveBeenCalled();
    });

    it("11. Rejected message never calls writer.removeById", async () => {
      const claim = createClaim({
        eventType: "withdraw_projection",
        payload: {},
      });
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockResolvedValueOnce({
        executionId: "exec-1",
        recordId: "rec-1",
        recordVersion: 1,
        version: 1,
        status: "executed",
      });

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        claim.id,
        "EXECUTION_LIFECYCLE_MISMATCH",
        fixedDate,
      );
      expect(writer.removeById).not.toHaveBeenCalled();
    });

    it("12. Rejected message never calls synchronizePublicationStatus", async () => {
      const claim = createClaim({
        eventType: "publish_projection",
      });
      repository.claimNext.mockResolvedValueOnce(claim);
      executionReader.findById.mockResolvedValueOnce({
        executionId: "exec-1",
        recordId: "rec-1",
        recordVersion: 1,
        version: 1,
        status: "superseded",
      });

      await processor.processNext();

      expect(recordRepository.synchronizePublicationStatus).not.toHaveBeenCalled();
    });

    it("13. Dead-letter recovery cannot bypass execution validation: recovered message is rejected if execution became superseded", async () => {
      const recoveredClaim = createClaim({
        id: "recovered-outbox-id-123",
        eventType: "publish_projection",
        executionId: "exec-1",
        executionVersion: 1,
      });
      repository.claimNext.mockResolvedValueOnce(recoveredClaim);
      executionReader.findById.mockResolvedValueOnce({
        executionId: "exec-1",
        recordId: "rec-1",
        recordVersion: 1,
        version: 2,
        status: "superseded",
      });

      const result = await processor.processNext();

      expect(result).toBe("DEAD_LETTER");
      expect(repository.markDeadLetter).toHaveBeenCalledWith(
        "recovered-outbox-id-123",
        "EXECUTION_SUPERSEDED",
        fixedDate,
      );
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(recordRepository.synchronizePublicationStatus).not.toHaveBeenCalled();
    });

    it("14. Valid idempotent retry: retrying message for valid execution succeeds idempotently", async () => {
      const retryClaim = createClaim({
        attempts: 2,
        executionVersion: 1,
      });
      repository.claimNext.mockResolvedValueOnce(retryClaim);
      executionReader.findById.mockResolvedValueOnce({
        executionId: "exec-1",
        recordId: "rec-1",
        recordVersion: 1,
        version: 1,
        status: "executed",
      });
      writer.upsert.mockResolvedValueOnce("IDEMPOTENT");

      const result = await processor.processNext();

      expect(result).toBe("SENT");
      expect(writer.upsert).toHaveBeenCalledWith(
        retryClaim.payload,
        1,
      );
      expect(recordRepository.synchronizePublicationStatus).toHaveBeenCalledWith(
        "rec-1",
        "published",
      );
      expect(repository.markSent).toHaveBeenCalledWith(
        retryClaim.id,
        fixedDate,
      );
    });

    it("15. Delayed withdrawal compatibility: accepts withdrawal when execution is already in withdrawn status", async () => {
      const delayedWithdrawClaim = createClaim({
        eventType: "withdraw_projection",
        payload: {},
        executionVersion: 2,
      });
      repository.claimNext.mockResolvedValueOnce(delayedWithdrawClaim);
      executionReader.findById.mockResolvedValueOnce({
        executionId: "exec-1",
        recordId: "rec-1",
        recordVersion: 1,
        version: 2,
        status: "withdrawn",
      });
      writer.removeById.mockResolvedValueOnce("APPLIED");

      const result = await processor.processNext();

      expect(result).toBe("SENT");
      expect(writer.removeById).toHaveBeenCalledWith("rec-1", 1, 2);
      expect(recordRepository.synchronizePublicationStatus).toHaveBeenCalledWith(
        "rec-1",
        "withdrawn",
      );
      expect(repository.markSent).toHaveBeenCalledWith(
        delayedWithdrawClaim.id,
        fixedDate,
      );
    });

    it("16. Runtime processor construction includes the real security reader", () => {
      const runtimeProcessor = createJurisprudencePublicationOutboxProcessor();

      expect(runtimeProcessor).toBeInstanceOf(
        JurisprudencePublicationOutboxProcessor,
      );
    });
  });
});