import "server-only";
import { getWorkspaceSession } from "@/lib/auth/session";
import { getAuthorizationDatabase, getHermesControlAdminDatabase } from "@/database/client";
import { createAuthorizationRepository } from "@/database/repositories/authorization.repository";
import { AuthorizationPersistenceError } from "@/database/repositories/authorization.errors";
import { PostgresHermesAdministrativeRepository } from "./hermes-administrative-repository";
import {
  HermesAdministrativeCoordinator,
  createPostgresAdminRoleRunner,
} from "./hermes-administrative-coordinator";
import { FailClosedHermesEvidenceVerifier } from "./hermes-administrative-verifier";
import type {
  HermesAdminDecision,
  TrustedHermesAdminPrincipal,
  ResolvePolicyPendingResult,
} from "./hermes-administrative-contracts";
import type { PostgresAdminTransactionContext } from "./hermes-administrative-repository";

export type ResolveTrustedHermesAdminPrincipalResult =
  | {
    kind: "authorized";
    principal: TrustedHermesAdminPrincipal;
  }
  | { kind: "unauthenticated" }
  | { kind: "operator_not_mapped" }
  | { kind: "operator_inactive" }
  | { kind: "capability_missing"; missing: readonly string[] }
  | { kind: "operator_inconsistent" }
  | { kind: "authorization_unavailable" };

/**
 * Resolves trusted institutional operator identity and verifies required capabilities
 * server-side from session tokens. Zero trust in client-supplied operatorId.
 */
export async function authorizeAdminHermesResolution(
  decision: HermesAdminDecision
): Promise<ResolveTrustedHermesAdminPrincipalResult> {
  const session = await getWorkspaceSession();

  if (
    session.status !== "authenticated" ||
    (session.provider !== "auth0" && session.provider !== "supabase") ||
    !session.providerSubjectId ||
    session.providerSubjectId.trim() === ""
  ) {
    return { kind: "unauthenticated" };
  }

  try {
    const authDb = getAuthorizationDatabase();
    const authRepo = createAuthorizationRepository(authDb);
    const provider = session.provider;
    const externalSubjectId = session.providerSubjectId.trim();

    // 1. Verify primary resolution capability
    const primaryResult = await authRepo.resolveAuthorizedOperator(
      provider,
      externalSubjectId,
      "hermes:resolve_policy_pending"
    );

    if (primaryResult.kind !== "authorized") {
      if (primaryResult.kind === "capability_missing") {
        return { kind: "capability_missing", missing: ["hermes:resolve_policy_pending"] };
      }
      return primaryResult;
    }

    const operatorId = primaryResult.operatorId;
    const capabilities: string[] = ["hermes:resolve_policy_pending"];

    // 2. If decision is waive_commercial, verify secondary commercial waiver capability
    if (decision === "waive_commercial") {
      const waiverResult = await authRepo.resolveAuthorizedOperator(
        provider,
        externalSubjectId,
        "hermes:commercial_waiver"
      );

      if (waiverResult.kind !== "authorized") {
        if (waiverResult.kind === "capability_missing") {
          return { kind: "capability_missing", missing: ["hermes:commercial_waiver"] };
        }
        return waiverResult;
      }

      // Explicit fail-closed check: operatorId across both capabilities must be identical
      if (waiverResult.operatorId !== operatorId) {
        return { kind: "operator_inconsistent" };
      }

      capabilities.push("hermes:commercial_waiver");
    }

    return {
      kind: "authorized",
      principal: {
        operatorId,
        identitySource: "authenticated_session",
        capabilities,
      },
    };
  } catch (error) {
    if (error instanceof AuthorizationPersistenceError) {
      return { kind: "authorization_unavailable" };
    }
    throw error;
  }
}

/**
 * Factory for the production Hermes Administrative Coordinator.
 * Injects FailClosedHermesEvidenceVerifier to guarantee strict fail-closed posture
 * until live external authority connectors are provisioned.
 *
 * Uses getHermesControlAdminDatabase() exclusively, without fallback.
 */
export function createProductionHermesAdministrativeCoordinator(): HermesAdministrativeCoordinator<PostgresAdminTransactionContext> {
  const db = getHermesControlAdminDatabase();
  const repository = new PostgresHermesAdministrativeRepository();
  const roleRunner = createPostgresAdminRoleRunner(db);
  const evidenceVerifier = new FailClosedHermesEvidenceVerifier();

  return new HermesAdministrativeCoordinator({
    repository,
    roleRunner,
    evidenceVerifier,
  });
}

/**
 * Executes an administrative resolution request within the scoped operator context.
 * The operator identity is strictly bounded to the function call, avoiding singleton leaks.
 * Always constructs the production coordinator fail-closed; zero parameter substitution allowed.
 */
export async function executeHermesAdminResolutionRuntime(
  rawRequest: unknown,
  principal: TrustedHermesAdminPrincipal
): Promise<ResolvePolicyPendingResult> {
  const coordinator = createProductionHermesAdministrativeCoordinator();

  return await coordinator.resolvePolicyPending(rawRequest, principal);
}
