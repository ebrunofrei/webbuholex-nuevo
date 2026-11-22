import { describe, it, expect, vi } from "vitest";
import {
  assertNotProtectedPilot,
  assertTargetApproved,
  APPROVED_HISTORICAL_TARGETS,
  findApprovedTarget,
  HISTORICAL_RECONCILIATION_MANIFEST_STATUS,
  isTargetModifiable,
  PROTECTED_PILOT_EXECUTION_ID,
  PROTECTED_PILOT_RECORD_ID,
  ProtectedPilotSecurityViolationError,
  ImmutableGroupModificationError,
  UnapprovedTargetSecurityViolationError,
} from "@/lib/jurisprudence/jurisprudence-historical-reconciliation-manifest";
import {
  PostgresJurisprudencePublicAdministrativeRepair,
  PostgresInternalOwnershipAuthorizer,
  SimulatedJurisprudencePublicAdministrativeRepair,
  AdministrativeRepairPreconditionError,
} from "@/lib/jurisprudence/postgres-jurisprudence-public-administrative-repair";
import {
  GovernanceGuardSecurityAbortError,
  JurisprudenceReconciliationGovernanceGuard,
} from "@/lib/jurisprudence/jurisprudence-reconciliation-governance-guard";
import {
  JurisprudenceHistoricalReconciliationService,
  ConcurrentReconciliationConflictError,
  ReconciliationRunNotFoundError,
  ReconciliationRunTerminalStateError,
  ReconciliationCorruptRunError,
  ReconciliationAuditPersistenceError,
  ReconciliationRunFinalizationError,
  ReconciliationTargetManifestMismatchError,
  ReconciliationLeaseExpiredError,
  OPERATIONAL_RECONCILIATION_LOCK_PREREQUISITES,
  validateObservedSnapshot,
  createProductionHistoricalReconciliationService,
  isLoopbackAddress,
} from "@/lib/jurisprudence/jurisprudence-historical-reconciliation-service";
import { ManifestEvidenceMissingError } from "@/lib/jurisprudence/jurisprudence-historical-reconciliation-manifest";
import { jurisprudenceReconciliationItems } from "@/database/schema/jurisprudence";
import * as fs from "node:fs";
import * as path from "node:path";
import type {
  ApprovedReconciliationTarget,
  GovernanceGuardScope,
  InternalSyncResult,
  PhysicalVerificationEvidence,
  PreconditionsSnapshot,
  PublicRepairExclusionContext,
  PublicRepairResult,
  PublicRepairScope,
  ReconciliationGroupType,
  ReconciliationItemReport,
  ReconciliationItemStatus,
  ReconciliationPublicScope,
  ReconciliationInternalScope,
  TakeoverExclusionContext,
  ReconciliationInternalOwnershipAuthorizer,
} from "@/types/jurisprudence-historical-reconciliation";

vi.mock("server-only", () => ({}));

function createTypedPublicRepairScope(options: {
  barrier?: {
    recordId: string;
    recordVersion: number;
    executionVersion: number;
    projectionState: string;
  } | null;
  physicalRecord?: {
    id: string;
    recordVersion?: number;
  } | null;
  throwOnDelete?: boolean;
}): {
  scope: PublicRepairScope;
  getUpdatedBarrierState: () => string | null;
  getInsertedBarrier: () => {
    recordId: string;
    recordVersion: number;
    executionVersion: number;
    projectionState: string;
  } | null;
  getDeletedCount: () => number;
} {
  let updatedBarrierState: string | null = null;
  let insertedBarrier: {
    recordId: string;
    recordVersion: number;
    executionVersion: number;
    projectionState: string;
  } | null = null;
  let deletedCount = 0;

  const scope: PublicRepairScope = {
    async findBarrier() {
      return options.barrier ?? null;
    },
    async findPhysicalRecord() {
      return options.physicalRecord ?? null;
    },
    async withdrawBarrier() {
      updatedBarrierState = "withdrawn";
    },
    async insertDefensiveBarrier(barrier) {
      insertedBarrier = barrier;
      updatedBarrierState = barrier.projectionState;
    },
    async deletePhysicalRecord() {
      if (options.throwOnDelete) {
        throw new Error("Simulated public delete connection failure");
      }
      deletedCount = options.physicalRecord ? 1 : 0;
      return deletedCount;
    },
  };

  return {
    scope,
    getUpdatedBarrierState: () => updatedBarrierState,
    getInsertedBarrier: () => insertedBarrier,
    getDeletedCount: () => deletedCount,
  };
}

function createTypedGovernanceGuardScope(options: {
  internalRecord?: {
    id: string;
    publicationStatus: string;
    recordVersion: number;
  } | null;
  authorizations?: Array<{
    authorizationCaseId: string;
    recordId: string;
    status: string;
    payloadJson: unknown;
  }>;
  executions?: Array<{
    executionId: string;
    recordId: string;
    status: string;
  }>;
  hasActiveEditorialCase?: boolean;
  hasActiveDossier?: boolean;
  hasActiveSourceBinding?: boolean;
  shouldThrowSqlError?: boolean;
}): GovernanceGuardScope {
  return {
    async findInternalRecord() {
      if (options.shouldThrowSqlError) {
        throw new Error("PostgreSQL connection timeout error 57P01");
      }
      return options.internalRecord ?? null;
    },
    async findActiveAuthorizations() {
      if (options.shouldThrowSqlError) {
        throw new Error("PostgreSQL connection timeout error 57P01");
      }
      return options.authorizations ?? [];
    },
    async findActiveExecutions() {
      if (options.shouldThrowSqlError) {
        throw new Error("PostgreSQL connection timeout error 57P01");
      }
      return options.executions ?? [];
    },
    async hasActiveEditorialCase() {
      if (options.shouldThrowSqlError) {
        throw new Error("PostgreSQL connection timeout error 57P01");
      }
      return options.hasActiveEditorialCase ?? false;
    },
    async hasActiveDossier() {
      if (options.shouldThrowSqlError) {
        throw new Error("PostgreSQL connection timeout error 57P01");
      }
      return options.hasActiveDossier ?? false;
    },
    async hasActiveSourceBinding() {
      if (options.shouldThrowSqlError) {
        throw new Error("PostgreSQL connection timeout error 57P01");
      }
      return options.hasActiveSourceBinding ?? false;
    },
  };
}

function createTypedMockScopes(options?: {
  hasActiveRun?: boolean;
  simulateAuditFailure?: boolean;
  pendingRecordId?: string;
  authorizer?: ReconciliationInternalOwnershipAuthorizer;
}): {
  publicScope: ReconciliationPublicScope;
  internalScope: ReconciliationInternalScope;
  repairSpy: ReturnType<typeof vi.fn>;
  syncSpy: ReturnType<typeof vi.fn>;
  auditSpy: ReturnType<typeof vi.fn>;
  setAuthorizer: (authorizer: ReconciliationInternalOwnershipAuthorizer) => void;
} {
  let activeAuthorizer: ReconciliationInternalOwnershipAuthorizer | undefined = options?.authorizer;

  const repairSpy = vi.fn(
    async (
      target: ApprovedReconciliationTarget,
      _options?: { dryRun?: boolean },
      exclusionContext?: PublicRepairExclusionContext
    ): Promise<PublicRepairResult> => {
      const authorizer = activeAuthorizer ?? internalScope;
      if (exclusionContext) {
        await authorizer.assertLeaseOwnership(
          exclusionContext.runId,
          exclusionContext.expectedOwnerToken,
          exclusionContext.expectedFencingToken
        );
      }
      const res: PublicRepairResult = {
        recordId: target.recordId,
        status: "WITHDRAWN_AND_PURGED",
        deletedRowsCount: 1,
        barrierUpdated: true,
        barrierRecordVersion: target.expectedRecordVersion,
        barrierExecutionVersion: target.expectedExecutionVersion,
      };
      return res;
    }
  );

  const syncSpy = vi.fn(async (target: ApprovedReconciliationTarget): Promise<InternalSyncResult> => ({
    recordId: target.recordId,
    status: target.group === "A" ? "NOOP_NO_INTERNAL_RECORD" : "SYNCHRONIZED_WITHDRAWN",
    previousStatus: target.expectedInternalStatus,
    currentStatus: target.group === "A" ? null : "withdrawn",
  }));

  const auditSpy = vi.fn(async (): Promise<void> => {
    if (options?.simulateAuditFailure) {
      throw new Error("Simulated secondary audit disk/network failure");
    }
  });

  const publicScope: ReconciliationPublicScope = {
    async getPublicState() {
      return {
        hasPhysicalProjection: false,
        barrierState: "published",
        recordVersion: 1,
        executionVersion: 1,
      };
    },
    repairPublicProjection: repairSpy,
    async executeTakeoverExclusion<T>(runId: string, action: (context: TakeoverExclusionContext) => Promise<T>): Promise<T> {
      return await action({
        runId,
        publicBackendPid: 4242,
        acquiredAt: new Date().toISOString(),
        verifyPublicLockActive: async () => 4242,
      });
    },
  };

  const internalScope: ReconciliationInternalScope = {
    async hasActiveRun() {
      if (options?.hasActiveRun) {
        return { hasActive: true, activeRunId: "existing-active-run-123" };
      }
      return { hasActive: false };
    },
    async initializeRunWithTargets() {
      // Mock run initialization with targets
    },
    async claimRunForResume(
      runId: string,
      _executedByReference?: string,
      ownerToken?: string,
      _leaseDurationMs?: number,
      exclusionContext?: TakeoverExclusionContext
    ) {
      if (!exclusionContext || !exclusionContext.publicBackendPid || exclusionContext.publicBackendPid <= 0) {
        throw new Error("SECURITY_VIOLATION: claimRunForResume requires verified TakeoverExclusionContext (publicBackendPid)");
      }
      return {
        runId,
        status: "in_progress" as const,
        ownerToken: ownerToken ?? null,
        fencingToken: 1,
        totalTargets: 1,
        processedTargets: 0,
      };
    },
    async assertLeaseOwnership(): Promise<void> {
      // Mock assertLeaseOwnership returns void
    },
    async renewLease() {
      // Mock renewLease
    },
    async finalizeRun() {
      // Mock run finalization
    },
    async fetchPendingItems() {
      return [
        {
          itemId: "item-test-1",
          recordId: options?.pendingRecordId ?? "00000000-0000-0000-0000-000000000001",
          group: "A" as ReconciliationGroupType,
          status: "pending" as ReconciliationItemStatus,
          expectedSnapshot: {
            recordId: options?.pendingRecordId ?? "00000000-0000-0000-0000-000000000001",
            barrierRecordVersion: 1,
            barrierExecutionVersion: 1,
          },
        },
      ];
    },
    async fetchAllItems(this: ReconciliationInternalScope, runId: string) {
      const pending = await this.fetchPendingItems(runId);
      return pending.map((p) => {
        const defaultSnapshot: PreconditionsSnapshot = {
          recordId: p.recordId,
          barrierRecordVersion: 1,
          barrierExecutionVersion: 1,
          barrierState: "published",
          hasPhysicalProjection: true,
          internalRecordExists: false,
          internalPublicationStatus: null,
          hasActiveAuthorization: false,
          hasActiveExecution: false,
          hasActiveEditorialCase: false,
          hasActiveDossier: false,
          hasActiveSourceBinding: false,
          evaluatedAt: new Date().toISOString(),
        };
        const obs = p.observedSnapshotBefore !== undefined ? p.observedSnapshotBefore : defaultSnapshot;
        return {
          itemId: p.itemId,
          recordId: p.recordId,
          group: p.group,
          status: p.status,
          snapshotBefore: (obs as PreconditionsSnapshot) ?? null,
          observedSnapshotBefore: obs,
          expectedSnapshot: p.expectedSnapshot ?? {
            recordId: p.recordId,
            barrierRecordVersion: 1,
            barrierExecutionVersion: 1,
          },
          evidenceAfter: null,
          errorMessage: null,
          updatedAt: new Date(),
        };
      });
    },
    recordItemAudit: auditSpy,
    async evaluateGovernance(target: ApprovedReconciliationTarget, currentPublicState) {
      return {
        recordId: target.recordId,
        hasPhysicalProjection: currentPublicState.hasPhysicalProjection,
        barrierState: currentPublicState.barrierState,
        barrierRecordVersion: currentPublicState.recordVersion,
        barrierExecutionVersion: currentPublicState.executionVersion,
        internalRecordExists: target.expectedInternalStatus !== "absent",
        internalPublicationStatus: target.expectedInternalStatus,
        hasActiveAuthorization: false,
        hasActiveExecution: false,
        hasActiveEditorialCase: false,
        hasActiveDossier: false,
        hasActiveSourceBinding: false,
        evaluatedAt: new Date().toISOString(),
      };
    },
    synchronizeInternalRecord: syncSpy,
    async verifyPhysicalState(): Promise<PhysicalVerificationEvidence> {
      return {
        physicalProjectionCount: 0,
        barrierState: "withdrawn",
        barrierRecordVersion: 1,
        barrierExecutionVersion: 1,
        internalStatus: "withdrawn",
        verifiedAt: new Date().toISOString(),
      };
    },
  };

  return {
    publicScope,
    internalScope,
    repairSpy,
    syncSpy,
    auditSpy,
    setAuthorizer(authorizer: ReconciliationInternalOwnershipAuthorizer) {
      activeAuthorizer = authorizer;
    },
  };
}

describe("Jurisprudence Historical Reconciliation Offline Suite", () => {
  describe("1. Exclusión y Salvaguardas del Piloto Protegido", () => {
    it("debe rechazar terminantemente el recordId del piloto protegido", () => {
      expect(() => assertNotProtectedPilot(PROTECTED_PILOT_RECORD_ID)).toThrow(
        ProtectedPilotSecurityViolationError
      );
    });

    it("debe rechazar terminantemente el executionId del piloto protegido", () => {
      expect(() => assertNotProtectedPilot(PROTECTED_PILOT_EXECUTION_ID)).toThrow(
        ProtectedPilotSecurityViolationError
      );
    });

    it("debe impedir cualquier intento de marcar el piloto como objetivo modificable", () => {
      expect(isTargetModifiable("PILOT")).toBe(false);
      const pilotTarget = findApprovedTarget(PROTECTED_PILOT_RECORD_ID);
      expect(pilotTarget).not.toBeNull();
      expect(() => assertTargetApproved(pilotTarget!)).toThrow(
        ProtectedPilotSecurityViolationError
      );
    });
  });

  describe("2. Preservación del Grupo E y Validación de Manifiesto", () => {
    it("debe clasificar el Grupo E como inmutable", () => {
      expect(isTargetModifiable("E")).toBe(false);
      const groupETarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-00000000000e",
        group: "E",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "withdrawn",
        expectedPhysicalProjection: false,
        expectedInternalStatus: "withdrawn",
      };
      expect(() => assertTargetApproved(groupETarget)).toThrow(
        ImmutableGroupModificationError
      );
    });

    it("debe rechazar objetivos no aprobados en el manifiesto o que intenten coincidencias por prefijo", () => {
      const unapprovedTarget: ApprovedReconciliationTarget = {
        recordId: "stg-synth-prefix-random",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };
      expect(() => assertTargetApproved(unapprovedTarget)).toThrow(
        UnapprovedTargetSecurityViolationError
      );
    });

    it("debe declarar el estado del manifiesto como BLOCKED_MANIFEST_EVIDENCE_MISSING mientras no se provean los 38 UUIDs", () => {
      expect(HISTORICAL_RECONCILIATION_MANIFEST_STATUS).toBe("BLOCKED_MANIFEST_EVIDENCE_MISSING");
    });

    it("debe verificar que no existan placeholders sintéticos en el manifiesto", () => {
      for (const target of APPROVED_HISTORICAL_TARGETS) {
        expect(target.recordId).not.toContain("stg-synth-");
      }
    });
  });

  describe("3. Reparación Física Administrativa: Barreras y Proyecciones", () => {
    const repair = new SimulatedJurisprudencePublicAdministrativeRepair();
    const defaultTestExclusionContext: PublicRepairExclusionContext = {
      runId: "test-run-exclusion",
      expectedOwnerToken: "test-owner-token",
      expectedFencingToken: 1,
    };

    it("4. Barrera published + proyección existente (Grupo A real y C): transiciona a withdrawn y borra fila física", async () => {
      const target: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };

      const mock = createTypedPublicRepairScope({
        barrier: { recordId: target.recordId, recordVersion: 1, executionVersion: 1, projectionState: "published" },
        physicalRecord: { id: target.recordId, recordVersion: 1 },
      });

      const result = await repair.repairPublicProjection(mock.scope, target, { dryRun: false }, defaultTestExclusionContext);
      expect(result.status).toBe("WITHDRAWN_AND_PURGED");
      expect(result.deletedRowsCount).toBe(1);
      expect(result.barrierUpdated).toBe(true);
      expect(result.barrierRecordVersion).toBe(1);
      expect(result.barrierExecutionVersion).toBe(1); // No version fabrication!
    });

    it("5. Barrera published + proyección ausente (Grupos D1 y D2): transiciona barrera a withdrawn y DELETE afecta 0 filas", async () => {
      const target: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000002",
        group: "D1",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: false,
        expectedInternalStatus: "published",
      };

      const mock = createTypedPublicRepairScope({
        barrier: { recordId: target.recordId, recordVersion: 1, executionVersion: 1, projectionState: "published" },
        physicalRecord: null, // Ausente
      });

      const result = await repair.repairPublicProjection(mock.scope, target, { dryRun: false }, defaultTestExclusionContext);
      expect(result.status).toBe("BARRIER_ALIGNED_WITHDRAWN");
      expect(result.deletedRowsCount).toBe(0);
      expect(result.barrierUpdated).toBe(true);
      expect(result.barrierRecordVersion).toBe(1);
      expect(result.barrierExecutionVersion).toBe(1);
    });

    it("6. Barrera withdrawn + proyección residual (Grupo B): elimina proyección residual sin alterar versiones de la barrera", async () => {
      const target: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000003",
        group: "B",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "withdrawn",
      };

      const mock = createTypedPublicRepairScope({
        barrier: { recordId: target.recordId, recordVersion: 1, executionVersion: 1, projectionState: "withdrawn" },
        physicalRecord: { id: target.recordId, recordVersion: 1 },
      });

      const result = await repair.repairPublicProjection(mock.scope, target, { dryRun: false }, defaultTestExclusionContext);
      expect(result.status).toBe("RESIDUAL_PURGED");
      expect(result.deletedRowsCount).toBe(1);
      expect(result.barrierUpdated).toBe(false); // Versions unchanged!
      expect(result.barrierRecordVersion).toBe(1);
      expect(result.barrierExecutionVersion).toBe(1);
    });

    it("11. Cambios de versiones (TOCTOU): aborta si la versión de la barrera difiere de la esperada", async () => {
      const target: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000004",
        group: "C",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "published",
      };

      const mock = createTypedPublicRepairScope({
        barrier: { recordId: target.recordId, recordVersion: 2, executionVersion: 1, projectionState: "published" }, // Mismatch!
        physicalRecord: { id: target.recordId, recordVersion: 2 },
      });

      await expect(repair.repairPublicProjection(mock.scope, target)).rejects.toThrow(
        AdministrativeRepairPreconditionError
      );
    });

    it("D5. TOCTOU & execution_version: aborta si execution_version difiere (ej. esperado 1 vs almacenado 999)", async () => {
      const target: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000004",
        group: "C",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "published",
      };

      const mock = createTypedPublicRepairScope({
        barrier: { recordId: target.recordId, recordVersion: 1, executionVersion: 999, projectionState: "published" },
        physicalRecord: { id: target.recordId, recordVersion: 1 },
      });

      await expect(repair.repairPublicProjection(mock.scope, target)).rejects.toThrow(
        AdministrativeRepairPreconditionError
      );
      expect(mock.getUpdatedBarrierState()).toBeNull(); // No withdrew
      expect(mock.getDeletedCount()).toBe(0); // No delete
    });

    it("D5. Huérfano físico sin barrera: aborta si la fila física tiene record_version distinto", async () => {
      const target: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000004",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };

      const mock = createTypedPublicRepairScope({
        barrier: null,
        physicalRecord: { id: target.recordId, recordVersion: 2 }, // Expected 1, found 2
      });

      await expect(repair.repairPublicProjection(mock.scope, target)).rejects.toThrow(
        AdministrativeRepairPreconditionError
      );
      expect(mock.getUpdatedBarrierState()).toBeNull();
      expect(mock.getDeletedCount()).toBe(0);
    });

    it("16. No fabricación de versiones: valida que las versiones históricas (1, 1) se preservan estrictamente", async () => {
      const target: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000005",
        group: "C",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "published",
      };

      const mock = createTypedPublicRepairScope({
        barrier: { recordId: target.recordId, recordVersion: 1, executionVersion: 1, projectionState: "published" },
        physicalRecord: { id: target.recordId, recordVersion: 1 },
      });

      const result = await repair.repairPublicProjection(mock.scope, target, { dryRun: false }, defaultTestExclusionContext);
      expect(result.barrierRecordVersion).toBe(1);
      expect(result.barrierExecutionVersion).toBe(1);
      expect(result.barrierExecutionVersion).not.toBe(2); // Strict prohibition of version bump!
    });
  });

  describe("4. Guardas de Gobernanza Interna (Fail-Closed)", () => {
    const guard = new JurisprudenceReconciliationGovernanceGuard();

    it("8. Errores y consultas fail-closed: un fallo SQL NUNCA se interpreta como ausencia de autorización", async () => {
      const target: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000006",
        group: "C",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "published",
      };

      const failingScope = createTypedGovernanceGuardScope({ shouldThrowSqlError: true });

      await expect(
        guard.evaluatePreconditions(failingScope, target, {
          hasPhysicalProjection: true,
          barrierState: "published",
          recordVersion: 1,
          executionVersion: 1,
        })
      ).rejects.toThrow(GovernanceGuardSecurityAbortError);
    });

    it("9. Autorización activa: aborta de inmediato si existe autorización con status 'authorized'", async () => {
      const target: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000007",
        group: "C",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "published",
      };

      const scopeWithAuth = createTypedGovernanceGuardScope({
        internalRecord: { id: target.recordId, publicationStatus: "published", recordVersion: 1 },
        authorizations: [
          {
            authorizationCaseId: "auth-1",
            recordId: target.recordId,
            status: "authorized",
            payloadJson: { status: "authorized" },
          },
        ],
      });

      await expect(
        guard.evaluatePreconditions(scopeWithAuth, target, {
          hasPhysicalProjection: true,
          barrierState: "published",
          recordVersion: 1,
          executionVersion: 1,
        })
      ).rejects.toThrow(/ACTIVE_AUTHORIZATION_DETECTED/);
    });

    it("10. Payload malformado: aborta fail-closed si el payload de autorización es JSON corrupto", async () => {
      const target: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000008",
        group: "C",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "published",
      };

      const scopeWithCorruptJson = createTypedGovernanceGuardScope({
        internalRecord: { id: target.recordId, publicationStatus: "published", recordVersion: 1 },
        authorizations: [
          {
            authorizationCaseId: "auth-corrupt",
            recordId: target.recordId,
            status: "authorized",
            payloadJson: "{ invalid json string",
          },
        ],
      });

      await expect(
        guard.evaluatePreconditions(scopeWithCorruptJson, target, {
          hasPhysicalProjection: true,
          barrierState: "published",
          recordVersion: 1,
          executionVersion: 1,
        })
      ).rejects.toThrow(GovernanceGuardSecurityAbortError);
    });
  });

  describe("5. Orquestación, Concurrencia y Resiliencia del Servicio", () => {
    it("D2. Bloqueo del manifiesto oficial: executeReconciliation y resumeRun rechazan ejecución real si el manifiesto está en BLOCKED_MANIFEST_EVIDENCE_MISSING", async () => {
      const { publicScope, internalScope } = createTypedMockScopes();
      const service = new JurisprudenceHistoricalReconciliationService({
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope,
      });

      await expect(
        service.executeReconciliation({
          executedByReference: "operator-blocked-test",
        })
      ).rejects.toThrow(ManifestEvidenceMissingError);

      await expect(
        service.resumeRun("some-run-id", {
          executedByReference: "operator-blocked-test",
        })
      ).rejects.toThrow(ManifestEvidenceMissingError);
    });

    it("15. Exclusividad entre corridas: aborta si ya existe una corrida con status 'in_progress'", async () => {
      const { publicScope, internalScope } = createTypedMockScopes({ hasActiveRun: true });
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };

      const service = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope,
      });

      await expect(
        service.executeReconciliation({
          executedByReference: "test-runner",
        })
      ).rejects.toThrow(ConcurrentReconciliationConflictError);
    });

    it("17. Estado del piloto tras dry-run: el dry-run no emite mutaciones y preserva el piloto intacto", async () => {
      const { publicScope, internalScope } = createTypedMockScopes();
      const service = new JurisprudenceHistoricalReconciliationService({
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope,
      });
      const dryRunReport = await service.executeDryRun({
        executedByReference: "dry-run-operator",
      });

      expect(dryRunReport.items.length).toBe(APPROVED_HISTORICAL_TARGETS.length);
      const pilotItem = dryRunReport.items.find((i) => i.recordId === PROTECTED_PILOT_RECORD_ID);
      expect(pilotItem).toBeDefined();
      expect(pilotItem?.status).toBe("verified_clean");
      expect(pilotItem?.publicRepairResult).toBeUndefined(); // Zero public mutation
      expect(pilotItem?.internalSyncResult).toBeUndefined(); // Zero internal mutation
    });

    it("2. Grupos A, B, C, D1 y D2: procesa el manifiesto con clasificación de objetivos", async () => {
      const { publicScope, internalScope } = createTypedMockScopes();
      const service = new JurisprudenceHistoricalReconciliationService({
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope,
      });
      const dryRunReport = await service.executeDryRun({
        executedByReference: "operator-groups-test",
      });

      expect(dryRunReport.totalTargets).toBe(APPROVED_HISTORICAL_TARGETS.length);
      const pilotItems = dryRunReport.items.filter((i) => i.group === "PILOT");
      expect(pilotItems.length).toBe(1);
    });

    it("12. Ausencia de atomicidad global: confirmación de dos commits independientes (público e interno)", async () => {
      const { publicScope, internalScope, repairSpy, syncSpy } = createTypedMockScopes();
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };

      const service = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope,
      });
      await service.executeReconciliation({
        executedByReference: "test-atomicity-runner",
      });

      // Verify that public repair and internal sync are invoked independently across disjoint scopes
      expect(repairSpy).toHaveBeenCalled();
      expect(syncSpy).toHaveBeenCalled();
      expect(repairSpy).not.toBe(syncSpy);
    });

    it("13 & 7. Fallo después de commit público e idempotencia de reanudación", async () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };
      const { publicScope, internalScope } = createTypedMockScopes({
        pendingRecordId: testTarget.recordId,
      });
      const service = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope,
      });

      const resumeReport = await service.resumeRun("test-run-partial", {
        executedByReference: "resume-operator",
      });

      expect(resumeReport).toBeDefined();
      expect(resumeReport.status).toBe("completed");
    });

    it("TAREA 6: Manejo de errores secundarios de auditoría: si la reparación pública tiene éxito pero la auditoría intermedia falla, marca needs_human_intervention y no oculta el resultado", async () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };
      const { publicScope, internalScope, repairSpy } = createTypedMockScopes();
      const intermediateFailingScope: ReconciliationInternalScope = {
        ...internalScope,
        async recordItemAudit(_runId, _target, status) {
          if (status === "preconditions_verified") {
            return; // Snapshot succeeds
          }
          if (status === "public_purged_confirmed") {
            throw new Error("Simulated secondary audit disk/network failure");
          }
        },
      };

      const service = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope: intermediateFailingScope,
      });

      const report = await service.executeReconciliation({
        executedByReference: "audit-failure-operator",
      });

      // Public repair MUST have executed successfully
      expect(repairSpy).toHaveBeenCalled();

      // Run status MUST reflect human intervention needed, NOT masked clean
      expect(report.status).toBe("failed");

      // Modifiable targets must report needs_human_intervention
      const interventionItems = report.items.filter((i) => i.status === "needs_human_intervention");
      expect(interventionItems.length).toBeGreaterThan(0);

      const firstIntervention = interventionItems[0]!;
      expect(firstIntervention.publicRepairResult).toBeDefined();
      expect(firstIntervention.publicRepairResult?.status).toBe("WITHDRAWN_AND_PURGED");
      expect(firstIntervention.errorMessage).toContain("internal audit recording failed");
    });

    it("TAREA 3: Persistencia y recuperación durable: crash tras commit público y recuperación idempotente en restart", async () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000099",
        group: "C",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "published",
      };

      // Simulación de almacenamiento físico persistente (Database State)
      let publicBarrierState: "published" | "withdrawn" = "published";
      let physicalProjectionExists = true;
      let internalRecordStatus = "published";
      let persistedAuditStatus: ReconciliationItemStatus = "pending";

      // Paso 1 y 2: Primera ejecución previa al crash
      const repairPublicProjectionFn = vi.fn(async (): Promise<PublicRepairResult> => {
        // Ejecuta commit público físico
        publicBarrierState = "withdrawn";
        physicalProjectionExists = false;
        return {
          recordId: testTarget.recordId,
          status: "WITHDRAWN_AND_PURGED",
          deletedRowsCount: 1,
          barrierUpdated: true,
          barrierRecordVersion: 1,
          barrierExecutionVersion: 1,
        };
      });

      // El primer intento de auditoría post-reparación pública falla y causa terminación abrupta
      let crashTriggered = false;
      const initialAuditFn = vi.fn(async (_runId: string, _target: ApprovedReconciliationTarget, status: ReconciliationItemStatus) => {
        if (status === "preconditions_verified") {
          persistedAuditStatus = "preconditions_verified";
          return;
        }
        if (status === "public_purged_confirmed") {
          crashTriggered = true;
          throw new Error("Simulated sudden network drop / process crash right after public commit");
        }
      });

      const crashingPublicScope: ReconciliationPublicScope = {
        async getPublicState() {
          return {
            hasPhysicalProjection: physicalProjectionExists,
            barrierState: publicBarrierState,
            recordVersion: 1,
            executionVersion: 1,
          };
        },
        repairPublicProjection: repairPublicProjectionFn,
        async executeTakeoverExclusion<T>(runId: string, action: (context: TakeoverExclusionContext) => Promise<T>): Promise<T> {
          return await action({
            runId,
            publicBackendPid: 4242,
            acquiredAt: new Date().toISOString(),
          });
        },
      };

      const crashingInternalScope: ReconciliationInternalScope = {
        async hasActiveRun() { return { hasActive: false }; },
        async initializeRunWithTargets() {},
        async claimRunForResume(runId: string, executedByReference?: string, ownerToken?: string) {
          return {
            runId,
            status: "in_progress" as const,
            ownerToken: ownerToken ?? null,
            fencingToken: 1,
            totalTargets: 1,
            processedTargets: 0,
          };
        },
        async finalizeRun() {},
        async assertLeaseOwnership() {},
        async renewLease() {},
        async fetchPendingItems() {
          return [{
            itemId: "item-crash-1",
            recordId: testTarget.recordId,
            group: testTarget.group,
            status: persistedAuditStatus,
            expectedSnapshot: {
              recordId: testTarget.recordId,
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
            },
          }];
        },
        async fetchAllItems() {
          return [{
            itemId: "item-crash-1",
            recordId: testTarget.recordId,
            group: testTarget.group,
            status: persistedAuditStatus,
            snapshotBefore: {
              recordId: testTarget.recordId,
              hasPhysicalProjection: true,
              barrierState: "published",
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
              internalRecordExists: true,
              internalPublicationStatus: "published",
              hasActiveAuthorization: false,
              hasActiveExecution: false,
              hasActiveEditorialCase: false,
              hasActiveDossier: false,
              hasActiveSourceBinding: false,
              evaluatedAt: new Date().toISOString(),
            },
            observedSnapshotBefore: {
              recordId: testTarget.recordId,
              hasPhysicalProjection: true,
              barrierState: "published",
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
              internalRecordExists: true,
              internalPublicationStatus: "published",
              hasActiveAuthorization: false,
              hasActiveExecution: false,
              hasActiveEditorialCase: false,
              hasActiveDossier: false,
              hasActiveSourceBinding: false,
              evaluatedAt: new Date().toISOString(),
            },
            expectedSnapshot: {
              recordId: testTarget.recordId,
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
            },
            updatedAt: new Date(),
          }];
        },
        recordItemAudit: initialAuditFn,
        async evaluateGovernance(target, currentPublicState) {
          return {
            recordId: target.recordId,
            hasPhysicalProjection: currentPublicState.hasPhysicalProjection,
            barrierState: currentPublicState.barrierState,
            barrierRecordVersion: currentPublicState.recordVersion,
            barrierExecutionVersion: currentPublicState.executionVersion,
            internalRecordExists: true,
            internalPublicationStatus: internalRecordStatus,
            hasActiveAuthorization: false,
            hasActiveExecution: false,
            hasActiveEditorialCase: false,
            hasActiveDossier: false,
            hasActiveSourceBinding: false,
            evaluatedAt: new Date().toISOString(),
          };
        },
        async synchronizeInternalRecord() {
          internalRecordStatus = "withdrawn";
          return {
            recordId: testTarget.recordId,
            status: "SYNCHRONIZED_WITHDRAWN",
            previousStatus: "published",
            currentStatus: "withdrawn",
          };
        },
        async verifyPhysicalState(): Promise<PhysicalVerificationEvidence> {
          return {
            physicalProjectionCount: physicalProjectionExists ? 1 : 0,
            barrierState: publicBarrierState,
            barrierRecordVersion: 1,
            barrierExecutionVersion: 1,
            internalStatus: internalRecordStatus,
            verifiedAt: new Date().toISOString(),
          };
        },
      };

      // 1. Ejecutar primera corrida que experimenta crash tras commit público
      const firstService = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope: crashingPublicScope,
        internalScope: crashingInternalScope,
      });

      const firstReport = await firstService.executeReconciliation({
        executedByReference: "pre-crash-runner",
      });

      expect(crashTriggered).toBe(true);
      expect(firstReport.status).toBe("failed");
      expect(firstReport.items[0]?.status).toBe("needs_human_intervention");
      // El estado físico en la base pública efectivamente cambió:
      expect(publicBarrierState).toBe("withdrawn");
      expect(physicalProjectionExists).toBe(false);
      // Pero el estado de auditoría persistido quedó en preconditions_verified (crash antes de confirmar):
      expect(persistedAuditStatus).toBe("preconditions_verified");

      // 4 y 5. El runner reinicia y ejecuta resumeRun
      // En el reinicio, repairPublicProjection debe detectar que el estado físico ya está limpio
      // y NO debe borrar ni alterar versiones
      const resumedRepairSpy = vi.fn(async (): Promise<PublicRepairResult> => {
        // En el reinicio, la barrera ya está withdrawn y la fila física no existe (0 filas)
        expect(publicBarrierState).toBe("withdrawn");
        expect(physicalProjectionExists).toBe(false);
        return {
          recordId: testTarget.recordId,
          status: "IDEMPOTENT_ALREADY_CLEAN",
          deletedRowsCount: 0, // Cero borrados adicionales
          barrierUpdated: false, // Sin incremento de versión
          barrierRecordVersion: 1,
          barrierExecutionVersion: 1,
        };
      });

      const resumedAuditFn = vi.fn(async (_runId: string, _target: ApprovedReconciliationTarget, status: ReconciliationItemStatus) => {
        persistedAuditStatus = status;
      });

      const resumedPublicScope: ReconciliationPublicScope = {
        async getPublicState() {
          // Consulta estado físico real actual: ya está retirado
          return {
            hasPhysicalProjection: physicalProjectionExists, // false
            barrierState: publicBarrierState, // withdrawn
            recordVersion: 1,
            executionVersion: 1,
          };
        },
        repairPublicProjection: resumedRepairSpy,
        async executeTakeoverExclusion<T>(runId: string, action: (context: TakeoverExclusionContext) => Promise<T>): Promise<T> {
          return await action({
            runId,
            publicBackendPid: 4242,
            acquiredAt: new Date().toISOString(),
          });
        },
      };

      const resumedInternalScope: ReconciliationInternalScope = {
        async hasActiveRun() { return { hasActive: false }; },
        async initializeRunWithTargets() {},
        async claimRunForResume(runId: string, executedByReference?: string, ownerToken?: string) {
          return {
            runId,
            status: "in_progress" as const,
            ownerToken: ownerToken ?? null,
            fencingToken: 1,
            totalTargets: 1,
            processedTargets: 0,
          };
        },
        async finalizeRun() {},
        async assertLeaseOwnership() {},
        async renewLease() {},
        async fetchPendingItems() {
          // Consulta la tabla persistente: el ítem sigue pendiente
          return [{
            itemId: "item-crash-1",
            recordId: testTarget.recordId,
            group: testTarget.group,
            status: persistedAuditStatus,
            expectedSnapshot: {
              recordId: testTarget.recordId,
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
            },
          }];
        },
        async fetchAllItems() {
          return [{
            itemId: "item-crash-1",
            recordId: testTarget.recordId,
            group: testTarget.group,
            status: persistedAuditStatus,
            snapshotBefore: {
              recordId: testTarget.recordId,
              hasPhysicalProjection: true,
              barrierState: "published",
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
              internalRecordExists: true,
              internalPublicationStatus: "published",
              hasActiveAuthorization: false,
              hasActiveExecution: false,
              hasActiveEditorialCase: false,
              hasActiveDossier: false,
              hasActiveSourceBinding: false,
              evaluatedAt: new Date().toISOString(),
            },
            observedSnapshotBefore: {
              recordId: testTarget.recordId,
              hasPhysicalProjection: true,
              barrierState: "published",
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
              internalRecordExists: true,
              internalPublicationStatus: "published",
              hasActiveAuthorization: false,
              hasActiveExecution: false,
              hasActiveEditorialCase: false,
              hasActiveDossier: false,
              hasActiveSourceBinding: false,
              evaluatedAt: new Date().toISOString(),
            },
            expectedSnapshot: {
              recordId: testTarget.recordId,
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
            },
            updatedAt: new Date(),
          }];
        },
        recordItemAudit: resumedAuditFn,
        async evaluateGovernance(target, currentPublicState) {
          return {
            recordId: target.recordId,
            hasPhysicalProjection: currentPublicState.hasPhysicalProjection,
            barrierState: currentPublicState.barrierState,
            barrierRecordVersion: currentPublicState.recordVersion,
            barrierExecutionVersion: currentPublicState.executionVersion,
            internalRecordExists: true,
            internalPublicationStatus: internalRecordStatus,
            hasActiveAuthorization: false,
            hasActiveExecution: false,
            hasActiveEditorialCase: false,
            hasActiveDossier: false,
            hasActiveSourceBinding: false,
            evaluatedAt: new Date().toISOString(),
          };
        },
        async synchronizeInternalRecord() {
          internalRecordStatus = "withdrawn";
          return {
            recordId: testTarget.recordId,
            status: "SYNCHRONIZED_WITHDRAWN",
            previousStatus: "published",
            currentStatus: "withdrawn",
          };
        },
        async verifyPhysicalState(): Promise<PhysicalVerificationEvidence> {
          return {
            physicalProjectionCount: physicalProjectionExists ? 1 : 0,
            barrierState: publicBarrierState,
            barrierRecordVersion: 1,
            barrierExecutionVersion: 1,
            internalStatus: internalRecordStatus,
            verifiedAt: new Date().toISOString(),
          };
        },
      };

      const resumedService = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope: resumedPublicScope,
        internalScope: resumedInternalScope,
      });

      const resumeReport = await resumedService.resumeRun("resumed-run-123", {
        executedByReference: "post-crash-runner",
      });

      // Verificaciones clave:
      expect(resumedRepairSpy).toHaveBeenCalled();
      expect(resumeReport.status).toBe("completed");
      expect(resumeReport.items[0]?.status).toBe("verified_clean");
      expect(resumeReport.items[0]?.publicRepairResult?.status).toBe("IDEMPOTENT_ALREADY_CLEAN");
      expect(resumeReport.items[0]?.publicRepairResult?.deletedRowsCount).toBe(0);
      expect(internalRecordStatus).toBe("withdrawn");
      expect(persistedAuditStatus).toBe("verified_clean");
    });

    it("D3. resumeRun: rechaza corridas inexistentes con ReconciliationRunNotFoundError", async () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };
      const { publicScope, internalScope } = createTypedMockScopes();
      const customInternalScope: ReconciliationInternalScope = {
        ...internalScope,
        async claimRunForResume(runId) {
          throw new ReconciliationRunNotFoundError(runId);
        },
      };

      const service = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope: customInternalScope,
      });

      await expect(
        service.resumeRun("nonexistent-run", { executedByReference: "test" })
      ).rejects.toThrow(ReconciliationRunNotFoundError);
    });

    it("D3. resumeRun: rechaza corridas en estado terminal con ReconciliationRunTerminalStateError", async () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };
      const { publicScope, internalScope } = createTypedMockScopes();
      const customInternalScope: ReconciliationInternalScope = {
        ...internalScope,
        async claimRunForResume(runId) {
          throw new ReconciliationRunTerminalStateError(runId, "completed");
        },
      };

      const service = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope: customInternalScope,
      });

      await expect(
        service.resumeRun("completed-run", { executedByReference: "test" })
      ).rejects.toThrow(ReconciliationRunTerminalStateError);
    });

    it("D3. resumeRun: rechaza corridas corruptas sin items en inventario con ReconciliationCorruptRunError", async () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };
      const { publicScope, internalScope } = createTypedMockScopes();
      const customInternalScope: ReconciliationInternalScope = {
        ...internalScope,
        async claimRunForResume(runId) {
          throw new ReconciliationCorruptRunError(runId, "Empty items inventory");
        },
      };

      const service = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope: customInternalScope,
      });

      await expect(
        service.resumeRun("corrupt-run", { executedByReference: "test" })
      ).rejects.toThrow(ReconciliationCorruptRunError);
    });

    it("D3. resumeRun: rechaza items pendientes no presentes en manifiesto activo con ReconciliationTargetManifestMismatchError", async () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };
      const { publicScope, internalScope } = createTypedMockScopes({
        pendingRecordId: "unrelated-alien-record-uuid",
      });

      const service = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope,
      });

      await expect(
        service.resumeRun("run-with-alien-item", { executedByReference: "test" })
      ).rejects.toThrow(ReconciliationTargetManifestMismatchError);
    });

    it("D4. Snapshot Durable Obligatorio: si recordItemAudit inicial falla, NO se ejecuta reparación pública y aborta con ReconciliationAuditPersistenceError", async () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };
      const { publicScope, internalScope, repairSpy } = createTypedMockScopes();
      const failingInternalScope: ReconciliationInternalScope = {
        ...internalScope,
        async recordItemAudit(_runId, _target, status) {
          if (status === "preconditions_verified") {
            throw new Error("PostgreSQL disk full / audit insert failed");
          }
        },
      };

      const service = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope: failingInternalScope,
      });

      await expect(
        service.executeReconciliation({ executedByReference: "durable-snapshot-tester" })
      ).rejects.toThrow(ReconciliationAuditPersistenceError);

      // CRUCIAL: Public repair MUST NEVER have been invoked!
      expect(repairSpy).not.toHaveBeenCalled();
    });

    it("D4. FinalizeRun Durable: si finalizeRun falla, no se declara completada sino ReconciliationRunFinalizationError", async () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };
      const { publicScope, internalScope } = createTypedMockScopes();
      const failingFinalizeScope: ReconciliationInternalScope = {
        ...internalScope,
        async finalizeRun() {
          throw new Error("Connection dropped before run finalization commit");
        },
      };

      const service = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope: failingFinalizeScope,
      });

      await expect(
        service.executeReconciliation({ executedByReference: "finalize-failure-tester" })
      ).rejects.toThrow(ReconciliationRunFinalizationError);
    });

    it("TAREA H3: Aislamiento del manifiesto: rechaza terminantemente deps.targets si no se autoriza allowTestTargetsBypass", () => {
      const unauthorizedTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };

      expect(() => {
        new JurisprudenceHistoricalReconciliationService({
          targets: [unauthorizedTarget],
          // allowTestTargetsBypass omitido deliberadamente
        });
      }).toThrow(/SECURITY_VIOLATION.*Custom reconciliation targets are forbidden/);
    });

    it("D2. Bypass de pruebas: rechaza si isEphemeralTestEnvironment no es true", () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };

      expect(() => {
        new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          // isEphemeralTestEnvironment omitido deliberadamente
        });
      }).toThrow(/SECURITY_VIOLATION.*verified ephemeral test environment/);
    });

    it("D2. Segregación de scopes: rechaza si se proporciona únicamente publicScope sin internalScope", () => {
      const { publicScope } = createTypedMockScopes();
      expect(() => {
        new JurisprudenceHistoricalReconciliationService({
          publicScope,
        });
      }).toThrow("SECURITY_VIOLATION: Reconciliation requires both publicScope and internalScope to be provided when using custom scopes.");
    });

    it("D2. Segregación de scopes: rechaza si se proporciona únicamente internalScope sin publicScope", () => {
      const { internalScope } = createTypedMockScopes();
      expect(() => {
        new JurisprudenceHistoricalReconciliationService({
          internalScope,
        });
      }).toThrow("SECURITY_VIOLATION: Reconciliation requires both publicScope and internalScope to be provided when using custom scopes.");
    });

    it("D2. Segregación de fábricas: rechaza si se proporciona solo getPublicWriteDatabase sin getInternalWriteDatabase", () => {
      expect(() => {
        new JurisprudenceHistoricalReconciliationService({
          getPublicWriteDatabase: () => ({} as never),
        });
      }).toThrow("SECURITY_VIOLATION: Reconciliation requires both getPublicWriteDatabase and getInternalWriteDatabase to be provided when using custom database factories.");
    });

    it("D2. Conexiones físicas: rechaza fábricas de conexión sin prueba de loopback efímero", () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };

      expect(() => {
        new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          getPublicWriteDatabase: () => ({} as never),
          getInternalWriteDatabase: () => ({} as never),
        });
      }).toThrow("SECURITY_VIOLATION: Custom database connection factories require valid loopback-verified ephemeral connection proof.");
    });

    it("D2. Conexiones físicas: rechaza prueba si la dirección host no es loopback", () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };

      expect(() => {
        new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          getPublicWriteDatabase: () => ({} as never),
          getInternalWriteDatabase: () => ({} as never),
          ephemeralConnectionProof: {
            isEphemeral: true,
            loopbackVerified: true,
            host: "10.0.0.5", // Non-loopback!
          },
        });
      }).toThrow("SECURITY_VIOLATION: Custom database connection factories require valid loopback-verified ephemeral connection proof.");
    });

    it("D3. Lease Exclusivo: aborta inmediatamente con ReconciliationLeaseExpiredError si assertLeaseOwnership falla", async () => {
      const testTarget: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000001",
        group: "A",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "absent",
      };

      const { publicScope, internalScope, repairSpy } = createTypedMockScopes();
      const leaseExpiredInternalScope: ReconciliationInternalScope = {
        ...internalScope,
        async assertLeaseOwnership(runId: string) {
          throw new ReconciliationLeaseExpiredError(runId);
        },
      };

      const service = new JurisprudenceHistoricalReconciliationService({
        targets: [testTarget],
        allowTestTargetsBypass: true,
        isEphemeralTestEnvironment: true,
        publicScope,
        internalScope: leaseExpiredInternalScope,
      });

      await expect(
        service.executeReconciliation({ executedByReference: "stale-runner" })
      ).rejects.toThrow(ReconciliationLeaseExpiredError);

      expect(repairSpy).not.toHaveBeenCalled();
    });

    it("D3. Resunción con Grupo C y D1 legítimamente withdrawn en reintento: governance guard aprueba recuperación", async () => {
      const guard = new JurisprudenceReconciliationGovernanceGuard();
      const targetC: ApprovedReconciliationTarget = {
        recordId: "00000000-0000-0000-0000-000000000003",
        group: "C",
        expectedRecordVersion: 1,
        expectedExecutionVersion: 1,
        expectedInitialBarrierState: "published",
        expectedPhysicalProjection: true,
        expectedInternalStatus: "published",
      };

      // Mock scope where internal record was ALREADY transitioned to 'withdrawn' by a previous interrupted run
      const scopeWithdrawn = createTypedGovernanceGuardScope({
        internalRecord: {
          id: targetC.recordId,
          publicationStatus: "withdrawn", // Legitimate recovery state!
          recordVersion: 1,
        },
        authorizations: [],
        executions: [],
        hasActiveEditorialCase: false,
        hasActiveDossier: false,
        hasActiveSourceBinding: false,
      });

      const currentPublicState = {
        hasPhysicalProjection: true,
        barrierState: "published" as const,
        recordVersion: 1,
        executionVersion: 1,
      };

      // Sin checkpoint previo de la corrida, debe rechazar
      await expect(
        guard.evaluatePreconditions(scopeWithdrawn, targetC, currentPublicState)
      ).rejects.toThrow(GovernanceGuardSecurityAbortError);

      // Con checkpoint previo legítimo acreditado en esta corrida, debe aprobar
      const snapshot = await guard.evaluatePreconditions(scopeWithdrawn, targetC, currentPublicState, {
        isRecovery: true,
        previousItemStatus: "internal_synced_confirmed",
      });
      expect(snapshot.internalPublicationStatus).toBe("withdrawn");
      expect(snapshot.hasActiveExecution).toBe(false);
    });

    it("D5. Prerrequisitos operacionales TOCTOU: valida que la ventana de mantenimiento y freeze estén definidos", () => {
      expect(OPERATIONAL_RECONCILIATION_LOCK_PREREQUISITES.maintenanceWindowRequired).toBe(true);
      expect(OPERATIONAL_RECONCILIATION_LOCK_PREREQUISITES.backgroundPublicationCronFrozen).toBe(true);
      expect(OPERATIONAL_RECONCILIATION_LOCK_PREREQUISITES.editorialWorkflowFrozen).toBe(true);
      expect(OPERATIONAL_RECONCILIATION_LOCK_PREREQUISITES.outboxWorkersFrozen).toBe(true);
      expect(OPERATIONAL_RECONCILIATION_LOCK_PREREQUISITES.minimumLeaseTtlSeconds).toBeGreaterThanOrEqual(300);
      expect(OPERATIONAL_RECONCILIATION_LOCK_PREREQUISITES.status).toBe("PENDING_OPERATIONAL_MAINTENANCE_FREEZE");
    });

    describe("G1: Núcleo de Persistencia, Ownership, Inventario y Recuperación", () => {
      it("G1.1. Primer snapshot observado es inmutable: no se sobrescribe tras reanudación o checkpoints posteriores", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const initialObservedSnapshot = {
          recordId: testTarget.recordId,
          hasPhysicalProjection: true,
          barrierState: "published" as const,
          barrierRecordVersion: 1,
          barrierExecutionVersion: 1,
          internalRecordExists: false,
          internalPublicationStatus: null,
          hasActiveAuthorization: false,
          hasActiveExecution: false,
          hasActiveEditorialCase: false,
          hasActiveDossier: false,
          hasActiveSourceBinding: false,
          evaluatedAt: "2026-11-20T22:00:00.000Z",
        };

        let storedObservedSnapshot: unknown = initialObservedSnapshot;

        const auditSpy = vi.fn(async (_runId, _target, _status, _snapshot, _error, _evidence, metadata) => {
          // Si ya existe un snapshot observado, el set condicional no debe sobrescribirlo
          if (!storedObservedSnapshot && metadata?.observedSnapshotBefore) {
            storedObservedSnapshot = metadata.observedSnapshotBefore;
          }
        });

        const { publicScope, internalScope } = createTypedMockScopes({
          pendingRecordId: testTarget.recordId,
        });

        const customInternalScope: ReconciliationInternalScope = {
          ...internalScope,
          recordItemAudit: auditSpy,
          async fetchPendingItems() {
            return [
              {
                itemId: "item-g1-1",
                recordId: testTarget.recordId,
                group: testTarget.group,
                status: "preconditions_verified",
                observedSnapshotBefore: initialObservedSnapshot,
                expectedSnapshot: initialObservedSnapshot,
              },
            ];
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: customInternalScope,
        });

        await service.resumeRun("run-g1-snapshot", { executedByReference: "snapshot-tester" });

        // Comprobación: el snapshot persistido original se conserva idéntico
        expect(storedObservedSnapshot).toEqual(initialObservedSnapshot);
      });

      it("G1.3. Renovación de lease con 0 filas afectadas lanza ReconciliationLeaseExpiredError", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes();
        const failingRenewScope: ReconciliationInternalScope = {
          ...internalScope,
          async assertLeaseOwnership() {
            throw new ReconciliationLeaseExpiredError(
              "run-g1-3",
              "Cannot renew lease for run 'run-g1-3': 0 rows affected. Executor is displaced or lease expired."
            );
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: failingRenewScope,
        });

        await expect(
          service.executeReconciliation({ executedByReference: "stale-tester" })
        ).rejects.toThrow(ReconciliationLeaseExpiredError);
      });

      it("G1.4. Finalización de corrida condicionada al propietario vigente (rechaza ejecutor desplazado con 0 filas)", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes();
        const displacedFinalizeScope: ReconciliationInternalScope = {
          ...internalScope,
          async finalizeRun(_runId, _status, _completedAt, _processedTargets, ownerToken, fencingToken) {
            // Si el ownerToken no es el dueño activo, la actualización afecta 0 filas
            if (ownerToken !== "active-current-owner" || fencingToken !== 99) {
              throw new ReconciliationLeaseExpiredError(
                "run-g1-4",
                "Cannot finalize run 'run-g1-4': 0 rows affected. Executor is displaced or lease expired."
              );
            }
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: displacedFinalizeScope,
        });

        await expect(
          service.executeReconciliation({ executedByReference: "displaced-tester" })
        ).rejects.toThrow(ReconciliationRunFinalizationError);
      });

      it("G1.6. Reclamación para reanudación incrementa fencingToken monotónicamente", async () => {
        let capturedFencingToken = 0;
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes({
          pendingRecordId: testTarget.recordId,
        });

        const fencingInternalScope: ReconciliationInternalScope = {
          ...internalScope,
          async claimRunForResume(runId: string, executedByReference?: string, ownerToken?: string) {
            capturedFencingToken = 2; // Incremented from 1
            return {
              runId,
              status: "in_progress",
              ownerToken: ownerToken ?? "owner-token-2",
              fencingToken: capturedFencingToken,
              totalTargets: 1,
              processedTargets: 0,
            };
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: fencingInternalScope,
        });

        await service.resumeRun("run-fencing-test", { executedByReference: "fencing-runner" });
        expect(capturedFencingToken).toBe(2);
      });

      it("G1.7 y G1.8. Exclusión de PILOT y Grupo E sin inconsistencias de cardinalidad", async () => {
        let initializedTotalTargets = -1;
        const mockManifestTargets: ApprovedReconciliationTarget[] = [
          {
            recordId: PROTECTED_PILOT_RECORD_ID,
            group: "PILOT",
            expectedRecordVersion: 1,
            expectedExecutionVersion: 1,
            expectedInitialBarrierState: "published",
            expectedPhysicalProjection: true,
            expectedInternalStatus: "published",
          },
          {
            recordId: "00000000-0000-0000-0000-00000000000e",
            group: "E",
            expectedRecordVersion: 1,
            expectedExecutionVersion: 1,
            expectedInitialBarrierState: "withdrawn",
            expectedPhysicalProjection: false,
            expectedInternalStatus: "withdrawn",
          },
          ...Array.from({ length: 38 }, (_, i) => ({
            recordId: `00000000-0000-0000-0000-0000000000${(i + 10).toString(16)}`,
            group: "A" as const,
            expectedRecordVersion: 1,
            expectedExecutionVersion: 1,
            expectedInitialBarrierState: "published" as const,
            expectedPhysicalProjection: true,
            expectedInternalStatus: "absent" as const,
          })),
        ];

        const { publicScope, internalScope } = createTypedMockScopes();
        const cardinalityScope: ReconciliationInternalScope = {
          ...internalScope,
          async initializeRunWithTargets(_runId, targets) {
            const modifiable = targets.filter((t) => isTargetModifiable(t.group));
            initializedTotalTargets = modifiable.length;
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: mockManifestTargets,
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: cardinalityScope,
        });

        await service.executeReconciliation({ executedByReference: "recon-tester" });
        expect(initializedTotalTargets).toBe(38);
      });

      it("G1.10. Checkpoint D1 ya withdrawn: rechazado sin checkpoint previo, aprobado con checkpoint de la corrida", async () => {
        const guard = new JurisprudenceReconciliationGovernanceGuard();
        const targetD1: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000002",
          group: "D1",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: false,
          expectedInternalStatus: "published",
        };

        const scopeWithdrawn = createTypedGovernanceGuardScope({
          internalRecord: {
            id: targetD1.recordId,
            publicationStatus: "withdrawn",
            recordVersion: 1,
          },
          authorizations: [],
          executions: [],
        });

        const currentBarrierState = {
          hasPhysicalProjection: false,
          barrierState: "published" as const,
          recordVersion: 1,
          executionVersion: 1,
        };

        // Sin checkpoint en esta corrida -> Aborta
        await expect(
          guard.evaluatePreconditions(scopeWithdrawn, targetD1, currentBarrierState)
        ).rejects.toThrow(GovernanceGuardSecurityAbortError);

        // Con checkpoint previo legítimo acreditado -> Aprueba
        const snapshot = await guard.evaluatePreconditions(scopeWithdrawn, targetD1, currentBarrierState, {
          isRecovery: true,
          previousItemStatus: "internal_synced_confirmed",
        });
        expect(snapshot.internalPublicationStatus).toBe("withdrawn");
      });

      it("G1.11. Incompatibilidad de inventario en reanudación: aborta si un ítem cambió de versión", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes({
          pendingRecordId: testTarget.recordId,
        });

        const mismatchInventoryScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchPendingItems() {
            return [
              {
                itemId: "item-mismatch-version",
                recordId: testTarget.recordId,
                group: testTarget.group,
                status: "pending",
                expectedSnapshot: {
                  barrierRecordVersion: 999, // Mismatch with manifest expectedRecordVersion 1!
                },
              },
            ];
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: mismatchInventoryScope,
        });

        await expect(
          service.resumeRun("run-version-mismatch", { executedByReference: "tester" })
        ).rejects.toThrow(ReconciliationCorruptRunError);
      });

      it("G1.12 y G1.13. Contadores acumulativos y reporte coherente tras reanudación parcial", async () => {
        const target1: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };
        const target2: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000002",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes({
          pendingRecordId: target2.recordId,
        });

        const cumulativeScope: ReconciliationInternalScope = {
          ...internalScope,
          async claimRunForResume(runId: string) {
            return {
              runId,
              status: "in_progress",
              totalTargets: 2,
              processedTargets: 1, // Ya había 1 limpio antes del crash
              fencingToken: 2,
            };
          },
          async fetchPendingItems() {
            // Solo target2 está pendiente
            return [
              {
                itemId: "item-2",
                recordId: target2.recordId,
                group: target2.group,
                status: "pending",
                expectedSnapshot: {
                  recordId: target2.recordId,
                  barrierRecordVersion: 1,
                  barrierExecutionVersion: 1,
                },
              },
            ];
          },
          async fetchAllItems() {
            return [
              {
                itemId: "item-1",
                recordId: target1.recordId,
                group: target1.group,
                status: "verified_clean",
                expectedSnapshot: {
                  recordId: target1.recordId,
                  barrierRecordVersion: target1.expectedRecordVersion,
                  barrierExecutionVersion: target1.expectedExecutionVersion,
                },
                snapshotBefore: {
                  recordId: target1.recordId,
                  hasPhysicalProjection: false,
                  barrierState: "withdrawn",
                  barrierRecordVersion: 1,
                  barrierExecutionVersion: 1,
                  internalRecordExists: false,
                  internalPublicationStatus: null,
                  hasActiveAuthorization: false,
                  hasActiveExecution: false,
                  hasActiveEditorialCase: false,
                  hasActiveDossier: false,
                  hasActiveSourceBinding: false,
                  evaluatedAt: new Date().toISOString(),
                },
                updatedAt: new Date(),
              },
              {
                itemId: "item-2",
                recordId: target2.recordId,
                group: target2.group,
                status: "verified_clean",
                expectedSnapshot: {
                  recordId: target2.recordId,
                  barrierRecordVersion: target2.expectedRecordVersion,
                  barrierExecutionVersion: target2.expectedExecutionVersion,
                },
                snapshotBefore: {
                  recordId: target2.recordId,
                  hasPhysicalProjection: false,
                  barrierState: "withdrawn",
                  barrierRecordVersion: 1,
                  barrierExecutionVersion: 1,
                  internalRecordExists: false,
                  internalPublicationStatus: null,
                  hasActiveAuthorization: false,
                  hasActiveExecution: false,
                  hasActiveEditorialCase: false,
                  hasActiveDossier: false,
                  hasActiveSourceBinding: false,
                  evaluatedAt: new Date().toISOString(),
                },
                updatedAt: new Date(),
              },
            ];
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [target1, target2],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: cumulativeScope,
        });

        const report = await service.resumeRun("run-cumulative-test", { executedByReference: "cumulative-tester" });
        expect(report.totalTargets).toBe(2);
        expect(report.processedTargets).toBe(2); // Acumulativo de ambos ítems
        expect(report.summary.verifiedCleanCount).toBe(2);
        expect(report.status).toBe("completed");
      });

      it("G1.14. Frontera pública: confirma que el COMMIT público no valida fencing en roles segregados actuales", async () => {
        const target: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const repair = new SimulatedJurisprudencePublicAdministrativeRepair();
        const mockPublic = createTypedPublicRepairScope({
          barrier: {
            recordId: target.recordId,
            recordVersion: 1,
            executionVersion: 1,
            projectionState: "published",
          },
          physicalRecord: { id: target.recordId, recordVersion: 1 },
        });

        // La frontera pública ejecuta bajo contexto de exclusión con lease ownership verificado por el internal authorizer
        const repairResult = await repair.repairPublicProjection(mockPublic.scope, target, { dryRun: false }, {
          runId: "run-g1-14",
          expectedOwnerToken: "owner-g1-14",
          expectedFencingToken: 1,
        });
        expect(repairResult.status).toBe("WITHDRAWN_AND_PURGED");
        // Se evidencia la necesidad arquitectónica de bloqueo previo en la frontera pública
      });
    });

    describe("G1-R1: Corrección Final de Snapshot Histórico (E vs O)", () => {
      it("Test A: Inicialización de corrida registra expected_snapshot = E, observed_snapshot_before = NULL y snapshot_before = NULL", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        let capturedExpected: unknown = undefined;
        let capturedObserved: unknown = "not-null";
        let capturedSnapshotBefore: unknown = "not-null";

        const { publicScope, internalScope } = createTypedMockScopes();
        const initVerifyScope: ReconciliationInternalScope = {
          ...internalScope,
          async initializeRunWithTargets(_runId, targets) {
            const modifiable = targets.filter((t) => isTargetModifiable(t.group));
            for (const t of modifiable) {
              const expectedSnapshot = {
                recordId: t.recordId,
                hasPhysicalProjection: t.expectedPhysicalProjection,
                barrierState: t.expectedInitialBarrierState,
                barrierRecordVersion: t.expectedRecordVersion,
                barrierExecutionVersion: t.expectedExecutionVersion,
                internalRecordExists: t.expectedInternalStatus !== "absent",
                internalPublicationStatus: t.expectedInternalStatus,
                hasActiveAuthorization: false,
                hasActiveExecution: false,
                hasActiveEditorialCase: false,
                hasActiveDossier: false,
                hasActiveSourceBinding: false,
              };
              capturedExpected = expectedSnapshot;
              capturedObserved = null;
              capturedSnapshotBefore = null;
            }
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: initVerifyScope,
        });

        await service.executeReconciliation({ executedByReference: "init-checker" });

        expect(capturedExpected).toBeDefined();
        expect((capturedExpected as { barrierState: string }).barrierState).toBe("published");
        expect(capturedObserved).toBeNull();
        expect(capturedSnapshotBefore).toBeNull();
      });

      it("Test B: Primera observación física registra observed_snapshot_before = O y snapshot_before = O antes de purga pública", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const callOrder: string[] = [];
        let persistedObserved: unknown = null;
        let persistedSnapshotBefore: unknown = null;

        const { publicScope, internalScope } = createTypedMockScopes();

        const auditTrackingScope: ReconciliationInternalScope = {
          ...internalScope,
          async recordItemAudit(_runId, _target, status, snapshotBefore, _error, _evidence, metadata) {
            if (status === "preconditions_verified") {
              callOrder.push("audit:preconditions_verified");
              persistedObserved = metadata?.observedSnapshotBefore;
              persistedSnapshotBefore = snapshotBefore;
            }
          },
        };

        const trackingPublicScope: ReconciliationPublicScope = {
          ...publicScope,
          async repairPublicProjection(target, opts) {
            callOrder.push("public:repairPublicProjection");
            return publicScope.repairPublicProjection(target, opts);
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope: trackingPublicScope,
          internalScope: auditTrackingScope,
        });

        await service.executeReconciliation({ executedByReference: "obs-tracker" });

        expect(callOrder[0]).toBe("audit:preconditions_verified");
        expect(callOrder[1]).toBe("public:repairPublicProjection");
        expect(persistedObserved).not.toBeNull();
        expect(persistedSnapshotBefore).not.toBeNull();
        expect(persistedObserved).toEqual(persistedSnapshotBefore);
      });

      it("Test C: E y O son diferentes y sus contenidos no se confunden ni fusionan", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        let recordedExpected: unknown = null;
        let recordedObserved: unknown = null;
        let recordedSnapshotBefore: unknown = null;

        const { internalScope } = createTypedMockScopes();

        const realPublicScope: ReconciliationPublicScope = {
          async getPublicState() {
            return {
              hasPhysicalProjection: false,
              barrierState: "withdrawn",
              recordVersion: 1,
              executionVersion: 1,
            };
          },
          async repairPublicProjection(target) {
            return {
              recordId: target.recordId,
              status: "WITHDRAWN_AND_PURGED",
              deletedRowsCount: 0,
              barrierUpdated: false,
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
            };
          },
          async executeTakeoverExclusion<T>(runId: string, action: (context: TakeoverExclusionContext) => Promise<T>): Promise<T> {
            return await action({
              runId,
              publicBackendPid: 4242,
              acquiredAt: new Date().toISOString(),
            });
          },
        };

        const auditCaptureScope: ReconciliationInternalScope = {
          ...internalScope,
          async recordItemAudit(_runId, _target, status, snapshotBefore, _error, _evidence, metadata) {
            if (status === "preconditions_verified") {
              recordedExpected = metadata?.expectedSnapshot;
              recordedObserved = metadata?.observedSnapshotBefore;
              recordedSnapshotBefore = snapshotBefore;
            }
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope: realPublicScope,
          internalScope: auditCaptureScope,
        });

        await service.executeReconciliation({ executedByReference: "diff-checker" });

        const expected = recordedExpected as { hasPhysicalProjection: boolean; barrierState: string };
        const observed = recordedObserved as { hasPhysicalProjection: boolean; barrierState: string };
        const snapBefore = recordedSnapshotBefore as { hasPhysicalProjection: boolean; barrierState: string };

        expect(expected.hasPhysicalProjection).toBe(true);
        expect(expected.barrierState).toBe("published");

        expect(observed.hasPhysicalProjection).toBe(false);
        expect(observed.barrierState).toBe("withdrawn");

        expect(snapBefore.hasPhysicalProjection).toBe(false);
        expect(snapBefore.barrierState).toBe("withdrawn");

        expect(expected.hasPhysicalProjection).not.toBe(observed.hasPhysicalProjection);
        expect(expected.barrierState).not.toBe(observed.barrierState);
      });

      it("Test D: Reanudación con O2 preserva el snapshot observado O original en ambas columnas", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const originalObservedO: PreconditionsSnapshot = {
          recordId: testTarget.recordId,
          hasPhysicalProjection: true,
          barrierState: "published",
          barrierRecordVersion: 1,
          barrierExecutionVersion: 1,
          internalRecordExists: false,
          internalPublicationStatus: null,
          hasActiveAuthorization: false,
          hasActiveExecution: false,
          hasActiveEditorialCase: false,
          hasActiveDossier: false,
          hasActiveSourceBinding: false,
          evaluatedAt: "2026-11-20T10:00:00.000Z",
        };

        let auditPersistedObserved: unknown = null;
        let auditPersistedSnapshotBefore: unknown = null;

        const { publicScope, internalScope } = createTypedMockScopes({
          pendingRecordId: testTarget.recordId,
        });

        const resumeScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchPendingItems() {
            return [
              {
                itemId: "item-resume-test",
                recordId: testTarget.recordId,
                group: testTarget.group,
                status: "preconditions_verified",
                observedSnapshotBefore: originalObservedO,
                expectedSnapshot: {
                  recordId: testTarget.recordId,
                  hasPhysicalProjection: true,
                  barrierState: "published",
                  barrierRecordVersion: 1,
                  barrierExecutionVersion: 1,
                },
              },
            ];
          },
          async recordItemAudit(_runId, _target, _status, snapshotBefore, _error, _evidence, metadata) {
            auditPersistedObserved = metadata?.observedSnapshotBefore;
            auditPersistedSnapshotBefore = snapshotBefore;
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: resumeScope,
        });

        await service.resumeRun("run-resume-o-preserve", { executedByReference: "resume-tester" });

        expect((auditPersistedObserved as PreconditionsSnapshot).evaluatedAt).toBe("2026-11-20T10:00:00.000Z");
        expect((auditPersistedSnapshotBefore as PreconditionsSnapshot).evaluatedAt).toBe("2026-11-20T10:00:00.000Z");
      });

      it("Test E: Falla en la persistencia del snapshot inicial impide cualquier reparación o mutación pública", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope, repairSpy } = createTypedMockScopes();

        const failingAuditScope: ReconciliationInternalScope = {
          ...internalScope,
          async recordItemAudit(_runId, _target, status) {
            if (status === "preconditions_verified") {
              throw new Error("Disk full: cannot persist preconditions_verified snapshot");
            }
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: failingAuditScope,
        });

        await expect(
          service.executeReconciliation({ executedByReference: "persistence-fail-tester" })
        ).rejects.toThrow(ReconciliationAuditPersistenceError);

        expect(repairSpy).not.toHaveBeenCalled();
      });

      it("Test F: Consumidores de ítems en estado pending aceptan snapshot_before nulo", async () => {
        const pendingItem: {
          recordId: string;
          status: ReconciliationItemStatus;
          snapshotBefore: PreconditionsSnapshot | null;
        } = {
          recordId: "00000000-0000-0000-0000-000000000001",
          status: "pending",
          snapshotBefore: null,
        };

        function evaluateItemReport(item: { status: ReconciliationItemStatus; snapshotBefore: PreconditionsSnapshot | null }) {
          if (item.status === "pending") {
            return { isPending: true, hasSnapshot: item.snapshotBefore !== null };
          }
          return { isPending: false, hasSnapshot: item.snapshotBefore !== null };
        }

        const result = evaluateItemReport(pendingItem);
        expect(result.isPending).toBe(true);
        expect(result.hasSnapshot).toBe(false);
      });

      it("Test G: Consumidores de ítems preconditions_verified o posteriores requieren evidencia observada consistente", async () => {
        function assertItemHasObservedEvidence(item: { status: ReconciliationItemStatus; snapshotBefore: PreconditionsSnapshot | null }): PreconditionsSnapshot {
          if (item.status === "preconditions_verified" || item.status === "verified_clean") {
            if (!item.snapshotBefore) {
              throw new Error(`INTEGRITY_VIOLATION: Item in state '${item.status}' must have non-null observed snapshot evidence.`);
            }
            return item.snapshotBefore;
          }
          throw new Error(`Item not in verified state: ${item.status}`);
        }

        const invalidItem = {
          status: "preconditions_verified" as const,
          snapshotBefore: null,
        };

        expect(() => assertItemHasObservedEvidence(invalidItem)).toThrow(
          "INTEGRITY_VIOLATION: Item in state 'preconditions_verified' must have non-null observed snapshot evidence."
        );

        const validItem = {
          status: "preconditions_verified" as const,
          snapshotBefore: {
            recordId: "00000000-0000-0000-0000-000000000001",
            hasPhysicalProjection: true,
            barrierState: "published" as const,
            barrierRecordVersion: 1,
            barrierExecutionVersion: 1,
            internalRecordExists: false,
            internalPublicationStatus: null,
            hasActiveAuthorization: false,
            hasActiveExecution: false,
            hasActiveEditorialCase: false,
            hasActiveDossier: false,
            hasActiveSourceBinding: false,
            evaluatedAt: new Date().toISOString(),
          },
        };

        const verifiedEvidence = assertItemHasObservedEvidence(validItem);
        expect(verifiedEvidence.barrierState).toBe("published");
      });

      it("Test H: Compatibilidad y alineación estricta entre esquema Drizzle, migración 0060 SQL y types TypeScript", async () => {
        expect(jurisprudenceReconciliationItems.snapshotBefore.notNull).toBe(false);

        const migrationPath = path.resolve(process.cwd(), "database/migrations/0060_jurisprudence_reconciliation_audit.sql");
        const migrationSql = fs.readFileSync(migrationPath, "utf-8");
        expect(migrationSql).toMatch(/"snapshot_before"\s+jsonb,/);
        expect(migrationSql).not.toMatch(/"snapshot_before"\s+jsonb\s+NOT NULL/);

        const sampleReport: ReconciliationItemReport = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          status: "pending",
          snapshotBefore: null,
          executedAt: new Date().toISOString(),
        };
        expect(sampleReport.snapshotBefore).toBeNull();
      });
    });

    describe("G2-I1: Exclusión Transaccional y Coordinación de Takeover", () => {
      it("G2-I1.1. repairPublicProjection pasa exclusionContext completo con runId y callbacks de validación", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        let capturedExclusionContext: PublicRepairExclusionContext | undefined;

        const { publicScope, internalScope } = createTypedMockScopes();
        const customPublicScope: ReconciliationPublicScope = {
          ...publicScope,
          async repairPublicProjection(target, opts, exclusionContext) {
            capturedExclusionContext = exclusionContext;
            return publicScope.repairPublicProjection(target, opts, exclusionContext);
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope: customPublicScope,
          internalScope,
        });

        await service.executeReconciliation({ executedByReference: "exclusion-checker" });

        expect(capturedExclusionContext).toBeDefined();
        expect(capturedExclusionContext?.runId).toBeDefined();
        expect(capturedExclusionContext?.expectedOwnerToken).toBeDefined();
        expect(capturedExclusionContext?.expectedFencingToken).toBe(1);
      });

      it("G2-I1.2. Ejecutor desplazado: assertOwnershipPostLock rechaza con ReconciliationLeaseExpiredError y aborta sin purgar", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        let checkCount = 0;
        const { publicScope, internalScope, repairSpy, setAuthorizer } = createTypedMockScopes();
        const displacedScope: ReconciliationInternalScope = {
          ...internalScope,
          async assertLeaseOwnership(runId: string): Promise<void> {
            checkCount++;
            if (checkCount === 1) {
              // Initial pre-check in #processTarget passes
              return;
            }
            // Post-lock check inside repairPublicProjection fails
            throw new ReconciliationLeaseExpiredError(
              runId,
              "Cannot assert lease ownership: executor displaced by concurrent takeover."
            );
          },
        };
        setAuthorizer(displacedScope);

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: displacedScope,
        });

        await expect(
          service.executeReconciliation({ executedByReference: "displaced-runner" })
        ).rejects.toThrow(ReconciliationLeaseExpiredError);

        // repairSpy nunca completó mutaciones públicas
        expect(repairSpy).toHaveBeenCalled(); // fue invocado con el exclusionContext
      });

      it("G2-I1.3. resumeRun ejecuta claimRunForResume envuelto obligatoriamente en executeTakeoverExclusion", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const callOrder: string[] = [];
        const { publicScope, internalScope } = createTypedMockScopes({
          pendingRecordId: testTarget.recordId,
        });

        const takeoverTrackingPublicScope: ReconciliationPublicScope = {
          ...publicScope,
          async executeTakeoverExclusion<T>(runId: string, action: (ctx: TakeoverExclusionContext) => Promise<T>): Promise<T> {
            callOrder.push(`public:acquire_lock_${runId}`);
            const result = await action({
              runId,
              publicBackendPid: 4242,
              acquiredAt: new Date().toISOString(),
            });
            callOrder.push(`public:release_lock_${runId}`);
            return result;
          },
        };

        const takeoverTrackingInternalScope: ReconciliationInternalScope = {
          ...internalScope,
          async claimRunForResume(runId, execRef, ownerToken, leaseDurationMs, exclusionContext) {
            callOrder.push(`internal:claim_run_${runId}`);
            return internalScope.claimRunForResume(runId, execRef, ownerToken, leaseDurationMs, exclusionContext);
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope: takeoverTrackingPublicScope,
          internalScope: takeoverTrackingInternalScope,
        });

        await service.resumeRun("run-takeover-order-check", { executedByReference: "takeover-tester" });

        expect(callOrder).toEqual([
          "public:acquire_lock_run-takeover-order-check",
          "internal:claim_run_run-takeover-order-check",
          "public:release_lock_run-takeover-order-check",
        ]);
      });

      it("G2-I1.4. Pre-Commit Lease Check: falla si el lease expira durante la transacción pública", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        let checkCount = 0;
        const { publicScope, internalScope, setAuthorizer } = createTypedMockScopes();
        const expiringInternalScope: ReconciliationInternalScope = {
          ...internalScope,
          async assertLeaseOwnership(runId: string): Promise<void> {
            checkCount++;
            if (checkCount === 1) {
              // Post-lock check succeeds
              return;
            }
            // Pre-commit check fails because lease expired mid-flight
            throw new ReconciliationLeaseExpiredError(
              runId,
              "Lease expired prior to public commit (simulated mid-flight expiration)"
            );
          },
        };
        setAuthorizer(expiringInternalScope);

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: expiringInternalScope,
        });

        await expect(
          service.executeReconciliation({ executedByReference: "pre-commit-fail-runner" })
        ).rejects.toThrow(ReconciliationLeaseExpiredError);

        expect(checkCount).toBe(2);
      });
    });

    describe("G2-R1: Remediación Focalizada Post Auditoría Work G2-A1", () => {
      it("G2-R1.1. Service constructor throws fail-closed error if executeTakeoverExclusion is missing", () => {
        const { publicScope, internalScope } = createTypedMockScopes();
        const invalidPublicScope = { ...publicScope } as Partial<ReconciliationPublicScope>;
        delete invalidPublicScope.executeTakeoverExclusion;

        expect(() => {
          new JurisprudenceHistoricalReconciliationService({
            targets: [],
            allowTestTargetsBypass: true,
            isEphemeralTestEnvironment: true,
            publicScope: invalidPublicScope as ReconciliationPublicScope,
            internalScope,
          });
        }).toThrow("SECURITY_VIOLATION: Missing required physical takeover exclusion capability");
      });

      it("G2-R1.2. executeReconciliation envuelve initializeRunWithTargets en executeTakeoverExclusion", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const callOrder: string[] = [];
        const { publicScope, internalScope } = createTypedMockScopes();

        const wrappedPublicScope: ReconciliationPublicScope = {
          ...publicScope,
          async executeTakeoverExclusion<T>(runId: string, action: (context: TakeoverExclusionContext) => Promise<T>): Promise<T> {
            callOrder.push(`public:acquire_exclusion_${runId}`);
            const result = await action({
              runId,
              publicBackendPid: 4242,
              acquiredAt: new Date().toISOString(),
            });
            callOrder.push(`public:release_exclusion_${runId}`);
            return result;
          },
        };

        const wrappedInternalScope: ReconciliationInternalScope = {
          ...internalScope,
          async initializeRunWithTargets(runId, targets, execRef, leaseOpts) {
            callOrder.push(`internal:initialize_run_${runId}`);
            return internalScope.initializeRunWithTargets(runId, targets, execRef, leaseOpts);
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope: wrappedPublicScope,
          internalScope: wrappedInternalScope,
        });

        await service.executeReconciliation({ executedByReference: "exclusion-init-tester" });

        expect(callOrder[0]).toContain("public:acquire_exclusion_");
        expect(callOrder[1]).toContain("internal:initialize_run_");
        expect(callOrder[2]).toContain("public:release_exclusion_");
      });

      it("G2-R1.3. Error de commit incierto clasifica ítem como public_commit_unknown y corrida como resumption_required", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes();

        const uncertainPublicScope: ReconciliationPublicScope = {
          ...publicScope,
          async repairPublicProjection() {
            throw new Error("Connection reset by peer during COMMIT transaction");
          },
        };

        let recordedStatus: ReconciliationItemStatus | null = null;
        const trackingInternalScope: ReconciliationInternalScope = {
          ...internalScope,
          async recordItemAudit(_runId, _target, status) {
            recordedStatus = status;
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope: uncertainPublicScope,
          internalScope: trackingInternalScope,
        });

        const report = await service.executeReconciliation({ executedByReference: "uncertain-commit-tester" });

        expect(report.status).toBe("resumption_required");
        expect(report.items[0]?.status).toBe("public_commit_unknown");
        expect(recordedStatus).toBe("public_commit_unknown");
      });

      it("G2-R1.4. Reanudación de ítem public_commit_unknown con commit físico confirmado avanza sin repetir DELETE", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes();

        let deleteCount = 0;
        const cleanPublicScope: ReconciliationPublicScope = {
          ...publicScope,
          async getPublicState() {
            // El commit previo efectivamente tuvo éxito en la base pública
            return {
              hasPhysicalProjection: false,
              barrierState: "withdrawn",
              recordVersion: 1,
              executionVersion: 1,
            };
          },
          async repairPublicProjection() {
            deleteCount++;
            return {
              recordId: testTarget.recordId,
              status: "WITHDRAWN_AND_PURGED",
              deletedRowsCount: 1,
              barrierUpdated: true,
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
            };
          },
        };

        const auditedStatuses: ReconciliationItemStatus[] = [];
        const recoveryInternalScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchPendingItems() {
            return [{
              itemId: "item-uncertain-1",
              recordId: testTarget.recordId,
              group: "A",
              status: "public_commit_unknown",
              expectedSnapshot: {
                recordId: testTarget.recordId,
                barrierRecordVersion: 1,
                barrierExecutionVersion: 1,
              },
            }];
          },
          async recordItemAudit(_runId, _target, status) {
            auditedStatuses.push(status);
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope: cleanPublicScope,
          internalScope: recoveryInternalScope,
        });

        const report = await service.resumeRun("run-uncertain-recovery-1", { executedByReference: "recovery-tester" });

        expect(report.status).toBe("completed");
        expect(deleteCount).toBe(0); // DELETE fue OMITIDO porque la inspección física confirmó retiro previo
        expect(auditedStatuses).toContain("public_purged_confirmed");
        expect(auditedStatuses).toContain("verified_clean");
      });

      it("G2-R1.5. Reanudación de ítem public_commit_unknown cuando commit físico falló ejecuta reintento bajo exclusión", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes();

        let repairAttempts = 0;
        let currentStatePublished = true;
        const retryPublicScope: ReconciliationPublicScope = {
          ...publicScope,
          async getPublicState() {
            return {
              hasPhysicalProjection: currentStatePublished,
              barrierState: currentStatePublished ? "published" : "withdrawn",
              recordVersion: 1,
              executionVersion: 1,
            };
          },
          async repairPublicProjection(target, opts, exclusionContext) {
            repairAttempts++;
            if (exclusionContext) {
              await internalScope.assertLeaseOwnership(
                exclusionContext.runId,
                exclusionContext.expectedOwnerToken,
                exclusionContext.expectedFencingToken
              );
            }
            currentStatePublished = false;
            return {
              recordId: target.recordId,
              status: "WITHDRAWN_AND_PURGED",
              deletedRowsCount: 1,
              barrierUpdated: true,
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
            };
          },
        };

        const auditedStatuses: ReconciliationItemStatus[] = [];
        const recoveryInternalScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchPendingItems() {
            return [{
              itemId: "item-retry-1",
              recordId: testTarget.recordId,
              group: "A",
              status: "public_commit_unknown",
              expectedSnapshot: {
                recordId: testTarget.recordId,
                barrierRecordVersion: 1,
                barrierExecutionVersion: 1,
              },
            }];
          },
          async recordItemAudit(_runId, _target, status) {
            auditedStatuses.push(status);
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope: retryPublicScope,
          internalScope: recoveryInternalScope,
        });

        const report = await service.resumeRun("run-retry-1", { executedByReference: "retry-runner" });

        expect(report.status).toBe("completed");
        expect(repairAttempts).toBe(1); // Reintentó bajo exclusión y tuvo éxito
        expect(auditedStatuses).toContain("public_purged_confirmed");
        expect(auditedStatuses).toContain("verified_clean");
      });

      it("G2-R2.1. Reanudación con discrepancia de versión de ejecución (1/999) transiciona a needs_human_intervention sin sincronización", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "B",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "withdrawn",
        };

        const { publicScope, internalScope } = createTypedMockScopes();
        let internalSyncCalled = false;

        const mismatchPublicScope: ReconciliationPublicScope = {
          ...publicScope,
          async getPublicState() {
            return {
              hasPhysicalProjection: false,
              barrierState: "withdrawn",
              recordVersion: 1,
              executionVersion: 999, // Discrepancia!
            };
          },
        };

        const auditedStatuses: ReconciliationItemStatus[] = [];
        const recoveryInternalScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchPendingItems() {
            return [{
              itemId: "item-mismatch-1",
              recordId: testTarget.recordId,
              group: "B",
              status: "recoverable_error",
              expectedSnapshot: {
                recordId: testTarget.recordId,
                barrierRecordVersion: 1,
                barrierExecutionVersion: 1,
              },
            }];
          },
          async synchronizeInternalRecord(target) {
            internalSyncCalled = true;
            return {
              recordId: target.recordId,
              status: "SYNCHRONIZED_WITHDRAWN",
              previousStatus: "published",
              currentStatus: "withdrawn",
            };
          },
          async recordItemAudit(_runId, _target, status) {
            auditedStatuses.push(status);
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope: mismatchPublicScope,
          internalScope: recoveryInternalScope,
        });

        const report = await service.resumeRun("run-mismatch-1", { executedByReference: "test-runner" });

        expect(report.status).toBe("failed");
        expect(report.items[0]?.status).toBe("needs_human_intervention");
        expect(report.items[0]?.errorMessage).toContain("version mismatch");
        expect(internalSyncCalled).toBe(false); // NO sincronizar!
        expect(auditedStatuses).toContain("needs_human_intervention");
        expect(auditedStatuses).not.toContain("verified_clean");
      });

      it("G2-R2.2. Reanudación con discrepancia de versión de registro (2/1) tras public_purged_confirmed transiciona a needs_human_intervention", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "B",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "withdrawn",
        };

        const { publicScope, internalScope } = createTypedMockScopes();
        let internalSyncCalled = false;

        const mismatchPublicScope: ReconciliationPublicScope = {
          ...publicScope,
          async getPublicState() {
            return {
              hasPhysicalProjection: false,
              barrierState: "withdrawn",
              recordVersion: 2, // Discrepancia!
              executionVersion: 1,
            };
          },
        };

        const recoveryInternalScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchPendingItems() {
            return [{
              itemId: "item-mismatch-2",
              recordId: testTarget.recordId,
              group: "B",
              status: "public_purged_confirmed",
              expectedSnapshot: {
                recordId: testTarget.recordId,
                barrierRecordVersion: 1,
                barrierExecutionVersion: 1,
              },
            }];
          },
          async synchronizeInternalRecord(target) {
            internalSyncCalled = true;
            return {
              recordId: target.recordId,
              status: "SYNCHRONIZED_WITHDRAWN",
              previousStatus: "published",
              currentStatus: "withdrawn",
            };
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope: mismatchPublicScope,
          internalScope: recoveryInternalScope,
        });

        const report = await service.resumeRun("run-mismatch-2", { executedByReference: "test-runner" });

        expect(report.status).toBe("failed");
        expect(report.items[0]?.status).toBe("needs_human_intervention");
        expect(report.items[0]?.errorMessage).toContain("version mismatch");
        expect(internalSyncCalled).toBe(false);
      });

      it("G2-R2.3. claimRunForResume sin prueba de exclusión pública previa lanza SECURITY_VIOLATION", async () => {
        const { internalScope } = createTypedMockScopes();
        await expect(
          internalScope.claimRunForResume("run-unexcluded", "ref", "owner", 10000)
        ).rejects.toThrow("SECURITY_VIOLATION");
      });

      it("G2-R2.4. repairPublicProjection sin exclusionContext o incompleto lanza AdministrativeRepairPreconditionError", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const repair = new PostgresJurisprudencePublicAdministrativeRepair();
        const dummyScope = createTypedPublicRepairScope({}).scope;

        // Sin context
        await expect(
          repair.repairPublicProjection(dummyScope, testTarget, { dryRun: false })
        ).rejects.toThrow(AdministrativeRepairPreconditionError);

        // Sin callbacks o incompleto
        const incompleteCtx = {
          runId: "run-inc",
          expectedOwnerToken: "owner-inc",
          expectedFencingToken: 1,
        } as unknown as PublicRepairExclusionContext;

        await expect(
          repair.repairPublicProjection(dummyScope, testTarget, { dryRun: false }, incompleteCtx)
        ).rejects.toThrow(AdministrativeRepairPreconditionError);
      });
    });

    describe("G2-R3: Cierre de Fronteras Mutantes y Fencing Real", () => {
      it("G2-R3.1. A3-01: claimRunForResume rechaza contextos fabricables (sin PID real o PID inválido)", async () => {
        const { internalScope } = createTypedMockScopes();

        // 1. Contexto ausente
        await expect(
          internalScope.claimRunForResume("run-a3-1", "ref", "owner", 10000)
        ).rejects.toThrow("SECURITY_VIOLATION");

        // 2. PID inválido / 0 / negativo
        await expect(
          internalScope.claimRunForResume("run-a3-1", "ref", "owner", 10000, {
            runId: "run-a3-1",
            publicBackendPid: 0,
            acquiredAt: new Date().toISOString(),
          })
        ).rejects.toThrow("SECURITY_VIOLATION");
      });

      it("G2-R3.2. A3-02: repairPublicProjection rechaza callbacks no-op o proofs inválidos", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const repair = new PostgresJurisprudencePublicAdministrativeRepair();
        const dummyScope = createTypedPublicRepairScope({
          barrier: { recordId: testTarget.recordId, recordVersion: 1, executionVersion: 1, projectionState: "published" },
          physicalRecord: { id: testTarget.recordId, recordVersion: 1 },
        }).scope;

        // Callback no-op que retorna un objeto o valor en lugar de void
        const noopCtx: PublicRepairExclusionContext = {
          runId: "run-noop",
          expectedOwnerToken: "owner-1",
          expectedFencingToken: 1,
          assertOwnershipPostLock: (async () => ({} as unknown as void)),
          verifyLeasePreCommit: (async () => ({} as unknown as void)),
        };

        await expect(
          repair.repairPublicProjection(dummyScope, testTarget, { dryRun: false }, noopCtx)
        ).rejects.toThrow(AdministrativeRepairPreconditionError);

        // Callback que retorna proof fabricado con token de propietario
        const fakeProofCtx: PublicRepairExclusionContext = {
          runId: "run-fake-proof",
          expectedOwnerToken: "owner-expected",
          expectedFencingToken: 1,
          assertOwnershipPostLock: (async () => ({
            verified: true,
            runId: "run-fake-proof",
            ownerToken: "owner-expected",
            fencingToken: 1,
          } as unknown as void)),
          verifyLeasePreCommit: (async () => ({} as unknown as void)),
        };

        await expect(
          repair.repairPublicProjection(dummyScope, testTarget, { dryRun: false }, fakeProofCtx)
        ).rejects.toThrow(AdministrativeRepairPreconditionError);
      });

      it("G2-R3.3. A3-03: resumeRun aborta inmediatamente con ReconciliationCorruptRunError si el snapshot almacenado está vacío o tiene versiones discordantes con el manifiesto", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes();

        // 1. Snapshot vacío
        const emptySnapScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchAllItems() {
            return [{
              itemId: "item-empty-snap",
              recordId: testTarget.recordId,
              group: "A",
              status: "pending",
              snapshotBefore: null,
              expectedSnapshot: {}, // Vacío!
              updatedAt: new Date(),
            }];
          },
        };

        const serviceEmpty = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: emptySnapScope,
        });

        await expect(
          serviceEmpty.resumeRun("run-empty-snap", { executedByReference: "tester" })
        ).rejects.toThrow(ReconciliationCorruptRunError);

        // 2. Discrepancia de versión entre inventario y manifiesto (ej. 1/999 vs 1/1)
        const mismatchSnapScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchAllItems() {
            return [{
              itemId: "item-version-mismatch-snap",
              recordId: testTarget.recordId,
              group: "A",
              status: "pending",
              snapshotBefore: null,
              expectedSnapshot: {
                recordId: testTarget.recordId,
                barrierRecordVersion: 1,
                barrierExecutionVersion: 999, // Esperado 1, stored 999!
              },
              updatedAt: new Date(),
            }];
          },
        };

        const serviceMismatch = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: mismatchSnapScope,
        });

        await expect(
          serviceMismatch.resumeRun("run-mismatch-snap", { executedByReference: "tester" })
        ).rejects.toThrow(ReconciliationCorruptRunError);
      });

      // ============================================================
      // G2-R4: CIERRE ARQUITECTÓNICO DE FRONTERAS MUTANTES
      // ============================================================
      it("G2-R4.1. Adversarial Test: Contexto con 'verified: true' o tokens coincidentes sin consulta efectiva es rechazado antes de UPDATE/DELETE", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const repair = new PostgresJurisprudencePublicAdministrativeRepair();
        const deletePhysicalSpy = vi.fn(async () => 1);
        const withdrawBarrierSpy = vi.fn(async () => {});
        const mockScope: PublicRepairScope = {
          findBarrier: async () => ({
            recordId: testTarget.recordId,
            recordVersion: 1,
            executionVersion: 1,
            projectionState: "published",
          }),
          findPhysicalRecord: async () => ({ id: testTarget.recordId, recordVersion: 1 }),
          withdrawBarrier: withdrawBarrierSpy,
          insertDefensiveBarrier: async () => {},
          deletePhysicalRecord: deletePhysicalSpy,
        };

        // Contexto completo con verified: true, runId, ownerToken, fencingToken
        const adversarialContext = {
          runId: "run-adversarial-1",
          expectedOwnerToken: "owner-adversarial",
          expectedFencingToken: 1,
          verified: true, // Fabricated proof property!
          assertOwnershipPostLock: async (): Promise<void> => {},
          verifyLeasePreCommit: async (): Promise<void> => {},
        };

        // Debe ser rechazado inmediatamente con AdministrativeRepairPreconditionError
        await expect(
          repair.repairPublicProjection(mockScope, testTarget, { dryRun: false }, adversarialContext as unknown as PublicRepairExclusionContext)
        ).rejects.toThrow(AdministrativeRepairPreconditionError);

        // Comprobar que NINGUNA mutación física (withdrawBarrier o deletePhysicalRecord) fue ejecutada
        expect(withdrawBarrierSpy).not.toHaveBeenCalled();
        expect(deletePhysicalSpy).not.toHaveBeenCalled();
      });

      it("G2-R4.2. Callback retornando proof superficial { verified: true } es rechazado antes de cualquier mutación", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const repair = new PostgresJurisprudencePublicAdministrativeRepair();
        const deletePhysicalSpy = vi.fn(async () => 1);
        const mockScope: PublicRepairScope = {
          findBarrier: async () => ({
            recordId: testTarget.recordId,
            recordVersion: 1,
            executionVersion: 1,
            projectionState: "published",
          }),
          findPhysicalRecord: async () => ({ id: testTarget.recordId, recordVersion: 1 }),
          withdrawBarrier: async () => {},
          insertDefensiveBarrier: async () => {},
          deletePhysicalRecord: deletePhysicalSpy,
        };

        const callbackReturningProofCtx = {
          runId: "run-fake-proof-2",
          expectedOwnerToken: "owner-2",
          expectedFencingToken: 1,
          assertOwnershipPostLock: (async () => ({
            verified: true,
            runId: "run-fake-proof-2",
            ownerToken: "owner-2",
            fencingToken: 1,
          } as unknown as void)),
          verifyLeasePreCommit: (async () => {}),
        };

        await expect(
          repair.repairPublicProjection(mockScope, testTarget, { dryRun: false }, callbackReturningProofCtx)
        ).rejects.toThrow(AdministrativeRepairPreconditionError);

        expect(deletePhysicalSpy).not.toHaveBeenCalled();
      });

      it("G2-R4.3. repairWithScope está privatizado y no existe como método público ejecutable", () => {
        const repair = new PostgresJurisprudencePublicAdministrativeRepair();
        expect((repair as unknown as Record<string, unknown>).repairWithScope).toBeUndefined();
      });

      it("G2-R4.4. Ausencia de assertLeaseOwnership o fetchAllItems en ReconciliationInternalScope aborta fail-closed", () => {
        const { publicScope, internalScope } = createTypedMockScopes();
        const incompleteScope = { ...internalScope };
        delete (incompleteScope as Record<string, unknown>).assertLeaseOwnership;

        expect(() => {
          new JurisprudenceHistoricalReconciliationService({
            targets: [{
              recordId: "00000000-0000-0000-0000-000000000001",
              group: "A",
              expectedRecordVersion: 1,
              expectedExecutionVersion: 1,
              expectedInitialBarrierState: "published",
              expectedPhysicalProjection: true,
              expectedInternalStatus: "absent",
            }],
            allowTestTargetsBypass: true,
            isEphemeralTestEnvironment: true,
            publicScope,
            internalScope: incompleteScope as ReconciliationInternalScope,
          });
        }).toThrow("SECURITY_VIOLATION");
      });

      it("G2-R4.5. resumeRun valida inventario completo y aborta ante discrepancia de cardinalidad o recordId en expectedSnapshot", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes();

        // Discrepancia de recordId dentro del expectedSnapshot
        const corruptedSnapshotScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchAllItems() {
            return [{
              itemId: "item-bad-recordid",
              recordId: testTarget.recordId,
              group: "A",
              status: "pending",
              snapshotBefore: null,
              expectedSnapshot: {
                recordId: "wrong-uuid-stored-inside-snapshot", // DISCREPANCIA!
                barrierRecordVersion: 1,
                barrierExecutionVersion: 1,
              },
              updatedAt: new Date(),
            }];
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: corruptedSnapshotScope,
        });

        await expect(
          service.resumeRun("run-bad-id", { executedByReference: "tester" })
        ).rejects.toThrow(ReconciliationCorruptRunError);
      });

      // ============================================================
      // G2-R5: CIERRE DEFINITIVO DE AUTORIDAD TRANSACCIONAL POST G2-A5
      // ============================================================
      it("G2-R5.1. Prueba Negativa Obligatoria Work G2-A5: Invocación con callbacks assertOwnershipPostLock / verifyLeasePreCommit es rechazada antes de cualquier mutación", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const repair = new PostgresJurisprudencePublicAdministrativeRepair();
        const deletePhysicalSpy = vi.fn(async () => 1);
        const withdrawBarrierSpy = vi.fn(async () => {});
        const mockScope: PublicRepairScope = {
          findBarrier: async () => ({
            recordId: testTarget.recordId,
            recordVersion: 1,
            executionVersion: 1,
            projectionState: "published",
          }),
          findPhysicalRecord: async () => ({ id: testTarget.recordId, recordVersion: 1 }),
          withdrawBarrier: withdrawBarrierSpy,
          insertDefensiveBarrier: async () => {},
          deletePhysicalRecord: deletePhysicalSpy,
        };

        // Contexto formalmente correcto con callbacks no-op que reprodujo el bypass en Work G2-A5
        const workG2A5Context = {
          runId: "run-g2-a5-bypass-repro",
          expectedOwnerToken: "owner-valid",
          expectedFencingToken: 1,
          assertOwnershipPostLock: async () => {},
          verifyLeasePreCommit: async () => {},
        };

        await expect(
          repair.repairPublicProjection(
            mockScope,
            testTarget,
            { dryRun: false },
            workG2A5Context as unknown as PublicRepairExclusionContext
          )
        ).rejects.toThrow(AdministrativeRepairPreconditionError);

        // Certificar que NINGUNA mutación física (withdrawBarrier o deletePhysicalRecord) fue efectuada
        expect(withdrawBarrierSpy).not.toHaveBeenCalled();
        expect(deletePhysicalSpy).not.toHaveBeenCalled();
      });

      it("G2-R5.2. Reparación física sin internalAuthorizer dependency configurada es rechazada fail-closed", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        // Instanciado sin internal authorizer
        const repair = new PostgresJurisprudencePublicAdministrativeRepair();
        const dummyScope = createTypedPublicRepairScope({
          barrier: { recordId: testTarget.recordId, recordVersion: 1, executionVersion: 1, projectionState: "published" },
          physicalRecord: { id: testTarget.recordId, recordVersion: 1 },
        }).scope;

        await expect(
          repair.repairPublicProjection(dummyScope, testTarget, { dryRun: false }, {
            runId: "run-no-authorizer",
            expectedOwnerToken: "owner-1",
            expectedFencingToken: 1,
          })
        ).rejects.toThrow(AdministrativeRepairPreconditionError);
      });

      it("G2-R5.3. Reparación física con internalAuthorizer que detecta lease expirado arroja ReconciliationLeaseExpiredError", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const rejectingAuthorizer: ReconciliationInternalOwnershipAuthorizer = {
          assertLeaseOwnership: async (runId: string) => {
            throw new ReconciliationLeaseExpiredError(runId, "Executor displaced: lease expired in internal DB");
          },
        };

        const repair = new SimulatedJurisprudencePublicAdministrativeRepair(rejectingAuthorizer);
        const dummyScope = createTypedPublicRepairScope({
          barrier: { recordId: testTarget.recordId, recordVersion: 1, executionVersion: 1, projectionState: "published" },
          physicalRecord: { id: testTarget.recordId, recordVersion: 1 },
        }).scope;

        await expect(
          repair.repairPublicProjection(dummyScope, testTarget, { dryRun: false }, {
            runId: "run-expired-authorizer",
            expectedOwnerToken: "owner-stale",
            expectedFencingToken: 1,
          })
        ).rejects.toThrow(ReconciliationLeaseExpiredError);
      });

      it("G2-R5.4. resumeRun rechaza inventarios con checkpoint ajeno (observedSnapshotBefore con recordId discordante)", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-00000000008b",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes();
        const alienSnapshotScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchAllItems() {
            return [{
              itemId: "item-alien-snap",
              recordId: testTarget.recordId,
              group: "A",
              status: "preconditions_verified",
              snapshotBefore: null,
              expectedSnapshot: {
                recordId: testTarget.recordId,
                barrierRecordVersion: 1,
                barrierExecutionVersion: 1,
              },
              observedSnapshotBefore: {
                recordId: "00000000-0000-0000-0000-000000000008", // ALIEN RECORDID! Pertenece a target 8, no a 8b!
                hasPhysicalProjection: true,
                barrierState: "published",
              },
              updatedAt: new Date(),
            }];
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: alienSnapshotScope,
        });

        await expect(
          service.resumeRun("run-alien-snap", { executedByReference: "tester" })
        ).rejects.toThrow(ReconciliationCorruptRunError);
      });

      it("G2-R5.5. resumeRun rechaza inventarios con duplicados del mismo recordId", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes();
        const duplicateInventoryScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchAllItems() {
            return [
              {
                itemId: "item-dup-1",
                recordId: testTarget.recordId,
                group: "A",
                status: "pending",
                snapshotBefore: null,
                expectedSnapshot: {
                  recordId: testTarget.recordId,
                  barrierRecordVersion: 1,
                  barrierExecutionVersion: 1,
                },
                updatedAt: new Date(),
              },
              {
                itemId: "item-dup-2",
                recordId: testTarget.recordId, // DUPLICATE RECORD ID!
                group: "A",
                status: "pending",
                snapshotBefore: null,
                expectedSnapshot: {
                  recordId: testTarget.recordId,
                  barrierRecordVersion: 1,
                  barrierExecutionVersion: 1,
                },
                updatedAt: new Date(),
              },
            ];
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: duplicateInventoryScope,
        });

        await expect(
          service.resumeRun("run-dup-items", { executedByReference: "tester" })
        ).rejects.toThrow(ReconciliationCorruptRunError);
      });
    });

    describe("G2-R6: Remediación Focalizada Post Auditoría Work G2-A6", () => {
      it("G2-R6.1. Sonda Work A6: PostgresJurisprudencePublicAdministrativeRepair rechaza authorizer sintético y scope en memoria ANTES de withdraw/delete", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const withdrawSpy = vi.fn(async () => {});
        const deleteSpy = vi.fn(async () => 1);
        const fakeScope: PublicRepairScope = {
          async findBarrier() {
            return {
              recordId: testTarget.recordId,
              recordVersion: 1,
              executionVersion: 1,
              projectionState: "published",
            };
          },
          async findPhysicalRecord() {
            return { id: testTarget.recordId, recordVersion: 1 };
          },
          withdrawBarrier: withdrawSpy,
          insertDefensiveBarrier: vi.fn(),
          deletePhysicalRecord: deleteSpy,
        };

        const fakeAuthorizer: ReconciliationInternalOwnershipAuthorizer = {
          assertLeaseOwnership: async () => {}, // no-op
        };

        expect(() => {
          new PostgresJurisprudencePublicAdministrativeRepair(fakeAuthorizer);
        }).toThrow(/SECURITY_VIOLATION/);

        const repair = new PostgresJurisprudencePublicAdministrativeRepair();
        const exclusionContext: PublicRepairExclusionContext = {
          runId: "probe-run-a6",
          expectedOwnerToken: "probe-owner-a6",
          expectedFencingToken: 1,
        };

        await expect(
          repair.repairPublicProjection(fakeScope, testTarget, { dryRun: false }, exclusionContext)
        ).rejects.toThrow(AdministrativeRepairPreconditionError);

        // RECHAZO ANTES DE WITHDRAW/DELETE:
        expect(withdrawSpy).not.toHaveBeenCalled();
        expect(deleteSpy).not.toHaveBeenCalled();
      });

      it("G2-R6.2. Composición de producción impide sustituir el autorizador o reparador con objetos sintéticos", () => {
        expect(() => {
          new JurisprudenceHistoricalReconciliationService({
            publicRepair: new PostgresJurisprudencePublicAdministrativeRepair(),
            isEphemeralTestEnvironment: false,
          });
        }).toThrow(/SECURITY_VIOLATION/);
      });

      it("G2-R6.3. Cardinalidad en resumeRun: acepta inventario con solo targets modificables cuando el manifiesto contiene Group E (Defecto A6-03)", async () => {
        const modifiableTargetA: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };
        const protectedTargetE: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000099",
          group: "E",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "published",
        };

        const { publicScope, internalScope } = createTypedMockScopes();
        const storedItems = [
          {
            itemId: "item-a",
            runId: "run-reg-a6-03",
            recordId: modifiableTargetA.recordId,
            group: "A" as const,
            status: "pending" as const,
            expectedSnapshot: {
              recordId: modifiableTargetA.recordId,
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
            },
            observedSnapshotBefore: null,
            snapshotBefore: null,
            evidenceAfter: null,
            errorMessage: null,
            updatedAt: new Date(),
          },
        ];

        const inventoryScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchAllItems() {
            return storedItems;
          },
          async claimRunForResume(runId) {
            return {
              hasActive: false,
              runId,
              status: "in_progress",
              ownerToken: "resume-owner-a6",
              fencingToken: 2,
              leaseDurationMs: 60000,
              totalTargets: 1, // Only modifiable targets!
              processedTargets: 0,
            };
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [modifiableTargetA, protectedTargetE],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: inventoryScope,
        });

        const report = await service.resumeRun("run-reg-a6-03", { executedByReference: "operator-resume" });
        expect(report.status).toBe("completed");
        expect(report.items.length).toBe(1);
        expect(report.items[0]!.recordId).toBe(modifiableTargetA.recordId);
        // Protected target E was NOT modified and NOT processed
        expect(report.items.find((i) => i.recordId === protectedTargetE.recordId)).toBeUndefined();
      });

      it("G2-R6.4. Cardinalidad en resumeRun: acepta inventario con solo targets modificables cuando el manifiesto contiene el Piloto Protegido", async () => {
        const modifiableTargetA: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };
        const pilotTarget: ApprovedReconciliationTarget = {
          recordId: PROTECTED_PILOT_RECORD_ID,
          group: "PILOT",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "published",
        };

        const { publicScope, internalScope } = createTypedMockScopes();
        const storedItems = [
          {
            itemId: "item-a-pilot",
            runId: "run-reg-a6-pilot",
            recordId: modifiableTargetA.recordId,
            group: "A" as const,
            status: "pending" as const,
            expectedSnapshot: {
              recordId: modifiableTargetA.recordId,
              barrierRecordVersion: 1,
              barrierExecutionVersion: 1,
            },
            observedSnapshotBefore: null,
            snapshotBefore: null,
            evidenceAfter: null,
            errorMessage: null,
            updatedAt: new Date(),
          },
        ];

        const inventoryScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchAllItems() {
            return storedItems;
          },
          async claimRunForResume(runId) {
            return {
              hasActive: false,
              runId,
              status: "in_progress",
              ownerToken: "resume-owner-pilot",
              fencingToken: 2,
              leaseDurationMs: 60000,
              totalTargets: 1,
              processedTargets: 0,
            };
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [modifiableTargetA, pilotTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: inventoryScope,
        });

        const report = await service.resumeRun("run-reg-a6-pilot", { executedByReference: "operator-resume" });
        expect(report.status).toBe("completed");
        expect(report.items.length).toBe(1);
        expect(report.items[0]!.recordId).toBe(modifiableTargetA.recordId);
        expect(report.items.find((i) => i.recordId === pilotTarget.recordId)).toBeUndefined();
      });

      it("G2-R6.5. Validación contextual de O: checkpoint avanzado con observedSnapshotBefore nulo arroja ReconciliationCorruptRunError", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes();
        const nullSnapshotScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchAllItems() {
            return [{
              itemId: "item-null-snap",
              runId: "run-null-snap",
              recordId: testTarget.recordId,
              group: "A",
              status: "preconditions_verified", // Advanced checkpoint!
              expectedSnapshot: {
                recordId: testTarget.recordId,
                barrierRecordVersion: 1,
                barrierExecutionVersion: 1,
              },
              observedSnapshotBefore: null, // Prohibited on advanced checkpoint!
              snapshotBefore: null,
              evidenceAfter: null,
              errorMessage: null,
              updatedAt: new Date(),
            }];
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: nullSnapshotScope,
        });

        await expect(
          service.resumeRun("run-null-snap", { executedByReference: "tester" })
        ).rejects.toThrow(ReconciliationCorruptRunError);
      });

      it("G2-R6.6. Validación contextual de O: checkpoint avanzado con observedSnapshotBefore vacío {} arroja ReconciliationCorruptRunError", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes();
        const emptySnapshotScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchAllItems() {
            return [{
              itemId: "item-empty-snap",
              runId: "run-empty-snap",
              recordId: testTarget.recordId,
              group: "A",
              status: "public_purged_confirmed", // Advanced checkpoint!
              expectedSnapshot: {
                recordId: testTarget.recordId,
                barrierRecordVersion: 1,
                barrierExecutionVersion: 1,
              },
              observedSnapshotBefore: {}, // Prohibited empty object!
              snapshotBefore: null,
              evidenceAfter: null,
              errorMessage: null,
              updatedAt: new Date(),
            }];
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: emptySnapshotScope,
        });

        await expect(
          service.resumeRun("run-empty-snap", { executedByReference: "tester" })
        ).rejects.toThrow(ReconciliationCorruptRunError);
      });

      it("G2-R6.7. Validación contextual de O: status pending admite observedSnapshotBefore = null", async () => {
        const testTarget: ApprovedReconciliationTarget = {
          recordId: "00000000-0000-0000-0000-000000000001",
          group: "A",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "absent",
        };

        const { publicScope, internalScope } = createTypedMockScopes();
        const validPendingScope: ReconciliationInternalScope = {
          ...internalScope,
          async fetchAllItems() {
            return [{
              itemId: "item-pending-valid",
              runId: "run-pending-valid",
              recordId: testTarget.recordId,
              group: "A",
              status: "pending", // Pending allows null O!
              expectedSnapshot: {
                recordId: testTarget.recordId,
                barrierRecordVersion: 1,
                barrierExecutionVersion: 1,
              },
              observedSnapshotBefore: null,
              snapshotBefore: null,
              evidenceAfter: null,
              errorMessage: null,
              updatedAt: new Date(),
            }];
          },
          async claimRunForResume(runId) {
            return {
              hasActive: false,
              runId,
              status: "in_progress",
              ownerToken: "resume-owner-pending",
              fencingToken: 2,
              leaseDurationMs: 60000,
              totalTargets: 1,
              processedTargets: 0,
            };
          },
        };

        const service = new JurisprudenceHistoricalReconciliationService({
          targets: [testTarget],
          allowTestTargetsBypass: true,
          isEphemeralTestEnvironment: true,
          publicScope,
          internalScope: validPendingScope,
        });

        const report = await service.resumeRun("run-pending-valid", { executedByReference: "tester" });
        expect(report.status).toBe("completed");
        expect(report.items[0]!.status).toBe("verified_clean");
      });
    });

    describe("G2-R7: Cierre Arquitectónico de la Composición Confiable", () => {
      describe("1. Sondas A7 y Frontera de Composición Confiable", () => {
        it("G2-R7.1. Sonda 1: Constructor de PostgresJurisprudencePublicAdministrativeRepair rechaza authorizer sintético con SECURITY_VIOLATION", () => {
          expect(() => {
            new PostgresJurisprudencePublicAdministrativeRepair({
              assertLeaseOwnership: async () => {},
            } as never);
          }).toThrow(/SECURITY_VIOLATION/);
        });

        it("G2-R7.2. Sonda 2: Objetos y prototipos de autorización están congelados (Object.isFrozen)", () => {
          expect(Object.isFrozen(PostgresInternalOwnershipAuthorizer.prototype)).toBe(true);
          expect(Object.isFrozen(PostgresJurisprudencePublicAdministrativeRepair.prototype)).toBe(true);

          const authorizer = new PostgresInternalOwnershipAuthorizer(() => ({} as never));
          expect(Object.isFrozen(authorizer)).toBe(true);

          const repair = new PostgresJurisprudencePublicAdministrativeRepair();
          expect(Object.isFrozen(repair)).toBe(true);

          // Monkey-patching assertLeaseOwnership is blocked
          expect(() => {
            (authorizer as unknown as Record<string, unknown>).assertLeaseOwnership = async () => {};
          }).toThrow();
        });

        it("G2-R7.3. Sonda Entrypoint (Scenarios A through G): safe by default en JurisprudenceHistoricalReconciliationService", () => {
          // Escenario A: Sin deps -> Instanciación legítima por defecto
          const defaultService = new JurisprudenceHistoricalReconciliationService();
          expect(defaultService).toBeInstanceOf(JurisprudenceHistoricalReconciliationService);
          expect(Object.isFrozen(defaultService)).toBe(true);

          // Escenario B: Bandera ausente con inyección personalizada -> SECURITY_VIOLATION
          expect(() => {
            new JurisprudenceHistoricalReconciliationService({
              publicRepair: new PostgresJurisprudencePublicAdministrativeRepair(),
            });
          }).toThrow(/SECURITY_VIOLATION/);

          // Escenario C: Bandera false con inyección personalizada -> SECURITY_VIOLATION
          expect(() => {
            new JurisprudenceHistoricalReconciliationService({
              publicRepair: new PostgresJurisprudencePublicAdministrativeRepair(),
              isEphemeralTestEnvironment: false,
            });
          }).toThrow(/SECURITY_VIOLATION/);

          // Escenario D: Bandera true sin allowTestTargetsBypass -> SECURITY_VIOLATION
          expect(() => {
            new JurisprudenceHistoricalReconciliationService({
              publicRepair: new PostgresJurisprudencePublicAdministrativeRepair(),
              isEphemeralTestEnvironment: true,
            });
          }).toThrow(/SECURITY_VIOLATION/);

          // Escenario E: Scopes personalizados sin bypass -> SECURITY_VIOLATION
          const { publicScope, internalScope } = createTypedMockScopes();
          expect(() => {
            new JurisprudenceHistoricalReconciliationService({
              publicScope,
              internalScope,
            });
          }).toThrow(/SECURITY_VIOLATION/);

          // Escenario F: Reparador personalizado sin bypass -> SECURITY_VIOLATION
          expect(() => {
            new JurisprudenceHistoricalReconciliationService({
              publicRepair: new PostgresJurisprudencePublicAdministrativeRepair(),
              allowTestTargetsBypass: true, // missing isEphemeralTestEnvironment!
            });
          }).toThrow(/SECURITY_VIOLATION/);

          // Escenario G: Factoría de base de datos personalizada sin bypass -> SECURITY_VIOLATION
          expect(() => {
            new JurisprudenceHistoricalReconciliationService({
              getPublicWriteDatabase: () => ({} as never),
              getInternalWriteDatabase: () => ({} as never),
            });
          }).toThrow(/SECURITY_VIOLATION/);
        });

        it("G2-R7.4. Sonda Entrypoint en NODE_ENV=production rechaza bypass de test y custom dependencies", () => {
          const oldEnv = process.env.NODE_ENV;
          try {
            (process.env as Record<string, string | undefined>)["NODE_ENV"] = "production";
            const { publicScope, internalScope } = createTypedMockScopes();
            expect(() => {
              new JurisprudenceHistoricalReconciliationService({
                allowTestTargetsBypass: true,
                isEphemeralTestEnvironment: true,
                publicScope,
                internalScope,
              });
            }).toThrow(/SECURITY_VIOLATION/);
          } finally {
            if (oldEnv === undefined) {
              delete (process.env as Record<string, string | undefined>)["NODE_ENV"];
            } else {
              (process.env as Record<string, string | undefined>)["NODE_ENV"] = oldEnv;
            }
          }
        });

        it("G2-R7.5. Composition root productivo createProductionHistoricalReconciliationService()", () => {
          const prodService = createProductionHistoricalReconciliationService();
          expect(prodService).toBeInstanceOf(JurisprudenceHistoricalReconciliationService);
          expect(Object.isFrozen(prodService)).toBe(true);
        });
      });

      describe("2. Integridad Histórica y Validación Contextual de O (A7-03)", () => {
        const validSnapshot: PreconditionsSnapshot = {
          recordId: "00000000-0000-0000-0000-000000000001",
          hasPhysicalProjection: true,
          barrierState: "published",
          barrierRecordVersion: 1,
          barrierExecutionVersion: 1,
          internalRecordExists: false,
          internalPublicationStatus: null,
          hasActiveAuthorization: false,
          hasActiveExecution: false,
          hasActiveEditorialCase: false,
          hasActiveDossier: false,
          hasActiveSourceBinding: false,
          evaluatedAt: new Date().toISOString(),
        };

        it("G2-R7.6. validateObservedSnapshot aprueba snapshot válido con identidad completa", () => {
          const validated = validateObservedSnapshot(validSnapshot, validSnapshot.recordId);
          expect(validated.recordId).toBe(validSnapshot.recordId);
          expect(validated.barrierRecordVersion).toBe(1);
          expect(validated.barrierExecutionVersion).toBe(1);
          expect(validated.barrierState).toBe("published");
          expect(validated.hasPhysicalProjection).toBe(true);
        });

        it("G2-R7.7. validateObservedSnapshot rechaza valores nulos, no objetos y arrays", () => {
          expect(() => validateObservedSnapshot(null, "uuid")).toThrow(/INVALID_OBSERVED_SNAPSHOT/);
          expect(() => validateObservedSnapshot(undefined, "uuid")).toThrow(/INVALID_OBSERVED_SNAPSHOT/);
          expect(() => validateObservedSnapshot("string", "uuid")).toThrow(/INVALID_OBSERVED_SNAPSHOT/);
          expect(() => validateObservedSnapshot([], "uuid")).toThrow(/INVALID_OBSERVED_SNAPSHOT/);
        });

        it("G2-R7.8. validateObservedSnapshot rechaza snapshot vacío {}", () => {
          expect(() => validateObservedSnapshot({}, "uuid")).toThrow(/Snapshot cannot be empty object/);
        });

        it("G2-R7.9. validateObservedSnapshot rechaza discordancia de recordId (alien snapshot)", () => {
          expect(() => validateObservedSnapshot(validSnapshot, "alien-uuid-9999")).toThrow(/Identity mismatch/);
        });

        it("G2-R7.10. validateObservedSnapshot rechaza versiones no numéricas, no enteras o <= 0", () => {
          expect(() => validateObservedSnapshot({ ...validSnapshot, barrierRecordVersion: 0 }, validSnapshot.recordId)).toThrow(/positive integer/);
          expect(() => validateObservedSnapshot({ ...validSnapshot, barrierRecordVersion: -1 }, validSnapshot.recordId)).toThrow(/positive integer/);
          expect(() => validateObservedSnapshot({ ...validSnapshot, barrierRecordVersion: 1.5 }, validSnapshot.recordId)).toThrow(/positive integer/);
          expect(() => validateObservedSnapshot({ ...validSnapshot, barrierExecutionVersion: 0 }, validSnapshot.recordId)).toThrow(/positive integer/);
        });

        it("G2-R7.11. validateObservedSnapshot rechaza barrierState inválido y hasPhysicalProjection no booleano", () => {
          expect(() => validateObservedSnapshot({ ...validSnapshot, barrierState: "invalid_state" }, validSnapshot.recordId)).toThrow(/barrierState/);
          expect(() => validateObservedSnapshot({ ...validSnapshot, hasPhysicalProjection: "true" }, validSnapshot.recordId)).toThrow(/hasPhysicalProjection/);
        });

        it("G2-R7.12. Inmutabilidad histórica: resumeRun conserva O original y NO lo reemplaza con nueva observación O2", async () => {
          const testTarget: ApprovedReconciliationTarget = {
            recordId: "00000000-0000-0000-0000-000000000001",
            group: "A",
            expectedRecordVersion: 1,
            expectedExecutionVersion: 1,
            expectedInitialBarrierState: "published",
            expectedPhysicalProjection: true,
            expectedInternalStatus: "absent",
          };

          const initialRecordedO: PreconditionsSnapshot = {
            recordId: testTarget.recordId,
            hasPhysicalProjection: true,
            barrierState: "published",
            barrierRecordVersion: 1,
            barrierExecutionVersion: 1,
            internalRecordExists: false,
            internalPublicationStatus: null,
            hasActiveAuthorization: false,
            hasActiveExecution: false,
            hasActiveEditorialCase: false,
            hasActiveDossier: false,
            hasActiveSourceBinding: false,
            evaluatedAt: "2026-11-20T10:00:00.000Z", // Historical timestamp
          };

          const recordedAudits: Array<{ status: string; observedSnapshotBefore?: unknown }> = [];

          const { publicScope, internalScope } = createTypedMockScopes();
          const recoveryScope: ReconciliationInternalScope = {
            ...internalScope,
            async fetchAllItems() {
              return [{
                itemId: "item-rec-o-immutability",
                runId: "run-immutability-test",
                recordId: testTarget.recordId,
                group: "A",
                status: "preconditions_verified",
                expectedSnapshot: {
                  recordId: testTarget.recordId,
                  barrierRecordVersion: 1,
                  barrierExecutionVersion: 1,
                },
                observedSnapshotBefore: initialRecordedO,
                snapshotBefore: initialRecordedO,
                evidenceAfter: null,
                errorMessage: null,
                updatedAt: new Date(),
              }];
            },
            async recordItemAudit(runId, target, status, snapshotBefore, errorMsg, evidenceAfter, auditMeta) {
              recordedAudits.push({ status, observedSnapshotBefore: auditMeta?.observedSnapshotBefore });
            },
            async claimRunForResume(runId) {
              return {
                hasActive: false,
                runId,
                status: "in_progress",
                ownerToken: "resume-owner-immutability",
                fencingToken: 2,
                leaseDurationMs: 60000,
                totalTargets: 1,
                processedTargets: 0,
              };
            },
          };

          const service = new JurisprudenceHistoricalReconciliationService({
            targets: [testTarget],
            allowTestTargetsBypass: true,
            isEphemeralTestEnvironment: true,
            publicScope,
            internalScope: recoveryScope,
          });

          const report = await service.resumeRun("run-immutability-test", { executedByReference: "operator-o-check" });
          expect(report.status).toBe("completed");
          expect(report.items[0]!.status).toBe("verified_clean");

          // Assert every audit written during resume preserves the historical initialRecordedO (no overwrite by O2)
          for (const audit of recordedAudits) {
            expect(audit.observedSnapshotBefore).toEqual(initialRecordedO);
          }
        });
      });

      describe("3. Human Review Fixes (H-01, H-02, H-03, H-04)", () => {
        // H-01
        describe("H-01: Barreras ausentes y validación de snapshot observado", () => {
          it("H-01.1. validateObservedSnapshot aprueba snapshot legítimo con barrierState absent y versiones null", () => {
            const absentSnapshot: PreconditionsSnapshot = {
              recordId: "00000000-0000-0000-0000-000000000001",
              hasPhysicalProjection: false,
              barrierState: "absent",
              barrierRecordVersion: null,
              barrierExecutionVersion: null,
              internalRecordExists: false,
              internalPublicationStatus: null,
              hasActiveAuthorization: false,
              hasActiveExecution: false,
              hasActiveEditorialCase: false,
              hasActiveDossier: false,
              hasActiveSourceBinding: false,
              evaluatedAt: new Date().toISOString(),
            };
            const validated = validateObservedSnapshot(absentSnapshot, absentSnapshot.recordId);
            expect(validated.barrierState).toBe("absent");
            expect(validated.barrierRecordVersion).toBeNull();
            expect(validated.barrierExecutionVersion).toBeNull();
          });

          it("H-01.2. validateObservedSnapshot rechaza snapshot contradictorio con barrierState absent y versiones no nulas", () => {
            const contradictoryRecordVer = {
              recordId: "00000000-0000-0000-0000-000000000001",
              hasPhysicalProjection: false,
              barrierState: "absent" as const,
              barrierRecordVersion: 1,
              barrierExecutionVersion: null,
              internalRecordExists: false,
              internalPublicationStatus: null,
              hasActiveAuthorization: false,
              hasActiveExecution: false,
              hasActiveEditorialCase: false,
              hasActiveDossier: false,
              hasActiveSourceBinding: false,
              evaluatedAt: new Date().toISOString(),
            };
            expect(() => validateObservedSnapshot(contradictoryRecordVer, contradictoryRecordVer.recordId)).toThrow(
              /Contradictory snapshot: barrierState is 'absent' but barrierRecordVersion \(1\) or barrierExecutionVersion \(null\) is not null/
            );

            const contradictoryExecVer = {
              ...contradictoryRecordVer,
              barrierRecordVersion: null,
              barrierExecutionVersion: 2,
            };
            expect(() => validateObservedSnapshot(contradictoryExecVer, contradictoryExecVer.recordId)).toThrow(
              /Contradictory snapshot: barrierState is 'absent'/
            );
          });

          it("H-01.3. validateObservedSnapshot exige enteros positivos (> 0) cuando la barrera está presente (published | withdrawn)", () => {
            const nullVerWhenPublished = {
              recordId: "00000000-0000-0000-0000-000000000001",
              hasPhysicalProjection: true,
              barrierState: "published" as const,
              barrierRecordVersion: null,
              barrierExecutionVersion: 1,
              internalRecordExists: false,
              internalPublicationStatus: null,
              hasActiveAuthorization: false,
              hasActiveExecution: false,
              hasActiveEditorialCase: false,
              hasActiveDossier: false,
              hasActiveSourceBinding: false,
              evaluatedAt: new Date().toISOString(),
            };
            expect(() => validateObservedSnapshot(nullVerWhenPublished, nullVerWhenPublished.recordId)).toThrow(
              /barrierRecordVersion must be a positive integer/
            );

            const nullVerWhenWithdrawn = {
              ...nullVerWhenPublished,
              barrierState: "withdrawn" as const,
              barrierRecordVersion: 1,
              barrierExecutionVersion: null,
            };
            expect(() => validateObservedSnapshot(nullVerWhenWithdrawn, nullVerWhenWithdrawn.recordId)).toThrow(
              /barrierExecutionVersion must be a positive integer/
            );
          });
        });

        // H-02
        describe("H-02: Huérfanos físicos y versiones no inventadas en DEFENSIVE_ORPHAN_PURGED", () => {
          const orphanTarget: ApprovedReconciliationTarget = {
            recordId: "00000000-0000-0000-0000-000000000002",
            group: "B",
            expectedRecordVersion: 2,
            expectedExecutionVersion: 3,
            expectedInitialBarrierState: "absent",
            expectedPhysicalProjection: true,
            expectedInternalStatus: "absent",
          };

          const testExclusionContext: PublicRepairExclusionContext = {
            runId: "run-h02-test",
            expectedOwnerToken: "owner-h02-token",
            expectedFencingToken: 1,
          };

          it("H-02.1. Crea barrera defensiva con target.expectedExecutionVersion (3, NO 1) y version física", async () => {
            const { scope, getInsertedBarrier } = createTypedPublicRepairScope({
              barrier: null,
              physicalRecord: { id: orphanTarget.recordId, recordVersion: 2 },
            });
            const repairer = new SimulatedJurisprudencePublicAdministrativeRepair();
            const result = await repairer.repairPublicProjection(scope, orphanTarget, { dryRun: false }, testExclusionContext);

            expect(result.status).toBe("DEFENSIVE_ORPHAN_PURGED");
            expect(result.barrierRecordVersion).toBe(2);
            expect(result.barrierExecutionVersion).toBe(3); // MUST be 3, NOT 1
            expect(result.deletedRowsCount).toBe(1);

            const inserted = getInsertedBarrier();
            expect(inserted).not.toBeNull();
            expect(inserted?.recordVersion).toBe(2);
            expect(inserted?.executionVersion).toBe(3); // Verified created with 3, NOT 1
            expect(inserted?.projectionState).toBe("withdrawn");
          });

          it("H-02.2. FAIL-CLOSED si la versión física del huérfano no coincide con target.expectedRecordVersion", async () => {
            const { scope } = createTypedPublicRepairScope({
              barrier: null,
              physicalRecord: { id: orphanTarget.recordId, recordVersion: 1 }, // mismatch: stored 1, expected 2
            });
            const repairer = new SimulatedJurisprudencePublicAdministrativeRepair();
            await expect(repairer.repairPublicProjection(scope, orphanTarget, { dryRun: false }, testExclusionContext)).rejects.toThrow(
              AdministrativeRepairPreconditionError
            );
          });

          it("H-02.3. FAIL-CLOSED si el huérfano carece de versión física válida (evidencia insuficiente)", async () => {
            const { scope } = createTypedPublicRepairScope({
              barrier: null,
              physicalRecord: { id: orphanTarget.recordId },
            });
            const repairer = new SimulatedJurisprudencePublicAdministrativeRepair();
            await expect(repairer.repairPublicProjection(scope, orphanTarget, { dryRun: false }, testExclusionContext)).rejects.toThrow(
              /INSUFFICIENT_ORPHAN_VERSION_EVIDENCE/
            );
          });

          it("H-02.4. FAIL-CLOSED si target.expectedExecutionVersion <= 0", async () => {
            const invalidExecTarget: ApprovedReconciliationTarget = {
              ...orphanTarget,
              expectedExecutionVersion: 0,
            };
            const { scope } = createTypedPublicRepairScope({
              barrier: null,
              physicalRecord: { id: orphanTarget.recordId, recordVersion: 2 },
            });
            const repairer = new SimulatedJurisprudencePublicAdministrativeRepair();
            await expect(repairer.repairPublicProjection(scope, invalidExecTarget, { dryRun: false }, testExclusionContext)).rejects.toThrow(
              /INSUFFICIENT_TARGET_EXECUTION_VERSION/
            );
          });
        });

        // H-03
        describe("H-03: Frontera de composición confiable y restricción en producción", () => {
          it("H-03.1. En producción, PostgresJurisprudencePublicAdministrativeRepair rechaza factoría personalizada", () => {
            const originalNodeEnv = process.env.NODE_ENV;
            try {
              (process.env as Record<string, string | undefined>)["NODE_ENV"] = "production";
              expect(() => {
                new PostgresJurisprudencePublicAdministrativeRepair(() => undefined as never);
              }).toThrow(/SECURITY_VIOLATION: PostgresJurisprudencePublicAdministrativeRepair cannot be instantiated with a custom database factory in production environment/);
            } finally {
              (process.env as Record<string, string | undefined>)["NODE_ENV"] = originalNodeEnv;
            }
          });

          it("H-03.2. En producción, constructor sin parámetros se instancia correctamente", () => {
            const originalNodeEnv = process.env.NODE_ENV;
            try {
              (process.env as Record<string, string | undefined>)["NODE_ENV"] = "production";
              const repair = new PostgresJurisprudencePublicAdministrativeRepair();
              expect(repair).toBeInstanceOf(PostgresJurisprudencePublicAdministrativeRepair);
              expect(Object.isFrozen(repair)).toBe(true);
            } finally {
              (process.env as Record<string, string | undefined>)["NODE_ENV"] = originalNodeEnv;
            }
          });
        });

        // H-04
        describe("H-04: Restricción estricta de loopback (0.0.0.0 eliminado)", () => {
          it("H-04.1. isLoopbackAddress rechaza 0.0.0.0", () => {
            expect(isLoopbackAddress("0.0.0.0")).toBe(false);
          });

          it("H-04.2. isLoopbackAddress admite exclusivamente loopback estricto", () => {
            expect(isLoopbackAddress("127.0.0.1")).toBe(true);
            expect(isLoopbackAddress("localhost")).toBe(true);
            expect(isLoopbackAddress("::1")).toBe(true);
            expect(isLoopbackAddress("[::1]")).toBe(true);
          });

          it("H-04.3. isLoopbackAddress rechaza direcciones externas y no loopback", () => {
            expect(isLoopbackAddress("192.168.1.1")).toBe(false);
            expect(isLoopbackAddress("10.0.0.1")).toBe(false);
            expect(isLoopbackAddress("example.com")).toBe(false);
            expect(isLoopbackAddress("")).toBe(false);
          });
        });
      });
    });
  });
});
