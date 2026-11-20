import "server-only";
import { eq } from "drizzle-orm";
import { getJurisprudenceOutboxDatabase } from "@/database/client";
import { withJurisprudencePublicationOutboxRole } from "@/database/roles";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import { jurisprudencePublicationExecutions } from "@/database/schema/jurisprudence";
import type {
  JurisprudencePublicationExecutionMetadata,
  JurisprudencePublicationExecutionReader,
} from "@/types/jurisprudence-publication-outbox-processor";

export type PostgresJurisprudencePublicationExecutionReaderDependencies = {
  getOutboxDatabase: () => PostgresJsDatabase<typeof schema>;
};

export class PostgresJurisprudencePublicationExecutionReader
  implements JurisprudencePublicationExecutionReader
{
  readonly #deps: PostgresJurisprudencePublicationExecutionReaderDependencies;

  constructor(
    deps?: Partial<PostgresJurisprudencePublicationExecutionReaderDependencies>,
  ) {
    this.#deps = {
      getOutboxDatabase:
        deps?.getOutboxDatabase ?? getJurisprudenceOutboxDatabase,
    };
  }

  async findById(
    executionId: string,
  ): Promise<JurisprudencePublicationExecutionMetadata | null> {
    const db = this.#deps.getOutboxDatabase();

    return await withJurisprudencePublicationOutboxRole(db, async (tx) => {
      const [row] = await tx
        .select({
          executionId: jurisprudencePublicationExecutions.executionId,
          recordId: jurisprudencePublicationExecutions.recordId,
          recordVersion: jurisprudencePublicationExecutions.recordVersion,
          version: jurisprudencePublicationExecutions.version,
          status: jurisprudencePublicationExecutions.status,
        })
        .from(jurisprudencePublicationExecutions)
        .where(
          eq(
            jurisprudencePublicationExecutions.executionId,
            executionId,
          ),
        )
        .limit(1);

      if (!row) {
        return null;
      }

      return {
        executionId: row.executionId,
        recordId: row.recordId,
        recordVersion: row.recordVersion,
        version: row.version,
        status: row.status,
      };
    });
  }
}
