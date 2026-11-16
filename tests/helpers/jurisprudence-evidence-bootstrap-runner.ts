/**
 * JURISPRUDENCE EVIDENCE BOOTSTRAP RUNNER & ORPHAN RESOURCE AUDITOR
 *
 * TASK: EVII-04-COGNITIVE-02-C3-C1
 *
 * Provides typed, offline, non-executable abstractions for:
 * 1. Discrete bootstrap statement execution and simulation-scoped progression.
 * 2. Fail-closed bootstrap error reporting and state-machine transitions.
 * 3. Orphan Docker container and volume inspection and safe teardown planning.
 * 4. Protection against foreign resource manipulation.
 *
 * ZERO UNSAFE TYPE CASTS. ZERO ESLINT SUPPRESSIONS.
 */

import {
  validateEvidenceTestDatabaseDestination,
  EVIDENCE_TEST_ADMIN_USER,
  EVIDENCE_TEST_ALLOWED_DATABASE,
  EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX,
  EVIDENCE_TEST_DOCKER_VOLUME_PREFIX,
  EVIDENCE_TEST_DOCKER_LABEL_RUN_ID,
  EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB,
  type DockerContainerInspection,
} from "./jurisprudence-evidence-test-harness";
import {
  DisposableDockerController,
  DisposableDockerControllerError,
  type DockerVolumeInspection,
} from "./jurisprudence-evidence-docker-controller";

export type BootstrapStatementGroup =
  | "create_schemas"
  | "create_tables"
  | "create_indexes"
  | "boundary_schemas"
  | "create_roles"
  | "grant_privileges"
  | "seed_fixtures";

export interface BootstrapExecutionStep {
  readonly group: BootstrapStatementGroup;
  readonly sql: string;
  readonly description: string;
}

export interface SimulatedBootstrapExecutor {
  execute(statement: string, step: BootstrapExecutionStep): Promise<{ ok: boolean; error?: string }>;
}

export interface BootstrapExecutionSuccessReceipt {
  readonly success: true;
  readonly adminUrlRedacted: string;
  readonly statementsExecuted: number;
  readonly completedGroups: readonly BootstrapStatementGroup[];
  readonly executedAt: string;
}

export interface BootstrapExecutionFailureReceipt {
  readonly success: false;
  readonly adminUrlRedacted: string;
  readonly statementsExecuted: number;
  readonly failedAtGroup: BootstrapStatementGroup;
  readonly error: string;
  readonly diagnosticCode: string;
  readonly executedAt: string;
}

export type BootstrapExecutionReceipt =
  | BootstrapExecutionSuccessReceipt
  | BootstrapExecutionFailureReceipt;

/**
 * Classifies raw SQL statement lines into semantic bootstrap execution groups.
 */
export function classifyBootstrapStatement(statement: string): BootstrapExecutionStep {
  const trimmed = statement.trim();
  const lower = trimmed.toLowerCase();

  let group: BootstrapStatementGroup = "create_tables";
  let description = "Database DDL Statement";

  if (lower.startsWith("create schema") || lower.includes("create schema if not exists")) {
    if (lower.includes("workspace_private") || lower.includes("hermes_control")) {
      group = "boundary_schemas";
      description = "Create Boundary Placeholder Schema";
    } else {
      group = "create_schemas";
      description = "Create Public Schema";
    }
  } else if (lower.startsWith("create table")) {
    if (lower.includes("workspace_private") || lower.includes("hermes_control")) {
      group = "boundary_schemas";
      description = "Create Boundary Placeholder Table";
    } else {
      group = "create_tables";
      description = "Create Published Records Table";
    }
  } else if (lower.startsWith("create index") || lower.startsWith("create unique index")) {
    group = "create_indexes";
    description = "Create Published Records Index";
  } else if (lower.startsWith("do $$") || lower.includes("create role")) {
    group = "create_roles";
    description = "Create Runtime and Login Roles";
  } else if (lower.startsWith("grant") || lower.startsWith("revoke")) {
    group = "grant_privileges";
    description = "Configure Least-Privilege Role Permissions";
  } else if (lower.startsWith("insert into")) {
    group = "seed_fixtures";
    description = "Insert Synthetic Test Record";
  }

  return {
    group,
    sql: trimmed,
    description,
  };
}

/**
 * Splits raw bootstrap SQL into discrete executable statements, supporting:
 * 1. Multiple statements per line.
 * 2. Single quotes with escaped quotes ('').
 * 3. Dollar-quoted blocks ($$ and tagged $tag$).
 * 4. Single-line (--) and multi-line (/* * /) comments.
 * 5. Fail-closed detection of unclosed quotes or blocks.
 */
export function splitBootstrapSqlStatements(bootstrapSql: string): readonly BootstrapExecutionStep[] {
  if (!bootstrapSql || typeof bootstrapSql !== "string" || bootstrapSql.trim().length === 0) {
    return [];
  }

  const steps: BootstrapExecutionStep[] = [];
  let current = "";
  let i = 0;
  const n = bootstrapSql.length;

  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inDollarQuote = false;
  let dollarTag = "";
  let inSingleLineComment = false;
  let inMultiLineComment = false;

  while (i < n) {
    const char = bootstrapSql[i]!;
    const nextChar = i + 1 < n ? bootstrapSql[i + 1]! : "";

    // 1. Inside single-line comment: lasts until newline (preserve newline token separator)
    if (inSingleLineComment) {
      if (char === "\n") {
        inSingleLineComment = false;
        current += "\n";
      }
      i++;
      continue;
    }

    // 2. Inside multi-line comment: lasts until */ (preserve space token separator)
    if (inMultiLineComment) {
      if (char === "*" && nextChar === "/") {
        inMultiLineComment = false;
        current += " ";
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    // 3. Inside single-quoted string literal: lasts until ' (handling '')
    if (inSingleQuote) {
      current += char;
      if (char === "'") {
        if (nextChar === "'") {
          // Escaped quote ''
          current += nextChar;
          i += 2;
          continue;
        } else {
          inSingleQuote = false;
        }
      }
      i++;
      continue;
    }

    // 4. Inside double-quoted identifier: lasts until " (handling "")
    if (inDoubleQuote) {
      current += char;
      if (char === '"') {
        if (nextChar === '"') {
          // Escaped double-quote ""
          current += nextChar;
          i += 2;
          continue;
        } else {
          inDoubleQuote = false;
        }
      }
      i++;
      continue;
    }

    // 5. Inside dollar-quoted block: lasts until matching dollar tag
    if (inDollarQuote) {
      current += char;
      if (char === "$" && bootstrapSql.startsWith(dollarTag, i)) {
        // Append remainder of the tag
        current += bootstrapSql.slice(i + 1, i + dollarTag.length);
        i += dollarTag.length;
        inDollarQuote = false;
        dollarTag = "";
        continue;
      }
      i++;
      continue;
    }

    // 6. Outside any quote or comment: check for delimiters and transitions
    if (char === "-" && nextChar === "-") {
      inSingleLineComment = true;
      i += 2;
      continue;
    }

    if (char === "/" && nextChar === "*") {
      inMultiLineComment = true;
      i += 2;
      continue;
    }

    if (char === "'") {
      inSingleQuote = true;
      current += char;
      i++;
      continue;
    }

    if (char === '"') {
      inDoubleQuote = true;
      current += char;
      i++;
      continue;
    }

    if (char === "$") {
      // Check for dollar-quoted delimiter: $[a-zA-Z0-9_]*\$
      const remainder = bootstrapSql.slice(i);
      const dollarMatch = remainder.match(/^\$[a-zA-Z0-9_]*\$/);
      if (dollarMatch) {
        dollarTag = dollarMatch[0]!;
        inDollarQuote = true;
        current += dollarTag;
        i += dollarTag.length;
        continue;
      }
    }

    if (char === ";") {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        steps.push(classifyBootstrapStatement(trimmed));
      }
      current = "";
      i++;
      continue;
    }

    current += char;
    i++;
  }

  // Fail-closed verification: no unclosed quotes or comments
  if (inSingleQuote || inDoubleQuote || inDollarQuote || inMultiLineComment) {
    throw new DisposableDockerControllerError(
      "Unclosed quote, double quote, dollar-quoted block, or comment detected in bootstrap SQL",
      "BOOTSTRAP_SQL_PARSING_FAILED"
    );
  }

  const finalTrimmed = current.trim();
  if (finalTrimmed.length > 0) {
    steps.push(classifyBootstrapStatement(finalTrimmed));
  }

  return steps;
}

export interface RunSimulatedBootstrapOptions {
  readonly controller: DisposableDockerController;
  readonly adminUrl: string;
  readonly bootstrapSql: string;
  readonly executor: SimulatedBootstrapExecutor;
}

/**
 * Executes a simulated bootstrap against a disposable cluster controller.
 * Fails closed on any step failure and transitions controller to startup_failed.
 */
export async function executeSimulatedBootstrap(
  options: RunSimulatedBootstrapOptions
): Promise<BootstrapExecutionReceipt> {
  const { controller, adminUrl, bootstrapSql, executor } = options;

  const parsed = validateEvidenceTestDatabaseDestination(adminUrl, EVIDENCE_TEST_ADMIN_USER);
  const redactedAdminUrl = `${parsed.protocol}//${EVIDENCE_TEST_ADMIN_USER}:***@${parsed.hostname}:${parsed.port}${parsed.pathname}`;

  if (!bootstrapSql || bootstrapSql.trim().length === 0) {
    const err = new DisposableDockerControllerError("Bootstrap SQL must be non-empty", "BOOTSTRAP_SQL_EMPTY");
    controller.recordBootstrapFailure(err, "bootstrap_validation");
    return {
      success: false,
      adminUrlRedacted: redactedAdminUrl,
      statementsExecuted: 0,
      failedAtGroup: "create_schemas",
      error: err.message,
      diagnosticCode: err.diagnosticCode,
      executedAt: new Date().toISOString(),
    };
  }

  let steps: readonly BootstrapExecutionStep[];
  try {
    steps = splitBootstrapSqlStatements(bootstrapSql);
  } catch (caught) {
    const err = caught instanceof DisposableDockerControllerError
      ? caught
      : new DisposableDockerControllerError(
          caught instanceof Error ? caught.message : String(caught),
          "BOOTSTRAP_SQL_PARSING_FAILED"
        );
    controller.recordBootstrapFailure(err, "bootstrap_parsing");
    return {
      success: false,
      adminUrlRedacted: redactedAdminUrl,
      statementsExecuted: 0,
      failedAtGroup: "create_schemas",
      error: err.message,
      diagnosticCode: err.diagnosticCode,
      executedAt: new Date().toISOString(),
    };
  }

  if (steps.length === 0) {
    const err = new DisposableDockerControllerError("No executable DDL statements found in bootstrap SQL", "NO_STATEMENTS");
    controller.recordBootstrapFailure(err, "bootstrap_parsing");
    return {
      success: false,
      adminUrlRedacted: redactedAdminUrl,
      statementsExecuted: 0,
      failedAtGroup: "create_schemas",
      error: err.message,
      diagnosticCode: err.diagnosticCode,
      executedAt: new Date().toISOString(),
    };
  }

  // Pre-condition: Controller must be in inspection_validated state
  if (controller.state !== "inspection_validated") {
    const err = new DisposableDockerControllerError(
      `Bootstrap cannot execute in controller state '${controller.state}' (required: 'inspection_validated')`,
      "ILLEGAL_LIFECYCLE_TRANSITION"
    );
    controller.recordBootstrapFailure(err, "lifecycle_precondition");
    return {
      success: false,
      adminUrlRedacted: redactedAdminUrl,
      statementsExecuted: 0,
      failedAtGroup: "create_schemas",
      error: err.message,
      diagnosticCode: err.diagnosticCode,
      executedAt: new Date().toISOString(),
    };
  }

  controller.markDatabaseReady();

  const completedGroups = new Set<BootstrapStatementGroup>();
  let executedCount = 0;

  for (const step of steps) {
    try {
      const result = await executor.execute(step.sql, step);
      if (!result.ok) {
        const failureMessage = result.error ?? `Execution failed at step: ${step.description}`;
        const err = new DisposableDockerControllerError(failureMessage, "BOOTSTRAP_STATEMENT_FAILED");
        controller.recordBootstrapFailure(err, step.group);
        return {
          success: false,
          adminUrlRedacted: redactedAdminUrl,
          statementsExecuted: executedCount,
          failedAtGroup: step.group,
          error: failureMessage,
          diagnosticCode: "BOOTSTRAP_STATEMENT_FAILED",
          executedAt: new Date().toISOString(),
        };
      }
      executedCount++;
      completedGroups.add(step.group);
    } catch (caught) {
      const msg = caught instanceof Error ? caught.message : String(caught);
      const err = new DisposableDockerControllerError(msg, "BOOTSTRAP_EXECUTION_EXCEPTION");
      controller.recordBootstrapFailure(err, step.group);
      return {
        success: false,
        adminUrlRedacted: redactedAdminUrl,
        statementsExecuted: executedCount,
        failedAtGroup: step.group,
        error: msg,
        diagnosticCode: "BOOTSTRAP_EXECUTION_EXCEPTION",
        executedAt: new Date().toISOString(),
      };
    }
  }

  controller.markSchemaBootstrapped();
  controller.markReadyForTests();

  return {
    success: true,
    adminUrlRedacted: redactedAdminUrl,
    statementsExecuted: executedCount,
    completedGroups: Array.from(completedGroups),
    executedAt: new Date().toISOString(),
  };
}

// =========================================================================
// SECTION IX: ORPHAN RESOURCE AUDITOR & TEARDOWN SAFEGUARDS
// =========================================================================

export type ResourceOwnershipClassification =
  | "active_owned"
  | "managed_orphan"
  | "foreign_unmanaged";

export interface ClassifiedContainerResource {
  readonly id: string;
  readonly name: string;
  readonly classification: ResourceOwnershipClassification;
  readonly runId?: string | undefined;
  readonly safeToTeardown: boolean;
  readonly reason: string;
}

export interface ClassifiedVolumeResource {
  readonly name: string;
  readonly classification: ResourceOwnershipClassification;
  readonly runId?: string | undefined;
  readonly safeToTeardown: boolean;
  readonly reason: string;
}

export interface OrphanResourceAuditReport {
  readonly activeRunId: string;
  readonly totalContainersInspected: number;
  readonly totalVolumesInspected: number;
  readonly activeContainers: readonly ClassifiedContainerResource[];
  readonly managedOrphanContainers: readonly ClassifiedContainerResource[];
  readonly foreignProtectedContainers: readonly ClassifiedContainerResource[];
  readonly activeVolumes: readonly ClassifiedVolumeResource[];
  readonly managedOrphanVolumes: readonly ClassifiedVolumeResource[];
  readonly foreignProtectedVolumes: readonly ClassifiedVolumeResource[];
}

/**
 * Pure, non-destructive auditor of host Docker resources.
 * Distinguishes active run resources, managed orphans from past runs, and unmanaged foreign resources.
 * Strictly guarantees that foreign resources are marked as safeToTeardown = false.
 */
export function auditOrphanResources(
  containers: readonly DockerContainerInspection[],
  volumes: readonly DockerVolumeInspection[],
  activeRunId: string
): OrphanResourceAuditReport {
  const activeContainers: ClassifiedContainerResource[] = [];
  const managedOrphanContainers: ClassifiedContainerResource[] = [];
  const foreignProtectedContainers: ClassifiedContainerResource[] = [];

  for (const c of containers) {
    const rawName = c.name.startsWith("/") ? c.name.slice(1) : c.name;
    const labels = c.labels ?? {};
    const managedBy = labels[EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY];
    const containerRunId = labels[EVIDENCE_TEST_DOCKER_LABEL_RUN_ID];

    if (!rawName.startsWith(EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX)) {
      // Unrelated container
      foreignProtectedContainers.push({
        id: c.id,
        name: rawName,
        classification: "foreign_unmanaged",
        safeToTeardown: false,
        reason: "Container does not match evidence harness container prefix; foreign resource protected.",
      });
      continue;
    }

    // Has matching prefix: check labels and structural consistency
    const containerTargetDb = labels[EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB];
    const expectedContainerName = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${containerRunId}`;

    if (
      managedBy !== "buholex-test-harness" ||
      !containerRunId ||
      containerTargetDb !== EVIDENCE_TEST_ALLOWED_DATABASE
    ) {
      // Name collision or unverified labels: STRICT FAIL-CLOSED
      foreignProtectedContainers.push({
        id: c.id,
        name: rawName,
        classification: "foreign_unmanaged",
        safeToTeardown: false,
        reason: "Container has matching prefix but lacks valid buholex-test-harness ownership labels; foreign resource protected.",
      });
      continue;
    }

    if (rawName !== expectedContainerName) {
      // Incoherence between name and runId label
      foreignProtectedContainers.push({
        id: c.id,
        name: rawName,
        classification: "foreign_unmanaged",
        safeToTeardown: false,
        reason: "Container name does not match run_id in ownership label; structural mismatch.",
      });
      continue;
    }

    if (containerRunId === activeRunId) {
      activeContainers.push({
        id: c.id,
        name: rawName,
        classification: "active_owned",
        runId: containerRunId,
        safeToTeardown: false,
        reason: "Active container owned by current test run session; governed by session controller.",
      });
    } else {
      managedOrphanContainers.push({
        id: c.id,
        name: rawName,
        classification: "managed_orphan",
        runId: containerRunId,
        safeToTeardown: false,
        reason: "Managed orphan container from prior evidence test run; safeToTeardown is false pending independent authorization.",
      });
    }
  }

  const activeVolumes: ClassifiedVolumeResource[] = [];
  const managedOrphanVolumes: ClassifiedVolumeResource[] = [];
  const foreignProtectedVolumes: ClassifiedVolumeResource[] = [];

  for (const v of volumes) {
    const labels = v.labels ?? {};
    const managedBy = labels[EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY];
    const volumeRunId = labels[EVIDENCE_TEST_DOCKER_LABEL_RUN_ID];

    if (!v.name.startsWith(EVIDENCE_TEST_DOCKER_VOLUME_PREFIX)) {
      foreignProtectedVolumes.push({
        name: v.name,
        classification: "foreign_unmanaged",
        safeToTeardown: false,
        reason: "Volume does not match evidence harness volume prefix; foreign resource protected.",
      });
      continue;
    }

    const volumeTargetDb = labels[EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB];
    const expectedVolumeName = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${volumeRunId}`;

    if (
      managedBy !== "buholex-test-harness" ||
      !volumeRunId ||
      volumeTargetDb !== EVIDENCE_TEST_ALLOWED_DATABASE
    ) {
      foreignProtectedVolumes.push({
        name: v.name,
        classification: "foreign_unmanaged",
        safeToTeardown: false,
        reason: "Volume has matching prefix but lacks valid buholex-test-harness ownership labels; foreign resource protected.",
      });
      continue;
    }

    if (v.name !== expectedVolumeName) {
      foreignProtectedVolumes.push({
        name: v.name,
        classification: "foreign_unmanaged",
        safeToTeardown: false,
        reason: "Volume name does not match run_id in ownership label; structural mismatch.",
      });
      continue;
    }

    if (volumeRunId === activeRunId) {
      activeVolumes.push({
        name: v.name,
        classification: "active_owned",
        runId: volumeRunId,
        safeToTeardown: false,
        reason: "Active volume owned by current test run session; governed by session controller.",
      });
    } else {
      managedOrphanVolumes.push({
        name: v.name,
        classification: "managed_orphan",
        runId: volumeRunId,
        safeToTeardown: false,
        reason: "Managed orphan volume from prior evidence test run; safeToTeardown is false pending independent authorization.",
      });
    }
  }

  return {
    activeRunId,
    totalContainersInspected: containers.length,
    totalVolumesInspected: volumes.length,
    activeContainers,
    managedOrphanContainers,
    foreignProtectedContainers,
    activeVolumes,
    managedOrphanVolumes,
    foreignProtectedVolumes,
  };
}
