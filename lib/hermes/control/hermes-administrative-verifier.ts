/**
 * Hermes Administrative Evidence Verification Contracts & Fail-Closed Default
 * Governing: EVII-04-D6-B6-A.1 / EVII-04-D6-B6-B2
 * Phase: D6-B6-B2
 *
 * Formal separation of:
 * A. Structural validation (handled by Zod in hermes-administrative-contracts)
 * B. Source authenticity / institutional attestation (handled by verifier)
 * C. Material sufficiency (handled by verifier and accounting rules)
 * D. Operator authorization (handled by administrative repository)
 *
 * Implements a strict fail-closed verification contract when automated
 * connectors are unconfigured or unavailable in the runtime environment.
 */

import type {
  HermesResolutionEvidence,
  HermesAdminDecision,
} from "./hermes-administrative-contracts";

/**
 * Result of evaluating material evidence authenticity and sufficiency.
 */
export interface EvidenceVerificationResult {
  readonly verified: boolean;
  readonly failureReason?: string;
  readonly attestationSource?: string;
  readonly verifiedAt?: string;
}

/**
 * Pluggable domain interface for authenticating external evidence.
 * Verification is bound strictly to the evaluated operation, decision, and unit count.
 */
export interface HermesEvidenceVerifier {
  verifyEvidence(
    evidence: HermesResolutionEvidence,
    operationId: string,
    units: number,
    decision: HermesAdminDecision
  ): Promise<EvidenceVerificationResult>;
}

/**
 * Default production evidence verifier.
 * Enforces fail-closed posture: rejects all unverified evidence until an
 * authorized institutional verification connector is explicitly provisioned.
 */
export class FailClosedHermesEvidenceVerifier implements HermesEvidenceVerifier {
  async verifyEvidence(
    evidence: HermesResolutionEvidence,
    operationId: string,
    units: number,
    decision: HermesAdminDecision
  ): Promise<EvidenceVerificationResult> {
    void evidence;
    void operationId;
    void units;
    void decision;
    return {
      verified: false,
      failureReason:
        "No automated live connector configured for evidence verification in this environment (fail-closed).",
    };
  }
}
