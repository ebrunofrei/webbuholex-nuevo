/**
 * Definiciones de tipos para la suite E2E reproducible de Hermes.
 * Cumple rigurosamente con EVII-CODE-QUALITY-01 (prohibido `any`, `as unknown as`).
 */

export interface E2EConfig {
  readonly baseUrl: string;
  readonly supabaseUrl: string;
  readonly supabaseAnonKey: string;
  readonly postgresUrl: string;
  readonly artifactsDir: string;
  readonly headless: boolean;
  readonly browserChannel: string;
}

export interface E2ETestSubject {
  readonly email: string;
  readonly password: string;
  readonly goTrueId: string;
  readonly cookies: SsrCookie[];
}

export interface SsrCookie {
  readonly name: string;
  readonly value: string;
  readonly options?: {
    readonly httpOnly?: boolean;
    readonly secure?: boolean;
    readonly sameSite?: "lax" | "strict" | "none" | boolean;
    readonly path?: string;
  };
}

export interface ProjectDbRecord {
  readonly id: string;
  readonly name: string;
  readonly subject_id: string;
  readonly provider: string;
  readonly provider_subject_id: string;
}

export interface ConversationDbRecord {
  readonly id: string;
  readonly project_id: string;
  readonly subject_id: string;
  readonly last_turn_sequence: number;
}

export interface MessageDbRecord {
  readonly id: string;
  readonly turn_sequence: number;
  readonly message_role: string;
  readonly operation_id: string | null;
  readonly created_at: Date;
}

export interface OperationDbRecord {
  readonly id: string;
  readonly status: string;
  readonly platform_cost_status: string;
  readonly user_quota_status: string;
}

export interface EntitlementDbRecord {
  readonly subject_id: string;
  readonly plan_tier: string;
  readonly status: string;
  readonly monthly_quota: number;
  readonly period_start: Date;
  readonly period_end: Date;
}

export interface ControlResult {
  readonly name: string;
  readonly status: "PASS" | "FAIL" | "SKIPPED";
  readonly details: string;
  readonly error?: string | undefined;
}
