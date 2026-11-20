import type {
  JurisprudencePublicationExecutionMetadata,
  JurisprudencePublicationExecutionReader,
  JurisprudencePublicationOutboxProcessorRepository,
  JurisprudencePublicationStatusSynchronizer,
  ProcessNextResult,
} from "@/types/jurisprudence-publication-outbox-processor";
import type { JurisprudencePublicProjectionWriter } from "@/types/jurisprudence-public-projection-writer";
import { getJurisprudenceOutboxRetryDelayMs } from "./jurisprudence-publication-outbox-policy";
import {
  jurisprudencePublishOutboxPayloadSchema,
  jurisprudenceWithdrawOutboxPayloadSchema,
} from "./jurisprudence-publication-outbox-schemas";

export class JurisprudencePublicationOutboxProcessor {
  private readonly repository: JurisprudencePublicationOutboxProcessorRepository;
  private readonly writer: JurisprudencePublicProjectionWriter;
  private readonly recordRepository: JurisprudencePublicationStatusSynchronizer;
  private readonly executionReader: JurisprudencePublicationExecutionReader;
  private readonly clock: () => Date;

  constructor(
    repository: JurisprudencePublicationOutboxProcessorRepository,
    writer: JurisprudencePublicProjectionWriter,
    recordRepository: JurisprudencePublicationStatusSynchronizer,
    executionReader: JurisprudencePublicationExecutionReader,
    clock: () => Date = () => new Date(),
  ) {
    this.repository = repository;
    this.writer = writer;
    this.recordRepository = recordRepository;
    this.executionReader = executionReader;
    this.clock = clock;
  }

  async processNext(): Promise<ProcessNextResult> {
    const now = this.clock();
    const claim = await this.repository.claimNext(now);

    if (!claim) {
      return "NO_WORK";
    }

    let executePublicWrite: () => Promise<unknown>;

    if (claim.eventType === "publish_projection") {
      const parsed =
        jurisprudencePublishOutboxPayloadSchema.safeParse(
          claim.payload,
        );

      if (!parsed.success) {
        await this.repository.markDeadLetter(
          claim.id,
          "INVALID_OUTBOX_PAYLOAD",
          now,
        );

        return "DEAD_LETTER";
      }

      const payload = parsed.data;

      if (
        payload.id !== claim.recordId ||
        payload.recordVersion !== claim.recordVersion
      ) {
        await this.repository.markDeadLetter(
          claim.id,
          "OUTBOX_ENVELOPE_MISMATCH",
          now,
        );

        return "DEAD_LETTER";
      }

      executePublicWrite = async () => {
        await this.writer.upsert(
          payload,
          claim.executionVersion,
        );
        await this.recordRepository.synchronizePublicationStatus(
          claim.recordId,
          "published",
        );
      };
    } else if (
      claim.eventType === "withdraw_projection"
    ) {
      const parsed =
        jurisprudenceWithdrawOutboxPayloadSchema.safeParse(
          claim.payload,
        );

      if (!parsed.success) {
        await this.repository.markDeadLetter(
          claim.id,
          "INVALID_OUTBOX_PAYLOAD",
          now,
        );

        return "DEAD_LETTER";
      }

      executePublicWrite = async () => {
        await this.writer.removeById(
          claim.recordId,
          claim.recordVersion,
          claim.executionVersion,
        );
        await this.recordRepository.synchronizePublicationStatus(
          claim.recordId,
          "withdrawn",
        );
      };
    } else {
      await this.repository.markDeadLetter(
        claim.id,
        "UNSUPPORTED_OUTBOX_EVENT",
        now,
      );

      return "DEAD_LETTER";
    }

    // Security Gate: Fail-closed validation of execution identity and lifecycle
    let execution: JurisprudencePublicationExecutionMetadata | null;
    try {
      execution = await this.executionReader.findById(claim.executionId);
    } catch {
      const retryDelay =
        getJurisprudenceOutboxRetryDelayMs(
          claim.attempts,
        );

      if (retryDelay === null) {
        await this.repository.markDeadLetter(
          claim.id,
          "EXECUTION_METADATA_READ_FAILED",
          now,
        );

        return "DEAD_LETTER";
      }

      const availableAt = new Date(
        now.getTime() + retryDelay,
      );

      await this.repository.markFailed(
        claim.id,
        availableAt,
        "EXECUTION_METADATA_READ_FAILED",
        now,
      );

      return "FAILED";
    }

    // A. Execution exists
    if (!execution) {
      await this.repository.markDeadLetter(
        claim.id,
        "EXECUTION_NOT_FOUND",
        now,
      );

      return "DEAD_LETTER";
    }

    // B. execution.recordId equals claim.recordId
    if (execution.recordId !== claim.recordId) {
      await this.repository.markDeadLetter(
        claim.id,
        "EXECUTION_RECORD_MISMATCH",
        now,
      );

      return "DEAD_LETTER";
    }

    // C. execution.recordVersion equals claim.recordVersion
    if (execution.recordVersion !== claim.recordVersion) {
      await this.repository.markDeadLetter(
        claim.id,
        "EXECUTION_RECORD_VERSION_MISMATCH",
        now,
      );

      return "DEAD_LETTER";
    }

    // D & E. Event type and execution lifecycle compatibility
    if (claim.eventType === "publish_projection") {
      if (execution.status === "superseded") {
        await this.repository.markDeadLetter(
          claim.id,
          "EXECUTION_SUPERSEDED",
          now,
        );

        return "DEAD_LETTER";
      }

      if (execution.status === "withdrawn") {
        await this.repository.markDeadLetter(
          claim.id,
          "EXECUTION_WITHDRAWN",
          now,
        );

        return "DEAD_LETTER";
      }

      if (execution.status !== "executed") {
        await this.repository.markDeadLetter(
          claim.id,
          "EXECUTION_LIFECYCLE_MISMATCH",
          now,
        );

        return "DEAD_LETTER";
      }

      if (execution.version !== claim.executionVersion) {
        await this.repository.markDeadLetter(
          claim.id,
          "EXECUTION_VERSION_MISMATCH",
          now,
        );

        return "DEAD_LETTER";
      }
    } else if (claim.eventType === "withdraw_projection") {
      if (execution.status !== "withdrawn") {
        await this.repository.markDeadLetter(
          claim.id,
          "EXECUTION_LIFECYCLE_MISMATCH",
          now,
        );

        return "DEAD_LETTER";
      }

      if (execution.version !== claim.executionVersion) {
        await this.repository.markDeadLetter(
          claim.id,
          "EXECUTION_VERSION_MISMATCH",
          now,
        );

        return "DEAD_LETTER";
      }
    }

    try {
      await executePublicWrite();
    } catch {
      const retryDelay =
        getJurisprudenceOutboxRetryDelayMs(
          claim.attempts,
        );

      if (retryDelay === null) {
        await this.repository.markDeadLetter(
          claim.id,
          "PUBLIC_PROJECTION_WRITE_FAILED",
          now,
        );

        return "DEAD_LETTER";
      }

      const availableAt = new Date(
        now.getTime() + retryDelay,
      );

      await this.repository.markFailed(
        claim.id,
        availableAt,
        "PUBLIC_PROJECTION_WRITE_FAILED",
        now,
      );

      return "FAILED";
    }

    await this.repository.markSent(
      claim.id,
      now,
    );

    return "SENT";
  }
}
