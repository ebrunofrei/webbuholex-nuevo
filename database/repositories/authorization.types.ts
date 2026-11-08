export type ExternalIdentityProvider = "auth0" | "supabase";

export type OperatorStatus = "active" | "suspended";

export type AdminCapability =
  | "complaints:respond"
  | "complaints:read"
  | "complaints:review"
  | "payments:read"
  | "payments:write"
  | "hermes:resolve_policy_pending"
  | "hermes:commercial_waiver";

export type AuthorizationRepositoryResult =
  | { kind: "authorized"; operatorId: string }
  | { kind: "operator_not_mapped" }
  | { kind: "operator_inactive" }
  | { kind: "capability_missing" };

export type OperatorEligibilityResult =
  | { kind: "authorized"; operatorId: string }
  | { kind: "operator_not_mapped" }
  | { kind: "operator_inactive" };
