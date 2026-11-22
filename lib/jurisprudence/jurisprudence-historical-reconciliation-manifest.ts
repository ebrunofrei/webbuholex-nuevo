import type {
  ApprovedReconciliationTarget,
  ReconciliationGroupType,
} from "@/types/jurisprudence-historical-reconciliation";

export const PROTECTED_PILOT_RECORD_ID = "576ca7af-f671-4b47-8727-fd790e1ee454" as const;
export const PROTECTED_PILOT_EXECUTION_ID = "677d6eb1-19dd-4b9c-a795-96296fde1de3" as const;

export const MANIFEST_STATUS = "BLOCKED_MANIFEST_EVIDENCE_MISSING" as const;
export const HISTORICAL_RECONCILIATION_MANIFEST_STATUS = MANIFEST_STATUS;

export function findApprovedTarget(
  recordId: string,
  targets: readonly ApprovedReconciliationTarget[] = APPROVED_HISTORICAL_TARGETS
): ApprovedReconciliationTarget | null {
  return targets.find((t) => t.recordId === recordId) ?? null;
}

export class ProtectedPilotSecurityViolationError extends Error {
  readonly recordId: string;
  constructor(recordId: string) {
    super(
      `CRITICAL SECURITY INVARIANT VIOLATION: Target record '${recordId}' matches the protected constitutional pilot (00005-2010-PI/TC). Mutation, withdrawal, or simulated destruction is strictly prohibited.`
    );
    this.name = "ProtectedPilotSecurityViolationError";
    this.recordId = recordId;
  }
}

export class UnapprovedTargetSecurityViolationError extends Error {
  readonly recordId: string;
  constructor(recordId: string) {
    super(
      `SECURITY INVARIANT VIOLATION: Target record '${recordId}' is not an explicitly approved reconciliation target in the immutable manifest. Prefix matching or bulk unapproved operations are prohibited.`
    );
    this.name = "UnapprovedTargetSecurityViolationError";
    this.recordId = recordId;
  }
}

export class ImmutableGroupModificationError extends Error {
  readonly group: ReconciliationGroupType;
  readonly recordId: string;
  constructor(group: ReconciliationGroupType, recordId: string) {
    super(
      `SECURITY INVARIANT VIOLATION: Target '${recordId}' belongs to group '${group}', which is strictly immutable and forbidden from any mutation or cleanup.`
    );
    this.name = "ImmutableGroupModificationError";
    this.group = group;
    this.recordId = recordId;
  }
}

export class ManifestEvidenceMissingError extends Error {
  constructor() {
    super(
      "BLOCKED_MANIFEST_EVIDENCE_MISSING: Physical audit matrix of 38 record IDs is missing from the repository. Dummy placeholders (e.g. 'stg-synth-*') have been removed and physical execution cannot proceed without the real audit dump."
    );
    this.name = "ManifestEvidenceMissingError";
  }
}

export function assertNotProtectedPilot(recordId: string): void {
  if (recordId === PROTECTED_PILOT_RECORD_ID || recordId === PROTECTED_PILOT_EXECUTION_ID) {
    throw new ProtectedPilotSecurityViolationError(recordId);
  }
}

export function isTargetModifiable(group: ReconciliationGroupType): boolean {
  return group !== "E" && group !== "PILOT";
}

export function getModifiableTargets(targets: readonly ApprovedReconciliationTarget[]): ApprovedReconciliationTarget[] {
  return targets.filter(
    (t) => isTargetModifiable(t.group) && t.recordId !== PROTECTED_PILOT_RECORD_ID
  );
}

/**
 * Manifest of approved historical targets.
 * Placeholders have been purged. Because the 38 physical record_id values
 * (format: canonical-test-record-1-<UUID>) reside in the STAGING database
 * and must be provided via an authenticated audit dump before physical execution,
 * the active targets array is kept empty in BLOCKED_MANIFEST_EVIDENCE_MISSING state.
 */
export const APPROVED_HISTORICAL_TARGETS: readonly ApprovedReconciliationTarget[] = Object.freeze([
  // PILOT: 1 protected constitutional pilot (STRICTLY IMMUTABLE)
  {
    recordId: PROTECTED_PILOT_RECORD_ID,
    group: "PILOT",
    expectedRecordVersion: 1,
    expectedExecutionVersion: 1,
    expectedInitialBarrierState: "published",
    expectedPhysicalProjection: true,
    expectedInternalStatus: "published",
  },
]);

export function validateApprovedTargetManifest(
  targets: readonly ApprovedReconciliationTarget[]
): {
  readonly valid: boolean;
  readonly actionableCount: number;
  readonly countsByGroup: Record<ReconciliationGroupType, number>;
  readonly errors: readonly string[];
} {
  const errors: string[] = [];
  const countsByGroup: Record<ReconciliationGroupType, number> = {
    A: 0,
    B: 0,
    C: 0,
    D1: 0,
    D2: 0,
    E: 0,
    PILOT: 0,
  };

  const seenIds = new Set<string>();

  for (const t of targets) {
    if (seenIds.has(t.recordId)) {
      errors.push(`Duplicate recordId '${t.recordId}' in candidate manifest.`);
    }
    seenIds.add(t.recordId);

    if (t.recordId === PROTECTED_PILOT_RECORD_ID || t.recordId === PROTECTED_PILOT_EXECUTION_ID) {
      if (t.group !== "PILOT") {
        errors.push(`Protected pilot ID '${t.recordId}' included under actionable group '${t.group}'.`);
      }
    }

    countsByGroup[t.group] = (countsByGroup[t.group] ?? 0) + 1;
  }

  const actionableCount = countsByGroup.A + countsByGroup.B + countsByGroup.C + countsByGroup.D1 + countsByGroup.D2;

  if (actionableCount !== 38 && actionableCount > 0) {
    errors.push(`Actionable target count mismatch: expected exactly 38, found ${actionableCount}.`);
  }
  if (countsByGroup.A !== 4 && countsByGroup.A > 0) errors.push(`Group A count mismatch: expected 4, found ${countsByGroup.A}.`);
  if (countsByGroup.B !== 5 && countsByGroup.B > 0) errors.push(`Group B count mismatch: expected 5, found ${countsByGroup.B}.`);
  if (countsByGroup.C !== 12 && countsByGroup.C > 0) errors.push(`Group C count mismatch: expected 12, found ${countsByGroup.C}.`);
  if (countsByGroup.D1 !== 16 && countsByGroup.D1 > 0) errors.push(`Group D1 count mismatch: expected 16, found ${countsByGroup.D1}.`);
  if (countsByGroup.D2 !== 1 && countsByGroup.D2 > 0) errors.push(`Group D2 count mismatch: expected 1, found ${countsByGroup.D2}.`);

  return {
    valid: errors.length === 0,
    actionableCount,
    countsByGroup,
    errors,
  };
}

export function assertTargetApproved(
  target: ApprovedReconciliationTarget,
  activeTargets: readonly ApprovedReconciliationTarget[] = APPROVED_HISTORICAL_TARGETS
): void {
  assertNotProtectedPilot(target.recordId);
  if (!isTargetModifiable(target.group)) {
    throw new ImmutableGroupModificationError(target.group, target.recordId);
  }

  const found = activeTargets.find((t) => t.recordId === target.recordId);
  if (!found || found.group !== target.group) {
    throw new UnapprovedTargetSecurityViolationError(target.recordId);
  }
}
