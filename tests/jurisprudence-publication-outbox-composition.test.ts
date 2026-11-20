import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const constructorCalls: Array<{
  repository: unknown;
  writer: unknown;
  recordRepository: unknown;
  executionReader: unknown;
}> = [];

vi.mock("../lib/jurisprudence/jurisprudence-publication-outbox-processor", () => {
  return {
    JurisprudencePublicationOutboxProcessor: class MockJurisprudencePublicationOutboxProcessor {
      constructor(
        repository: unknown,
        writer: unknown,
        recordRepository: unknown,
        executionReader: unknown,
      ) {
        constructorCalls.push({
          repository,
          writer,
          recordRepository,
          executionReader,
        });
      }
    },
  };
});

import { createJurisprudencePublicationOutboxProcessor } from "../lib/jurisprudence/jurisprudence-publication-outbox-composition";
import { JurisprudencePublicationOutboxProcessor } from "../lib/jurisprudence/jurisprudence-publication-outbox-processor";
import { PostgresJurisprudencePublicationExecutionReader } from "../lib/jurisprudence/postgres-jurisprudence-publication-execution-reader";
import type { JurisprudencePublicationExecutionReader } from "@/types/jurisprudence-publication-outbox-processor";

describe("JurisprudencePublicationOutboxComposition", () => {
  beforeEach(() => {
    constructorCalls.length = 0;
  });

  it("creates the processor with the correct adapters without evaluating environment variables immediately", () => {
    const processor = createJurisprudencePublicationOutboxProcessor();

    expect(processor).toBeInstanceOf(JurisprudencePublicationOutboxProcessor);
  });

  it("wires the real PostgresJurisprudencePublicationExecutionReader into runtime composition by default", () => {
    const processor = createJurisprudencePublicationOutboxProcessor();

    expect(processor).toBeInstanceOf(JurisprudencePublicationOutboxProcessor);
    expect(constructorCalls.length).toBe(1);
    const call = constructorCalls[0];
    if (!call) throw new Error("Expected constructor call");
    expect(call.executionReader).toBeInstanceOf(
      PostgresJurisprudencePublicationExecutionReader,
    );
  });

  it("respects injected executionReader dependency when provided", () => {
    const customReader: JurisprudencePublicationExecutionReader = {
      findById: vi.fn(),
    };
    const processor = createJurisprudencePublicationOutboxProcessor({
      executionReader: customReader,
    });

    expect(processor).toBeInstanceOf(JurisprudencePublicationOutboxProcessor);
    expect(constructorCalls.length).toBe(1);
    const call = constructorCalls[0];
    if (!call) throw new Error("Expected constructor call");
    expect(call.executionReader).toBe(customReader);
  });
});
