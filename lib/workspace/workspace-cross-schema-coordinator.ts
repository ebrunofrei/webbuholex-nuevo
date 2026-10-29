/**
 * Workspace Cross-Schema Transaction Coordinator
 * Governing: EVII-01B.3A
 *
 * Implements a single-transaction PostgreSQL coordination abstraction capable of
 * atomically mutating both workspace_private and hermes_control schemas under the
 * least-privilege workspace_coordinator_runtime role.
 *
 * Invariants:
 * 1. Single PostgreSQL Connection & Single SQL Transaction:
 *    - All operations within withTransaction execute on one reserved connection under one BEGIN...COMMIT / ROLLBACK.
 *    - Cross-schema atomicity is physical and joint: partial commits across schemas are strictly prohibited.
 * 2. Least Privilege Boundary:
 *    - Assumes workspace_coordinator_runtime via SET LOCAL ROLE.
 *    - Does NOT expand hermes_control_runtime or workspace_private_runtime.
 *    - Zero grants on complaints, authorization, or jurisprudence schemas.
 * 3. Operation Compatibility Gating:
 *    - analysis_operations retains existing checks (record_id, record_version > 0, jurisprudence_interpretation).
 *    - CROSS_SCHEMA_ATOMICITY is verified; GENERAL_CONVERSATIONAL_TX1_TX3 is NOT_YET_IMPLEMENTED.
 */

import {
  withWorkspaceCoordinatorRole,
  type WorkspaceCoordinatorRoleDatabaseScope,
  type WorkspaceCoordinatorTransaction,
} from "@/database/roles";

export const CROSS_SCHEMA_COORDINATOR_STATUS = {
  CROSS_SCHEMA_ATOMICITY: "PHYSICALLY_VERIFIED",
  GENERAL_CONVERSATIONAL_TX1_TX3: "NOT_YET_IMPLEMENTED",
} as const;

export type CrossSchemaAtomicityStatus =
  (typeof CROSS_SCHEMA_COORDINATOR_STATUS)["CROSS_SCHEMA_ATOMICITY"];
export type GeneralConversationalStatus =
  (typeof CROSS_SCHEMA_COORDINATOR_STATUS)["GENERAL_CONVERSATIONAL_TX1_TX3"];

export class WorkspaceCrossSchemaCoordinatorError extends Error {
  readonly causeError?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "WorkspaceCrossSchemaCoordinatorError";
    this.causeError = cause;
  }
}

/**
 * Contract for a single-transaction cross-schema coordinator.
 */
export interface WorkspaceCrossSchemaTransactionCoordinator {
  withTransaction<T>(
    operation: (tx: WorkspaceCoordinatorTransaction) => Promise<T>
  ): Promise<T>;
}

/**
 * Concrete PostgreSQL implementation of the cross-schema coordinator.
 * Operates strictly on a single connection and single PostgreSQL transaction
 * scoped to workspace_coordinator_runtime.
 */
export class PostgresWorkspaceCrossSchemaCoordinator
  implements WorkspaceCrossSchemaTransactionCoordinator
{
  readonly #db: WorkspaceCoordinatorRoleDatabaseScope;

  constructor(db: WorkspaceCoordinatorRoleDatabaseScope) {
    this.#db = db;
  }

  async withTransaction<T>(
    operation: (tx: WorkspaceCoordinatorTransaction) => Promise<T>
  ): Promise<T> {
    try {
      return await withWorkspaceCoordinatorRole(this.#db, operation);
    } catch (error) {
      if (error instanceof WorkspaceCrossSchemaCoordinatorError) {
        throw error;
      }
      throw new WorkspaceCrossSchemaCoordinatorError(
        "cross_schema_transaction_execution_failed",
        error
      );
    }
  }
}

/**
 * Strictly typed input for atomic cross-schema binding of an operation and a message.
 */
export interface CrossSchemaAtomicBindingInput<TOperation, TMessage> {
  readonly insertOperation: (
    tx: WorkspaceCoordinatorTransaction
  ) => Promise<TOperation>;
  readonly insertMessage: (
    tx: WorkspaceCoordinatorTransaction,
    operation: TOperation
  ) => Promise<TMessage>;
}

/**
 * Strongly typed receipt returned upon successful joint commit of cross-schema entities.
 */
export interface CrossSchemaAtomicBindingReceipt<TOperation, TMessage> {
  readonly status: "COMMITTED";
  readonly operation: TOperation;
  readonly message: TMessage;
}

/**
 * Atomically binds an operation and a message within a single PostgreSQL transaction.
 * If either insert fails, the entire transaction rolls back in the database engine.
 */
export async function executeCrossSchemaAtomicBinding<TOperation, TMessage>(
  coordinator: WorkspaceCrossSchemaTransactionCoordinator,
  binding: CrossSchemaAtomicBindingInput<TOperation, TMessage>
): Promise<CrossSchemaAtomicBindingReceipt<TOperation, TMessage>> {
  return await coordinator.withTransaction(async (tx) => {
    const operation = await binding.insertOperation(tx);
    const message = await binding.insertMessage(tx, operation);
    return {
      status: "COMMITTED",
      operation,
      message,
    };
  });
}
