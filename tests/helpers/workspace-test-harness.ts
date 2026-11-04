import { execFileSync } from "child_process";
import { readFileSync } from "fs";
import { join } from "path";
import postgres from "postgres";

export interface PendingResourcesReport {
  schemas: readonly string[];
  roles: readonly string[];
  grantedRoles: readonly string[];
  observedResidualSchemas?: readonly string[] | undefined;
  observedResidualRoles?: readonly string[] | undefined;
}

export interface WorkspaceMigrationTestHarnessErrorOptions {
  cause?: unknown;
  cleanupError?: unknown;
  cleanupErrors?: readonly unknown[] | undefined;
  requiresRecovery?: boolean | undefined;
  pendingResources?: PendingResourcesReport | undefined;
}

export class WorkspaceMigrationTestHarnessError extends Error {
  readonly cleanupError?: unknown;
  readonly cleanupErrors?: readonly unknown[] | undefined;
  readonly requiresRecovery?: boolean | undefined;
  readonly pendingResources?: PendingResourcesReport | undefined;

  constructor(
    message: string,
    options?: WorkspaceMigrationTestHarnessErrorOptions
  ) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined
    );
    this.name = "WorkspaceMigrationTestHarnessError";
    this.cleanupError = options?.cleanupError;
    this.cleanupErrors = options?.cleanupErrors;
    this.requiresRecovery = options?.requiresRecovery;
    this.pendingResources = options?.pendingResources;
  }
}

export { WorkspaceMigrationTestHarnessError as JurisprudenceMigrationTestHarnessError };

export const WORKSPACE_CONVERSATION_MIGRATION_CHAIN_FILES = [
  "0010_optimal_doctor_strange.sql",
  "0041_hermes_control_schema.sql",
  "0042_hermes_control_lease_lock_privilege.sql",
  "0043_supabase_auth_provider_support.sql",
  "0044_operator_authorization_runtime.sql",
  "0045_workspace_private_foundation.sql",
  "0046_workspace_private_messages.sql",
  "0047_workspace_messages_operation_binding.sql",
  "0048_workspace_cross_schema_coordinator.sql",
  "0049_workspace_conversational_operations.sql",
  "0050_provider_daily_usage_workspace_conversation.sql",
  "0051_analysis_operations_dispatch_consumption.sql",
  "0052_workspace_coordinator_lease_finalization.sql",
  "0054_workspace_lifecycle_states.sql",
  "0055_analysis_operations_resolution_mode.sql",
] as const;

export const WORKSPACE_PROJECT_MIGRATION_CHAIN_FILES = [
  "0010_optimal_doctor_strange.sql",
  "0041_hermes_control_schema.sql",
  "0042_hermes_control_lease_lock_privilege.sql",
  "0043_supabase_auth_provider_support.sql",
  "0044_operator_authorization_runtime.sql",
  "0045_workspace_private_foundation.sql",
  "0046_workspace_private_messages.sql",
  "0047_workspace_messages_operation_binding.sql",
  "0048_workspace_cross_schema_coordinator.sql",
  "0049_workspace_conversational_operations.sql",
  "0050_provider_daily_usage_workspace_conversation.sql",
  "0051_analysis_operations_dispatch_consumption.sql",
  "0052_workspace_coordinator_lease_finalization.sql",
  "0053_workspace_project_metadata.sql",
  "0054_workspace_lifecycle_states.sql",
] as const;

export const WORKSPACE_MANAGED_ROLES = [
  "workspace_coordinator_runtime",
  "workspace_coordinator_login",
  "workspace_private_runtime",
  "workspace_private_login",
  "hermes_control_runtime",
  "hermes_control_login",
  "operator_authorization_runtime",
  "complaints_authorization_runtime",
  "complaints_authorization_login",
] as const;

export type WorkspaceTestRoleName = (typeof WORKSPACE_MANAGED_ROLES)[number];

export const WORKSPACE_MANAGED_SCHEMAS = [
  "workspace_private",
  "hermes_control",
  "authorization",
] as const;

export type WorkspaceManagedSchemaName = (typeof WORKSPACE_MANAGED_SCHEMAS)[number];

export const WORKSPACE_CANONICAL_LOCK_NAMESPACE = "jurisprudence_harness" as const;

export const WORKSPACE_CANONICAL_LOCK_KEYS = [
  "workspace_suite_mutex",
  "authorization",
  "hermes_control",
  "workspace_cluster_roles",
  "workspace_private",
] as const;

export const ALLOWED_TEST_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export const RUNTIME_COLLISION_KEYS = [
  "DATABASE_URL",
  "DATABASE_MIGRATION_URL",
  "DATABASE_API_URL",
  "DATABASE_WORKER_URL",
  "DATABASE_ADMIN_URL",
  "DATABASE_ADMIN_READ_URL",
  "DATABASE_ADMIN_DETAIL_READ_URL",
  "DATABASE_AUTHORIZATION_URL",
] as const;

export function requireStringField(row: unknown, key: string): string {
  if (
    typeof row === "object" &&
    row !== null &&
    key in row &&
    typeof (row as Record<string, unknown>)[key] === "string"
  ) {
    return (row as Record<string, unknown>)[key] as string;
  }
  throw new WorkspaceMigrationTestHarnessError(
    `Expected string field "${key}" in row`
  );
}

export function isManagedWorkspaceRole(name: string): name is WorkspaceTestRoleName {
  return (WORKSPACE_MANAGED_ROLES as readonly string[]).includes(name);
}

export function validateTestDatabaseUrl(env: NodeJS.ProcessEnv): URL {
  if (env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER !== "true") {
    throw new WorkspaceMigrationTestHarnessError(
      "WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER=true is required for physical PostgreSQL tests"
    );
  }

  const rawUrl = env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL;
  if (!rawUrl) {
    throw new WorkspaceMigrationTestHarnessError(
      "JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL must be defined"
    );
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new WorkspaceMigrationTestHarnessError(
      "Invalid JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL format"
    );
  }
  const protocol = parsedUrl.protocol;
  if (protocol !== "postgres:" && protocol !== "postgresql:") {
    throw new WorkspaceMigrationTestHarnessError(
      `Invalid protocol: ${protocol}`
    );
  }

  // H1: Reject query parameters, hash fragments, and encoded query delimiters to prevent parameter substitution
  if (rawUrl.includes("?") || parsedUrl.search || parsedUrl.searchParams.size > 0) {
    const paramNames = Array.from(parsedUrl.searchParams.keys());
    const detail = paramNames.length > 0 ? ` '${paramNames.join(", ")}'` : "";
    throw new WorkspaceMigrationTestHarnessError(
      `Database URL must not contain query parameters. Parameter(s)${detail} rejected to prevent connection parameter substitution.`
    );
  }
  if (parsedUrl.hash || rawUrl.includes("#")) {
    throw new WorkspaceMigrationTestHarnessError(
      "Database URL must not contain hash fragments."
    );
  }
  if (parsedUrl.pathname.includes("%3f") || parsedUrl.pathname.includes("%3F")) {
    throw new WorkspaceMigrationTestHarnessError(
      "Database URL contains encoded query delimiter in pathname."
    );
  }

  if (!parsedUrl.username || parsedUrl.username.trim().length === 0) {
    throw new WorkspaceMigrationTestHarnessError(
      "Database URL must specify a username"
    );
  }

  if (!ALLOWED_TEST_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
    throw new WorkspaceMigrationTestHarnessError(
      `Host '${parsedUrl.hostname}' is not allowed. Must be localhost, 127.0.0.1, or ::1`
    );
  }

  const dbName = parsedUrl.pathname.replace(/^\//, "").toLowerCase();
  if (!dbName) {
    throw new WorkspaceMigrationTestHarnessError(
      "Database URL must specify a database name"
    );
  }
  if (!dbName.endsWith("_test")) {
    throw new WorkspaceMigrationTestHarnessError(
      `Database name must end with '_test'. Got: ${dbName}`
    );
  }

  const unsafeMarkers = ["prod", "production", "staging"];
  for (const marker of unsafeMarkers) {
    if (dbName.includes(marker)) {
      throw new WorkspaceMigrationTestHarnessError(
        `Database name contains unsafe marker '${marker}'. Got: ${dbName}`
      );
    }
  }

  const currentPort = parsedUrl.port || "5432";
  if (currentPort === "5432") {
    throw new WorkspaceMigrationTestHarnessError(
      "Port 5432 is the standard PostgreSQL system port. An isolated disposable test cluster must run on a dedicated non-standard test port."
    );
  }
  const currentKey = `${parsedUrl.hostname.toLowerCase()}:${currentPort}/${dbName}`;

  for (const key of RUNTIME_COLLISION_KEYS) {
    const rawVal = env[key];
    if (rawVal) {
      try {
        const p = new URL(rawVal);
        const pPort = p.port || "5432";
        const pDb = p.pathname.replace(/^\//, "").toLowerCase();
        const pKey = `${p.hostname.toLowerCase()}:${pPort}/${pDb}`;
        if (pKey === currentKey) {
          throw new WorkspaceMigrationTestHarnessError(
            `Target collides with runtime environment variable ${key}`
          );
        }
      } catch (err) {
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          throw err;
        }
      }
    }
  }

  return parsedUrl;
}

export function validateAdminDatabaseUrl(
  env: NodeJS.ProcessEnv,
  runnerUrl: URL
): URL {
  const rawAdminUrl = env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL;
  if (!rawAdminUrl) {
    throw new WorkspaceMigrationTestHarnessError(
      "JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL must be defined"
    );
  }
  let adminUrl: URL;
  try {
    adminUrl = new URL(rawAdminUrl);
  } catch {
    throw new WorkspaceMigrationTestHarnessError(
      "Invalid JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL format"
    );
  }
  const protocol = adminUrl.protocol;
  if (protocol !== "postgres:" && protocol !== "postgresql:") {
    throw new WorkspaceMigrationTestHarnessError(
      `Invalid admin protocol: ${protocol}`
    );
  }

  // H1: Reject query parameters, hash fragments, and encoded query delimiters on admin URL
  if (rawAdminUrl.includes("?") || adminUrl.search || adminUrl.searchParams.size > 0) {
    const paramNames = Array.from(adminUrl.searchParams.keys());
    const detail = paramNames.length > 0 ? ` '${paramNames.join(", ")}'` : "";
    throw new WorkspaceMigrationTestHarnessError(
      `Admin database URL must not contain query parameters. Parameter(s)${detail} rejected to prevent connection parameter substitution.`
    );
  }
  if (adminUrl.hash || rawAdminUrl.includes("#")) {
    throw new WorkspaceMigrationTestHarnessError(
      "Admin database URL must not contain hash fragments."
    );
  }
  if (adminUrl.pathname.includes("%3f") || adminUrl.pathname.includes("%3F")) {
    throw new WorkspaceMigrationTestHarnessError(
      "Admin database URL contains encoded query delimiter in pathname."
    );
  }

  if (!adminUrl.username || adminUrl.username.trim().length === 0) {
    throw new WorkspaceMigrationTestHarnessError(
      "Admin database URL must specify a username"
    );
  }

  if (!ALLOWED_TEST_HOSTS.has(adminUrl.hostname.toLowerCase())) {
    throw new WorkspaceMigrationTestHarnessError(
      `Admin host '${adminUrl.hostname}' is not allowed. Must be localhost, 127.0.0.1, or ::1`
    );
  }

  const runnerPort = runnerUrl.port || "5432";
  const adminPort = adminUrl.port || "5432";
  if (
    adminUrl.hostname.toLowerCase() !== runnerUrl.hostname.toLowerCase() ||
    adminPort !== runnerPort ||
    adminUrl.pathname !== runnerUrl.pathname
  ) {
    throw new WorkspaceMigrationTestHarnessError(
      "Admin and runner connection strings must target the exact same database"
    );
  }

  if (adminUrl.username === runnerUrl.username) {
    throw new WorkspaceMigrationTestHarnessError(
      "Admin and Runner must use different identities"
    );
  }

  return adminUrl;
}

export function validateServerVersion(
  serverVersion: number | undefined,
  fullVersion: string | undefined
): void {
  if (
    typeof serverVersion !== "number" ||
    serverVersion < 170000 ||
    serverVersion >= 180000
  ) {
    throw new WorkspaceMigrationTestHarnessError(
      `PostgreSQL 17 is strictly required. Detected: ${String(fullVersion || "unknown")}`
    );
  }
}

export function validateClusterDataDirectory(dataDirRaw: string): void {
  const dataDir = dataDirRaw.toLowerCase().replace(/\\/g, "/");

  const isEphemeralPath =
    dataDir.includes("/temp/") ||
    dataDir.includes("/tmp/") ||
    dataDir.includes("buholex_pg17_data") ||
    dataDir.includes("/appdata/local/temp");

  const isPermanentProductionPath =
    dataDir.startsWith("/var/lib/postgresql") ||
    dataDir.startsWith("/etc/postgresql") ||
    dataDir.includes("/program files/postgresql/17/data") ||
    dataDir.includes("/program files/postgresql/data");

  if (!isEphemeralPath || isPermanentProductionPath) {
    throw new WorkspaceMigrationTestHarnessError(
      `Cluster data directory '${dataDir}' is not in an ephemeral temporary path. ` +
      `Refusing to execute destructive test operations on permanent or non-ephemeral cluster storage.`
    );
  }
}

export interface DockerPortBinding {
  hostIp: string;
  hostPort: string;
  containerPort: string;
}

export interface DockerNetworkEndpoint {
  ipAddress: string;
  gateway: string;
}

export interface DockerContainerInspection {
  id: string;
  image: string;
  running: boolean;
  portBindings: readonly DockerPortBinding[];
  networks: Readonly<Record<string, DockerNetworkEndpoint>>;
}

export interface AccreditedDockerTopology {
  containerId: string;
  serverIp: string;
  clientGateway: string;
  hostPort: string;
  networkName: string;
}

export type DockerInspector = (containerId: string) => DockerContainerInspection;

export function defaultDockerInspector(containerId: string): DockerContainerInspection {
  if (!/^[a-fA-F0-9]{12,64}$/.test(containerId)) {
    throw new WorkspaceMigrationTestHarnessError(
      `Invalid Docker container ID format: '${containerId}'. Must be a 12-64 character hexadecimal string.`
    );
  }

  let rawOutput: string;
  try {
    rawOutput = execFileSync("docker", ["inspect", containerId], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10000,
    });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    throw new WorkspaceMigrationTestHarnessError(
      `Failed to inspect Docker container '${containerId}' via Docker Engine: ${errorMsg}`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawOutput);
  } catch {
    throw new WorkspaceMigrationTestHarnessError(
      `Invalid JSON output from docker inspect for container '${containerId}'`
    );
  }

  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed[0] || typeof parsed[0] !== "object") {
    throw new WorkspaceMigrationTestHarnessError(
      `Docker container '${containerId}' not found or empty inspection result`
    );
  }

  const raw = parsed[0] as Record<string, unknown>;
  const state = raw.State as Record<string, unknown> | undefined;
  const config = raw.Config as Record<string, unknown> | undefined;
  const networkSettings = raw.NetworkSettings as Record<string, unknown> | undefined;

  const id = typeof raw.Id === "string" ? raw.Id : "";
  const image = typeof config?.Image === "string" ? config.Image : "";
  const running = Boolean(state?.Running);

  const portBindings: DockerPortBinding[] = [];
  const ports = networkSettings?.Ports as Record<string, Array<{ HostIp?: string; HostPort?: string }>> | undefined;
  if (ports && typeof ports === "object") {
    for (const [containerPort, bindings] of Object.entries(ports)) {
      if (Array.isArray(bindings)) {
        for (const b of bindings) {
          if (b && typeof b.HostPort === "string") {
            portBindings.push({
              containerPort,
              hostIp: (b.HostIp || "").trim().toLowerCase(),
              hostPort: b.HostPort.trim(),
            });
          }
        }
      }
    }
  }

  const networks: Record<string, DockerNetworkEndpoint> = {};
  const nets = networkSettings?.Networks as Record<string, { IPAddress?: string; Gateway?: string }> | undefined;
  if (nets && typeof nets === "object") {
    for (const [netName, netData] of Object.entries(nets)) {
      if (netData) {
        networks[netName] = {
          ipAddress: (netData.IPAddress || "").trim(),
          gateway: (netData.Gateway || "").trim(),
        };
      }
    }
  }

  return {
    id,
    image,
    running,
    portBindings,
    networks,
  };
}

export function accreditDockerContainerTopology(
  containerId: string,
  expectedHostPort: string,
  inspector: DockerInspector = defaultDockerInspector
): AccreditedDockerTopology {
  if (!/^[a-fA-F0-9]{12,64}$/.test(containerId)) {
    throw new WorkspaceMigrationTestHarnessError(
      `Invalid Docker container ID format: '${containerId}'. Must be a 12-64 character hexadecimal string.`
    );
  }

  const inspection = inspector(containerId);

  if (!inspection.id || !inspection.id.toLowerCase().startsWith(containerId.toLowerCase())) {
    throw new WorkspaceMigrationTestHarnessError(
      `Docker container inspection ID mismatch: requested '${containerId}', got '${inspection.id}'`
    );
  }

  if (!inspection.running) {
    throw new WorkspaceMigrationTestHarnessError(
      `Docker container '${containerId}' is not running (State.Running = false)`
    );
  }

  const lowerImage = inspection.image.toLowerCase();
  const isPg17 =
    lowerImage.includes("postgres:17") ||
    lowerImage.includes("postgres@sha256") ||
    lowerImage.includes("postgresql/17") ||
    lowerImage.includes("postgres:17-");
  if (!isPg17) {
    throw new WorkspaceMigrationTestHarnessError(
      `Docker container '${containerId}' image '${inspection.image}' is not an authorized PostgreSQL 17 image.`
    );
  }

  const dbBindings = inspection.portBindings.filter((p) => p.containerPort.startsWith("5432"));
  if (dbBindings.length === 0) {
    throw new WorkspaceMigrationTestHarnessError(
      `Docker container '${containerId}' has no published port bindings for container port 5432.`
    );
  }

  for (const binding of dbBindings) {
    if (
      binding.hostIp === "0.0.0.0" ||
      binding.hostIp === "::" ||
      binding.hostIp === "" ||
      !ALLOWED_TEST_HOSTS.has(binding.hostIp)
    ) {
      throw new WorkspaceMigrationTestHarnessError(
        `Docker container '${containerId}' publishes port 5432 on unauthorized interface '${binding.hostIp}'. ` +
        `Must be strictly bound to loopback (127.0.0.1, ::1).`
      );
    }
  }

  const matchingBinding = dbBindings.find(
    (b) => b.hostPort === expectedHostPort && ALLOWED_TEST_HOSTS.has(b.hostIp)
  );

  if (!matchingBinding) {
    throw new WorkspaceMigrationTestHarnessError(
      `Docker container '${containerId}' port bindings do not match expected host port ${expectedHostPort} on loopback. ` +
      `Found: ${dbBindings.map((b) => `${b.hostIp}:${b.hostPort}`).join(", ")}`
    );
  }

  const activeNetworks = Object.entries(inspection.networks).filter(
    ([, net]) => Boolean(net.ipAddress)
  );

  if (activeNetworks.length === 0) {
    throw new WorkspaceMigrationTestHarnessError(
      `Docker container '${containerId}' has incomplete network configuration: no network has an assigned IP address.`
    );
  }

  if (activeNetworks.length > 1) {
    throw new WorkspaceMigrationTestHarnessError(
      `Docker container '${containerId}' is attached to multiple networks with IP addresses (${activeNetworks.map(([name]) => name).join(", ")}). ` +
      `Ambiguous network topology cannot be accredited unequivocally.`
    );
  }

  const targetNetwork = activeNetworks[0];
  if (!targetNetwork) {
    throw new WorkspaceMigrationTestHarnessError(
      `Docker container '${containerId}' has incomplete network configuration: no network found.`
    );
  }
  const [networkName, netData] = targetNetwork;
  const serverIp = netData.ipAddress.trim();
  const clientGateway = netData.gateway.trim();

  if (!serverIp) {
    throw new WorkspaceMigrationTestHarnessError(
      `Docker container '${containerId}' network '${networkName}' has empty IP address.`
    );
  }

  return {
    containerId: inspection.id,
    serverIp,
    clientGateway,
    hostPort: expectedHostPort,
    networkName,
  };
}

export function normalizeIpAddress(addr: string | null | undefined): string | null {
  if (typeof addr !== "string") {
    return null;
  }
  const trimmed = addr.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx !== -1) {
    return trimmed.slice(0, slashIdx);
  }
  return trimmed;
}

export function validateClusterAddresses(
  sAddrRaw: string | null | undefined,
  cAddrRaw: string | null | undefined,
  accreditedDocker?: AccreditedDockerTopology | undefined
): void {
  const sAddr = normalizeIpAddress(sAddrRaw);
  const cAddr = normalizeIpAddress(cAddrRaw);

  if (!sAddr || !cAddr) {
    throw new WorkspaceMigrationTestHarnessError(
      `Missing or unverifiable cluster connection addresses: server='${sAddrRaw ?? "null"}', client='${cAddrRaw ?? "null"}'`
    );
  }

  if (ALLOWED_TEST_HOSTS.has(sAddr) && ALLOWED_TEST_HOSTS.has(cAddr)) {
    return;
  }

  if (accreditedDocker) {
    if (sAddr !== accreditedDocker.serverIp) {
      throw new WorkspaceMigrationTestHarnessError(
        `Observed PostgreSQL server address '${sAddr}' does not match accredited Docker container IP '${accreditedDocker.serverIp}'.`
      );
    }

    const validClientGateways = new Set([
      accreditedDocker.clientGateway,
      ...ALLOWED_TEST_HOSTS,
    ].filter(Boolean));

    if (!validClientGateways.has(cAddr)) {
      throw new WorkspaceMigrationTestHarnessError(
        `Observed PostgreSQL client address '${cAddr}' does not match accredited Docker network gateway '${accreditedDocker.clientGateway}'.`
      );
    }

    return;
  }

  if (!ALLOWED_TEST_HOSTS.has(sAddr)) {
    throw new WorkspaceMigrationTestHarnessError(
      `Non-loopback server address detected: ${sAddrRaw}`
    );
  }

  if (!ALLOWED_TEST_HOSTS.has(cAddr)) {
    throw new WorkspaceMigrationTestHarnessError(
      `Non-loopback client address detected: ${cAddrRaw}`
    );
  }
}

export function validateLoopbackAddresses(
  sAddr: string | null | undefined,
  cAddr: string | null | undefined,
  accreditedDocker?: AccreditedDockerTopology | undefined
): void {
  validateClusterAddresses(sAddr, cAddr, accreditedDocker);
}

export interface ActiveClientBackend {
  pid: number;
  usename: string;
  client_addr: string | null;
  application_name: string;
}

export function validateActiveClients(
  activeClients: readonly ActiveClientBackend[],
  ownedPids: ReadonlySet<number>
): void {
  // En modelo de seguridad robusto, application_name es controlado por el cliente y no constituye
  // credencial de autorización. Tampoco lo son la dirección loopback o el nombre de usuario de prueba.
  // Cualquier backend activo en el clúster cuyo PID no esté expresamente registrado y verificado
  // como sesión propia de este arnés se considera externo y no confiable.
  const unownedClients = activeClients.filter((client) => !ownedPids.has(client.pid));

  if (unownedClients.length > 0) {
    throw new WorkspaceMigrationTestHarnessError(
      `Non-exclusive database cluster: ${unownedClients.length} active client backend(s) detected across cluster not owned by this test harness`
    );
  }
}

export function validateSiblingDatabases(siblingDbs: readonly string[]): void {
  for (const dbNameRaw of siblingDbs) {
    const dbName = dbNameRaw.toLowerCase();
    if (dbName.includes("prod") || dbName.includes("staging")) {
      throw new WorkspaceMigrationTestHarnessError(
        `Non-disposable database detected in cluster: ${dbName}`
      );
    }
    if (dbName !== "postgres" && !dbName.endsWith("_test")) {
      throw new WorkspaceMigrationTestHarnessError(
        `Unrecognized non-test database in cluster: ${dbName}. An exclusive disposable test cluster must not contain foreign databases.`
      );
    }
  }
}

export interface RolePrivileges {
  rolsuper: boolean;
  rolcreaterole: boolean;
  rolcanlogin: boolean;
}

export function validateRolePrivileges(
  adminUser: RolePrivileges | undefined,
  runnerUser: RolePrivileges | undefined
): void {
  if (
    !adminUser ||
    !adminUser.rolcanlogin ||
    (!adminUser.rolsuper && !adminUser.rolcreaterole)
  ) {
    throw new WorkspaceMigrationTestHarnessError(
      "Admin role lacks required superuser/createrole privileges"
    );
  }

  if (
    !runnerUser ||
    !runnerUser.rolcanlogin ||
    runnerUser.rolsuper ||
    runnerUser.rolcreaterole
  ) {
    throw new WorkspaceMigrationTestHarnessError(
      "Runner role must be unprivileged login-capable"
    );
  }
}

export function validatePreExistingManagedResources(
  managedSchemas: readonly string[],
  managedRoles: readonly string[]
): void {
  if (managedSchemas.length > 0 || managedRoles.length > 0) {
    throw new WorkspaceMigrationTestHarnessError(
      `Pre-existing managed workspace resources detected in target database: ` +
      `schemas=[${managedSchemas.join(", ")}], roles=[${managedRoles.join(", ")}]. ` +
      `Refusing to proceed or drop unowned resources. An isolated or clean disposable database is required.`
    );
  }
}

/**
 * Comprueba la exclusividad física y los parámetros del clúster PostgreSQL 17 desechable.
 *
 * LÍMITES REALES DEL MECANISMO DE SEGURIDAD (SECURITY-C2 / SECURITY-C3):
 * 1. Los advisory locks en PostgreSQL son cooperativos: NO impiden que procesos externos
 *    no cooperativos o herramientas independientes (psql, scripts) se conecten.
 * 2. La consulta a pg_stat_activity es una verificación puntual (point-in-time check).
 *    Una conexión externa podría establecerse inmediatamente después de esta comprobación.
 * 3. Esta verificación constituye una compuerta de seguridad indispensable que falla cerrado
 *    ante clientes ajenos detectados, pero la exclusividad física total solo puede garantizarse
 *    mediante aislamiento a nivel de infraestructura (puerto efímero exclusivo, socket unix aislado
 *    y política de ejecución serial de pruebas físicas).
 */
export async function assertExclusiveDisposableCluster(
  adminReserved: postgres.Sql,
  runnerRoleName: string,
  ownedPids?: ReadonlySet<number>,
  accreditedDocker?: AccreditedDockerTopology | undefined
): Promise<void> {
  const versionRows = await adminReserved`
    SELECT current_setting('server_version_num')::int AS ver, version() AS full_version
  `;
  const serverVersion = versionRows[0]?.["ver"];
  const fullVersion = versionRows[0]?.["full_version"];
  validateServerVersion(
    typeof serverVersion === "number" ? serverVersion : undefined,
    typeof fullVersion === "string" ? fullVersion : undefined
  );

  const dirRows = await adminReserved`SHOW data_directory`;
  validateClusterDataDirectory(requireStringField(dirRows[0], "data_directory"));

  const loopbackRows = await adminReserved`
    SELECT host(inet_server_addr()) AS s_addr, host(inet_client_addr()) AS c_addr
  `;
  const sAddr = loopbackRows[0]?.["s_addr"];
  const cAddr = loopbackRows[0]?.["c_addr"];
  validateClusterAddresses(
    typeof sAddr === "string" ? sAddr : null,
    typeof cAddr === "string" ? cAddr : null,
    accreditedDocker
  );

  // Obtener el backend PID real y verificado de la conexión admin actual
  const selfPidRows = await adminReserved`SELECT pg_backend_pid() AS pid`;
  const selfPid = typeof selfPidRows[0]?.["pid"] === "number" ? selfPidRows[0]["pid"] : 0;
  const effectiveOwnedPids = new Set<number>(ownedPids ? [...ownedPids, selfPid] : [selfPid]);

  const activeClientsRows = await adminReserved`
    SELECT pid::int, usename::text, client_addr::text, application_name::text
    FROM pg_stat_activity
    WHERE pid != pg_backend_pid()
      AND backend_type = 'client backend'
  `;
  const activeClients: ActiveClientBackend[] = activeClientsRows.map((row) => ({
    pid: typeof row["pid"] === "number" ? row["pid"] : 0,
    usename: typeof row["usename"] === "string" ? row["usename"] : "",
    client_addr: typeof row["client_addr"] === "string" ? row["client_addr"] : null,
    application_name: typeof row["application_name"] === "string" ? row["application_name"] : "",
  }));
  validateActiveClients(activeClients, effectiveOwnedPids);

  const siblingDbs = await adminReserved`
    SELECT datname::text
    FROM pg_database
    WHERE datistemplate = false
  `;
  validateSiblingDatabases(
    siblingDbs.map((row) => requireStringField(row, "datname"))
  );

  const adminRows = await adminReserved`
    SELECT rolsuper, rolcreaterole, rolcanlogin
    FROM pg_roles
    WHERE rolname = current_user
  `;
  const adminRow = adminRows[0];
  const adminPrivs: RolePrivileges | undefined = adminRow
    ? {
      rolsuper: Boolean(adminRow["rolsuper"]),
      rolcreaterole: Boolean(adminRow["rolcreaterole"]),
      rolcanlogin: Boolean(adminRow["rolcanlogin"]),
    }
    : undefined;

  const runnerRows = await adminReserved`
    SELECT rolsuper, rolcreaterole, rolcanlogin
    FROM pg_roles
    WHERE rolname = ${runnerRoleName}
  `;
  const runnerRow = runnerRows[0];
  const runnerPrivs: RolePrivileges | undefined = runnerRow
    ? {
      rolsuper: Boolean(runnerRow["rolsuper"]),
      rolcreaterole: Boolean(runnerRow["rolcreaterole"]),
      rolcanlogin: Boolean(runnerRow["rolcanlogin"]),
    }
    : undefined;

  validateRolePrivileges(adminPrivs, runnerPrivs);
}

export interface EffectiveSessionIdentity {
  sessionUser: string;
  currentUser: string;
  currentDatabase: string;
  backendPid: number;
}

export type HarnessSessionRoleLabel =
  | "Admin"
  | "Runner"
  | "Runner Preflight"
  | "Runner Pool Connection";

export async function verifyEffectiveSessionIdentity(
  sqlClient: postgres.Sql,
  expectedUser: string,
  expectedDatabase: string,
  roleLabel: HarnessSessionRoleLabel
): Promise<EffectiveSessionIdentity> {
  const rows = await sqlClient`
    SELECT
      session_user::text AS session_user,
      current_user::text AS current_user,
      current_database()::text AS current_database,
      pg_backend_pid()::int AS pid
  `;

  const row = rows[0];
  if (!row) {
    throw new WorkspaceMigrationTestHarnessError(
      `Failed to query effective session identity for ${roleLabel}: empty result`
    );
  }

  const sessionUser = requireStringField(row, "session_user");
  const currentUser = requireStringField(row, "current_user");
  const currentDatabase = requireStringField(row, "current_database");
  const backendPid = typeof row["pid"] === "number" ? row["pid"] : 0;

  if (backendPid <= 0) {
    throw new WorkspaceMigrationTestHarnessError(
      `Invalid backend PID for ${roleLabel}: ${backendPid}`
    );
  }

  if (sessionUser !== expectedUser || currentUser !== expectedUser) {
    throw new WorkspaceMigrationTestHarnessError(
      `Effective ${roleLabel} session identity divergence: expected user '${expectedUser}', ` +
      `detected session_user='${sessionUser}', current_user='${currentUser}'. Aborting to prevent unauthorized execution.`
    );
  }

  if (currentDatabase.toLowerCase() !== expectedDatabase.toLowerCase()) {
    throw new WorkspaceMigrationTestHarnessError(
      `Effective ${roleLabel} database divergence: expected database '${expectedDatabase}', ` +
      `detected current_database='${currentDatabase}'. Aborting to prevent operations on unintended database.`
    );
  }

  return {
    sessionUser,
    currentUser,
    currentDatabase,
    backendPid,
  };
}

export interface SessionContinuityCheckResult {
  continuous: boolean;
  reason?: string | undefined;
  observedPid?: number | undefined;
  heldLocksCount?: number | undefined;
  missingCanonicalLocks?: readonly string[] | undefined;
}

export async function verifyAdminSessionContinuity(
  adminReserved: postgres.Sql,
  expectedPid: number,
  expectedUser: string,
  expectedDb: string,
  expectedLockKeys: readonly string[]
): Promise<SessionContinuityCheckResult> {
  let pidRows: unknown;
  try {
    pidRows = await adminReserved`
      SELECT
        pg_backend_pid()::int AS pid,
        session_user::text AS session_user,
        current_user::text AS current_user,
        current_database()::text AS current_database
    `;
  } catch (err) {
    return {
      continuous: false,
      reason: `Failed to query admin backend session: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!Array.isArray(pidRows) || pidRows.length === 0 || !pidRows[0]) {
    return {
      continuous: false,
      reason: "Empty result querying admin backend session",
    };
  }

  const row = pidRows[0] as Record<string, unknown>;
  const currentPid = typeof row["pid"] === "number" ? row["pid"] : 0;
  const sessionUser = typeof row["session_user"] === "string" ? row["session_user"] : "";
  const currentUser = typeof row["current_user"] === "string" ? row["current_user"] : "";
  const currentDb = typeof row["current_database"] === "string" ? row["current_database"] : "";

  if (currentPid !== expectedPid) {
    return {
      continuous: false,
      observedPid: currentPid,
      reason: `Admin session backend PID changed from ${expectedPid} to ${currentPid}. Connection was recycled; advisory lock exclusivity lost.`,
    };
  }

  if (sessionUser !== expectedUser || currentUser !== expectedUser) {
    return {
      continuous: false,
      observedPid: currentPid,
      reason: `Admin session user changed: expected '${expectedUser}', detected session_user='${sessionUser}', current_user='${currentUser}'.`,
    };
  }

  if (currentDb.toLowerCase() !== expectedDb.toLowerCase()) {
    return {
      continuous: false,
      observedPid: currentPid,
      reason: `Admin session database changed: expected '${expectedDb}', detected '${currentDb}'.`,
    };
  }

  // Exact verification of canonical advisory lock identities in pg_locks
  // PostgreSQL 17: pg_advisory_lock(int, int) requires objsubid=2 (objsubid=1 is for single bigint locks)
  // Strictly verifies canonical key cardinality, hash identities, ExclusiveLock mode, database OID, PID, and granted===true
  let lockRows: unknown;
  try {
    lockRows = await adminReserved`
      WITH db_info AS (
        SELECT oid::text AS db_oid
        FROM pg_database
        WHERE datname = current_database()
      ),
      expected_keys AS (
        SELECT
          k.key_name::text AS key_name,
          hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE})::oid::text AS exp_classid,
          hashtext(k.key_name)::oid::text AS exp_objid,
          (SELECT db_oid FROM db_info) AS exp_database_oid,
          ${expectedPid}::int AS exp_pid
        FROM unnest(${expectedLockKeys}::text[]) AS k(key_name)
      ),
      held_locks AS (
        SELECT
          database::text AS held_database_oid,
          classid::text AS held_classid,
          objid::text AS held_objid,
          objsubid::int AS held_objsubid,
          mode::text AS held_mode,
          granted AS held_granted,
          pid::int AS held_pid
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND pid = ${expectedPid}
      )
      SELECT
        e.key_name,
        e.exp_classid,
        e.exp_objid,
        e.exp_database_oid,
        e.exp_pid,
        h.held_database_oid,
        h.held_classid,
        h.held_objid,
        h.held_objsubid,
        h.held_mode,
        h.held_granted,
        h.held_pid
      FROM expected_keys e
      LEFT JOIN held_locks h
        ON h.held_classid = e.exp_classid
       AND h.held_objid = e.exp_objid
    `;
  } catch (err) {
    return {
      continuous: false,
      observedPid: currentPid,
      reason: `Failed to query pg_locks for canonical advisory locks: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!Array.isArray(lockRows) || lockRows.length === 0) {
    return {
      continuous: false,
      observedPid: currentPid,
      heldLocksCount: 0,
      missingCanonicalLocks: [...expectedLockKeys],
      reason: "Empty or invalid query result while verifying canonical advisory locks in pg_locks",
    };
  }

  const expectedSet = new Set(expectedLockKeys);
  const confirmedKeys = new Set<string>();
  const seenKeys = new Set<string>();
  const duplicateKeys = new Set<string>();
  const rejectionReasons: string[] = [];

  for (const rowItem of lockRows) {
    if (typeof rowItem !== "object" || rowItem === null) {
      rejectionReasons.push("Invalid non-object row structure in advisory lock verification query result");
      continue;
    }
    const r = rowItem as Record<string, unknown>;
    const keyName = typeof r["key_name"] === "string" ? r["key_name"] : "";

    if (!keyName || !expectedSet.has(keyName)) {
      rejectionReasons.push(`Alien or unrecognized lock key '${keyName || "unknown"}' rejected`);
      continue;
    }

    if (seenKeys.has(keyName)) {
      duplicateKeys.add(keyName);
      rejectionReasons.push(`Duplicate canonical lock key row detected for '${keyName}'`);
      continue;
    }
    seenKeys.add(keyName);

    const expClassid = typeof r["exp_classid"] === "string" ? r["exp_classid"] : null;
    const expObjid = typeof r["exp_objid"] === "string" ? r["exp_objid"] : null;
    const expDbOid = typeof r["exp_database_oid"] === "string" ? r["exp_database_oid"] : null;

    const heldClassid = typeof r["held_classid"] === "string" ? r["held_classid"] : null;
    const heldObjid = typeof r["held_objid"] === "string" ? r["held_objid"] : null;
    const heldObjsubid = typeof r["held_objsubid"] === "number" ? r["held_objsubid"] : null;
    const heldMode = typeof r["held_mode"] === "string" ? r["held_mode"] : null;
    const heldGranted = r["held_granted"]; // Strict comparison without Boolean(...) coercion
    const heldPid =
      typeof r["held_pid"] === "number"
        ? r["held_pid"]
        : typeof r["held_pid"] === "string"
        ? Number(r["held_pid"])
        : null;
    const heldDbOid = typeof r["held_database_oid"] === "string" ? r["held_database_oid"] : null;

    let rowValid = true;

    // 1 & 2. Exact canonical hash match for classid and objid
    if (
      heldClassid === null ||
      heldObjid === null ||
      (expClassid !== null && heldClassid !== expClassid) ||
      (expObjid !== null && heldObjid !== expObjid)
    ) {
      rejectionReasons.push(
        `Lock for '${keyName}' has mismatched or missing hash identifiers: ` +
        `held=(classid=${heldClassid}, objid=${heldObjid}), expected=(classid=${expClassid}, objid=${expObjid})`
      );
      rowValid = false;
    }

    // 3. PostgreSQL 17 objsubid requirement: pg_advisory_lock(int, int) must be objsubid=2
    if (heldObjsubid === 1) {
      rejectionReasons.push(
        `Lock for '${keyName}' is a single 64-bit bigint advisory lock (objsubid=1); PostgreSQL 17 requires 2-integer key lock with objsubid=2`
      );
      rowValid = false;
    } else if (heldObjsubid !== 2) {
      rejectionReasons.push(
        `Lock for '${keyName}' has invalid or missing objsubid=${heldObjsubid}; expected objsubid=2`
      );
      rowValid = false;
    }

    // 4. Lock mode must be ExclusiveLock
    if (heldMode !== "ExclusiveLock") {
      rejectionReasons.push(
        `Lock for '${keyName}' has mode '${heldMode}'; expected 'ExclusiveLock'`
      );
      rowValid = false;
    }

    // 5. Granted must strictly be boolean true (rejects string "false", false, null, etc.)
    if (heldGranted !== true) {
      rejectionReasons.push(
        `Lock for '${keyName}' is not granted (held_granted=${String(heldGranted)}); must strictly be granted === true`
      );
      rowValid = false;
    }

    // 6. Held PID must match reserved admin PID
    if (heldPid !== null && heldPid !== expectedPid) {
      rejectionReasons.push(
        `Lock for '${keyName}' is held by PID ${heldPid}; expected reserved admin PID ${expectedPid}`
      );
      rowValid = false;
    }

    // 7. Database OID must match expected database OID
    if (heldDbOid !== null && expDbOid !== null && heldDbOid !== expDbOid) {
      rejectionReasons.push(
        `Lock for '${keyName}' is on database OID '${heldDbOid}'; expected database OID '${expDbOid}'`
      );
      rowValid = false;
    }

    if (rowValid) {
      confirmedKeys.add(keyName);
    }
  }

  const missingCanonicalLocks: string[] = [];
  for (const expKey of expectedLockKeys) {
    if (!confirmedKeys.has(expKey)) {
      missingCanonicalLocks.push(expKey);
    }
  }

  if (
    missingCanonicalLocks.length > 0 ||
    duplicateKeys.size > 0 ||
    rejectionReasons.length > 0 ||
    confirmedKeys.size !== expectedLockKeys.length
  ) {
    const reasonsSummary = rejectionReasons.join("; ");
    return {
      continuous: false,
      observedPid: currentPid,
      heldLocksCount: confirmedKeys.size,
      missingCanonicalLocks,
      reason:
        `Advisory lock ownership compromised on reserved PID ${expectedPid}: ` +
        `missing or unconfirmed canonical locks: [${missingCanonicalLocks.join(", ")}]. ` +
        `Confirmed held canonical locks: ${confirmedKeys.size}/${expectedLockKeys.length}. ` +
        `Details: ${reasonsSummary}. Exclusivity compromised.`,
    };
  }

  return {
    continuous: true,
    observedPid: currentPid,
    heldLocksCount: confirmedKeys.size,
  };
}

export interface WorkspaceResourceTracker {
  schemasCreatedByThisRun: Set<string>;
  rolesCreatedByThisRun: Set<string>;
  runnerGrantedRoles: Set<string>;
  trackingCompromised: boolean;
  trackingFailureReason?: string | undefined;
}

export function createWorkspaceResourceTracker(): WorkspaceResourceTracker {
  return {
    schemasCreatedByThisRun: new Set<string>(),
    rolesCreatedByThisRun: new Set<string>(),
    runnerGrantedRoles: new Set<string>(),
    trackingCompromised: false,
    trackingFailureReason: undefined,
  };
}

export interface WorkspaceClusterRecoveryInfo {
  requiresRecovery: boolean;
  reason: string;
  inventoryExhaustive: boolean;
  knownPendingSchemas: readonly string[];
  knownPendingRoles: readonly string[];
  knownPendingGrantedRoles: readonly string[];
  /** Alias for knownPendingSchemas for compatibility with previous callers */
  pendingSchemas: readonly string[];
  /** Alias for knownPendingRoles for compatibility with previous callers */
  pendingRoles: readonly string[];
  /** Alias for knownPendingGrantedRoles for compatibility with previous callers */
  pendingGrantedRoles: readonly string[];
  unverifiedResourcesPresent: boolean;
  recommendedSteps: readonly string[];
}

export function generateWorkspaceClusterRecoveryPlan(
  reason: string,
  tracker?: WorkspaceResourceTracker
): WorkspaceClusterRecoveryInfo {
  const inventoryExhaustive = tracker ? !tracker.trackingCompromised : false;
  const unverifiedResourcesPresent = tracker ? tracker.trackingCompromised : true;

  const knownPendingSchemas = tracker
    ? Array.from(tracker.schemasCreatedByThisRun).sort()
    : [];
  const knownPendingRoles = tracker
    ? Array.from(tracker.rolesCreatedByThisRun).sort()
    : [];
  const knownPendingGrantedRoles = tracker
    ? Array.from(tracker.runnerGrantedRoles).sort()
    : [];

  const inventoryQualifier = inventoryExhaustive
    ? "inventario acreditado completo"
    : "ADVERTENCIA: inventario no exhaustivo, pueden existir recursos adicionales sin registrar";

  const recommendedSteps: string[] = [
    "1. Verificar externamente la propiedad y aislamiento del clúster efímero antes de cualquier intervención manual o de infraestructura.",
    "2. Priorizar el descarte y reprovisionamiento controlado del clúster desechable (ej. recrear la base de pruebas efímera o reiniciar el directorio temporal verificado) cuando esté acreditada su naturaleza descartable.",
    "3. Si se requiere inspección de recursos conocidos en el clúster efímero acreditado, revisar los identificadores conocidos: " +
    `schemas=[${knownPendingSchemas.join(", ") || "ninguno"}], roles=[${knownPendingRoles.join(", ") || "ninguno"}] ` +
    `(${inventoryQualifier}).`,
    "4. No ejecutar terminación indiscriminada de conexiones ni sentencias destructivas automáticas sobre clústeres no acreditados.",
  ];

  return {
    requiresRecovery: true,
    reason,
    inventoryExhaustive,
    knownPendingSchemas,
    knownPendingRoles,
    knownPendingGrantedRoles,
    pendingSchemas: knownPendingSchemas,
    pendingRoles: knownPendingRoles,
    pendingGrantedRoles: knownPendingGrantedRoles,
    unverifiedResourcesPresent,
    recommendedSteps,
  };
}

export interface WorkspaceUnsafeExecutor {
  unsafe(query: string): Promise<unknown>;
}

export interface WorkspaceQueryExecutor {
  <T extends readonly (object | undefined)[] = Record<string, unknown>[]>(
    template: TemplateStringsArray,
    ...parameters: readonly unknown[]
  ): Promise<T>;
}

export interface RollbackOperationError {
  operation: "REVOKE" | "DROP SCHEMA" | "DROP OWNED" | "DROP ROLE";
  target: string;
  error: unknown;
  message: string;
}

export interface RollbackExecutionResult {
  success: boolean;
  attemptedCount: number;
  failureCount: number;
  errors: readonly RollbackOperationError[];
}

export async function rollbackWorkspaceResources(
  adminReserved: WorkspaceUnsafeExecutor,
  runnerRoleName: string,
  tracker: WorkspaceResourceTracker
): Promise<RollbackExecutionResult> {
  if (tracker.trackingCompromised) {
    throw new WorkspaceMigrationTestHarnessError(
      `Cannot execute rollback: resource tracking is compromised (${tracker.trackingFailureReason ?? "unknown reason"}). ` +
      `Destructive DROP operations are strictly forbidden when resource inventory is unverified. Cluster requires recovery.`,
      {
        requiresRecovery: true,
        pendingResources: {
          schemas: Array.from(tracker.schemasCreatedByThisRun),
          roles: Array.from(tracker.rolesCreatedByThisRun),
          grantedRoles: Array.from(tracker.runnerGrantedRoles),
        },
      }
    );
  }

  const errors: RollbackOperationError[] = [];
  let attemptedCount = 0;

  for (const roleName of tracker.runnerGrantedRoles) {
    attemptedCount++;
    try {
      await adminReserved.unsafe(`REVOKE "${roleName}" FROM "${runnerRoleName}"`);
    } catch (err) {
      errors.push({
        operation: "REVOKE",
        target: roleName,
        error: err,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  for (const schemaName of [
    "workspace_private",
    "hermes_control",
    "authorization",
  ]) {
    if (tracker.schemasCreatedByThisRun.has(schemaName)) {
      attemptedCount++;
      try {
        await adminReserved.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      } catch (err) {
        errors.push({
          operation: "DROP SCHEMA",
          target: schemaName,
          error: err,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const orderedRolesToDrop: WorkspaceTestRoleName[] = [
    "workspace_coordinator_login",
    "workspace_coordinator_runtime",
    "workspace_private_login",
    "workspace_private_runtime",
    "hermes_control_login",
    "hermes_control_runtime",
    "operator_authorization_runtime",
    "complaints_authorization_login",
    "complaints_authorization_runtime",
  ];

  for (const roleName of orderedRolesToDrop) {
    if (tracker.rolesCreatedByThisRun.has(roleName)) {
      attemptedCount++;
      try {
        await adminReserved.unsafe(`DROP OWNED BY "${roleName}"`);
      } catch (err) {
        errors.push({
          operation: "DROP OWNED",
          target: roleName,
          error: err,
          message: err instanceof Error ? err.message : String(err),
        });
      }

      attemptedCount++;
      try {
        await adminReserved.unsafe(`DROP ROLE IF EXISTS "${roleName}"`);
      } catch (err) {
        errors.push({
          operation: "DROP ROLE",
          target: roleName,
          error: err,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const success = errors.length === 0;

  if (!success) {
    const errorDetails = errors
      .map((e) => `[${e.operation} "${e.target}"]: ${e.message}`)
      .join("; ");
    throw new WorkspaceMigrationTestHarnessError(
      `Rollback execution failed with ${errors.length} error(s): ${errorDetails}`,
      {
        requiresRecovery: true,
        pendingResources: {
          schemas: Array.from(tracker.schemasCreatedByThisRun).sort(),
          roles: Array.from(tracker.rolesCreatedByThisRun).sort(),
          grantedRoles: Array.from(tracker.runnerGrantedRoles).sort(),
        },
      }
    );
  }

  return {
    success: true,
    attemptedCount,
    failureCount: 0,
    errors: [],
  };
}

interface CatalogNamespaceRow {
  readonly nspname: string;
}

function isValidNamespaceRow(row: unknown): row is CatalogNamespaceRow {
  if (typeof row !== "object" || row === null || !("nspname" in row)) {
    return false;
  }
  const nspname = (row as { readonly nspname: unknown }).nspname;
  return typeof nspname === "string" && nspname.trim().length > 0;
}

interface CatalogRoleRow {
  readonly rolname: string;
}

function isValidRoleRow(row: unknown): row is CatalogRoleRow {
  if (typeof row !== "object" || row === null || !("rolname" in row)) {
    return false;
  }
  const rolname = (row as { readonly rolname: unknown }).rolname;
  return typeof rolname === "string" && rolname.trim().length > 0;
}

export interface ResidualVerificationResult {
  clean: boolean;
  residualSchemas: readonly string[];
  residualRoles: readonly string[];
}

export async function verifyNoResidualManagedResources(
  adminExecutor: WorkspaceUnsafeExecutor,
  tracker: WorkspaceResourceTracker
): Promise<ResidualVerificationResult> {
  let schemaResult: unknown;
  try {
    schemaResult = await adminExecutor.unsafe(
      "SELECT nspname::text FROM pg_namespace WHERE nspname IN ('authorization', 'hermes_control', 'workspace_private')"
    );
  } catch (err) {
    throw new WorkspaceMigrationTestHarnessError(
      `Residual resource verification failed: pg_namespace query error: ${err instanceof Error ? err.message : String(err)}. ` +
      `Clean state cannot be verified. Cluster requires recovery.`,
      {
        cause: err,
        requiresRecovery: true,
        pendingResources: {
          schemas: Array.from(tracker.schemasCreatedByThisRun).sort(),
          roles: Array.from(tracker.rolesCreatedByThisRun).sort(),
          grantedRoles: Array.from(tracker.runnerGrantedRoles).sort(),
        },
      }
    );
  }

  if (!Array.isArray(schemaResult)) {
    throw new WorkspaceMigrationTestHarnessError(
      `Residual resource verification failed: pg_namespace query did not return a valid array. ` +
      `Received '${typeof schemaResult}'. Clean state cannot be verified. Cluster requires recovery.`,
      {
        requiresRecovery: true,
        pendingResources: {
          schemas: Array.from(tracker.schemasCreatedByThisRun).sort(),
          roles: Array.from(tracker.rolesCreatedByThisRun).sort(),
          grantedRoles: Array.from(tracker.runnerGrantedRoles).sort(),
        },
      }
    );
  }

  const existingSchemas = new Set<string>();
  for (const row of schemaResult) {
    if (!isValidNamespaceRow(row)) {
      throw new WorkspaceMigrationTestHarnessError(
        `Residual resource verification failed: invalid row structure in pg_namespace query result. ` +
        `Expected valid object with non-empty string property 'nspname'. Clean state cannot be verified. Cluster requires recovery.`,
        {
          requiresRecovery: true,
          pendingResources: {
            schemas: Array.from(tracker.schemasCreatedByThisRun).sort(),
            roles: Array.from(tracker.rolesCreatedByThisRun).sort(),
            grantedRoles: Array.from(tracker.runnerGrantedRoles).sort(),
          },
        }
      );
    }
    existingSchemas.add(row.nspname);
  }

  let roleResult: unknown;
  try {
    roleResult = await adminExecutor.unsafe(
      "SELECT rolname::text FROM pg_roles WHERE rolname IN (" +
      "'workspace_coordinator_runtime', 'workspace_coordinator_login', " +
      "'workspace_private_runtime', 'workspace_private_login', " +
      "'hermes_control_runtime', 'hermes_control_login', " +
      "'operator_authorization_runtime', 'complaints_authorization_runtime', " +
      "'complaints_authorization_login')"
    );
  } catch (err) {
    throw new WorkspaceMigrationTestHarnessError(
      `Residual resource verification failed: pg_roles query error: ${err instanceof Error ? err.message : String(err)}. ` +
      `Clean state cannot be verified. Cluster requires recovery.`,
      {
        cause: err,
        requiresRecovery: true,
        pendingResources: {
          schemas: Array.from(tracker.schemasCreatedByThisRun).sort(),
          roles: Array.from(tracker.rolesCreatedByThisRun).sort(),
          grantedRoles: Array.from(tracker.runnerGrantedRoles).sort(),
        },
      }
    );
  }

  if (!Array.isArray(roleResult)) {
    throw new WorkspaceMigrationTestHarnessError(
      `Residual resource verification failed: pg_roles query did not return a valid array. ` +
      `Received '${typeof roleResult}'. Clean state cannot be verified. Cluster requires recovery.`,
      {
        requiresRecovery: true,
        pendingResources: {
          schemas: Array.from(tracker.schemasCreatedByThisRun).sort(),
          roles: Array.from(tracker.rolesCreatedByThisRun).sort(),
          grantedRoles: Array.from(tracker.runnerGrantedRoles).sort(),
        },
      }
    );
  }

  const existingRoles = new Set<string>();
  for (const row of roleResult) {
    if (!isValidRoleRow(row)) {
      throw new WorkspaceMigrationTestHarnessError(
        `Residual resource verification failed: invalid row structure in pg_roles query result. ` +
        `Expected valid object with non-empty string property 'rolname'. Clean state cannot be verified. Cluster requires recovery.`,
        {
          requiresRecovery: true,
          pendingResources: {
            schemas: Array.from(tracker.schemasCreatedByThisRun).sort(),
            roles: Array.from(tracker.rolesCreatedByThisRun).sort(),
            grantedRoles: Array.from(tracker.runnerGrantedRoles).sort(),
          },
        }
      );
    }
    existingRoles.add(row.rolname);
  }

  // M2: Any managed resource present in PostgreSQL catalog is residual,
  // regardless of whether it is registered in the tracker.
  const residualSchemas = Array.from(existingSchemas).sort();
  const residualRoles = Array.from(existingRoles).sort();

  const clean = residualSchemas.length === 0 && residualRoles.length === 0;

  return {
    clean,
    residualSchemas,
    residualRoles,
  };
}

export type PostgresClientFactory = (
  url: string,
  options?: Parameters<typeof postgres>[1]
) => postgres.Sql;

export interface WorkspaceMigrationHarnessOptions {
  migrationFiles: readonly string[];
  rolesToGrant?: readonly WorkspaceTestRoleName[];
  env?: NodeJS.ProcessEnv;
  migrationsDir?: string;
  dockerContainerId?: string;
  dockerInspector?: DockerInspector;
  postgresFactory?: PostgresClientFactory;
}

export async function applyWorkspaceMigrationFiles(
  adminClient: WorkspaceUnsafeExecutor,
  migrationFiles: readonly string[],
  migrationsDir: string,
  preExistingSchemas: ReadonlySet<string>,
  preExistingRoles: ReadonlySet<string>,
  tracker: WorkspaceResourceTracker
): Promise<void> {
  for (const fileName of migrationFiles) {
    const sqlContent = readFileSync(join(migrationsDir, fileName), "utf8");

    let migrationError: unknown = null;
    try {
      await adminClient.unsafe(sqlContent);
    } catch (err) {
      migrationError = err;
    }

    try {
      const postSchemasResult = await adminClient.unsafe(
        "SELECT nspname FROM pg_namespace WHERE nspname IN ('authorization', 'hermes_control', 'workspace_private')"
      );
      if (!Array.isArray(postSchemasResult)) {
        throw new Error(
          `Post-migration pg_namespace query did not return a valid array (received ${typeof postSchemasResult})`
        );
      }
      for (const sRow of postSchemasResult) {
        const s = requireStringField(sRow, "nspname");
        if (!preExistingSchemas.has(s)) {
          tracker.schemasCreatedByThisRun.add(s);
        }
      }

      const postRolesResult = await adminClient.unsafe(
        "SELECT rolname FROM pg_roles WHERE rolname IN (" +
        "'workspace_coordinator_runtime', 'workspace_coordinator_login', " +
        "'workspace_private_runtime', 'workspace_private_login', " +
        "'hermes_control_runtime', 'hermes_control_login', " +
        "'operator_authorization_runtime', 'complaints_authorization_runtime', " +
        "'complaints_authorization_login')"
      );
      if (!Array.isArray(postRolesResult)) {
        throw new Error(
          `Post-migration pg_roles query did not return a valid array (received ${typeof postRolesResult})`
        );
      }
      for (const rRow of postRolesResult) {
        const name = requireStringField(rRow, "rolname");
        if (isManagedWorkspaceRole(name) && !preExistingRoles.has(name)) {
          tracker.rolesCreatedByThisRun.add(name);
        }
      }
    } catch (trackingErr) {
      // CORRECCIÓN 1 (SECURITY-C4):
      // 1. Interrumpir inmediatamente la ejecución.
      // 2. No ejecutar migraciones posteriores.
      // 3. No conceder nuevos permisos mediante GRANT.
      // 4. No crear el pool Runner.
      // 5. No invocar la función de prueba fn.
      // 6. Conservar el error original del seguimiento.
      tracker.trackingCompromised = true;
      tracker.trackingFailureReason =
        trackingErr instanceof Error ? trackingErr.message : String(trackingErr);

      const trackingFailureMessage =
        `Resource tracking query failed after migration '${fileName}': ${tracker.trackingFailureReason}. ` +
        `Cluster requires recovery; clean state cannot be verified and subsequent operations are aborted.`;

      if (migrationError) {
        throw new WorkspaceMigrationTestHarnessError(
          `Migration '${fileName}' failed, and subsequent resource tracking also failed.\n` +
          `[PRIMARY_ERROR]: ${migrationError instanceof Error ? migrationError.message : String(migrationError)}\n` +
          `[CLEANUP_ERROR]: ${trackingFailureMessage}`,
          {
            cause: migrationError,
            cleanupError: trackingErr,
            requiresRecovery: true,
            pendingResources: {
              schemas: Array.from(tracker.schemasCreatedByThisRun).sort(),
              roles: Array.from(tracker.rolesCreatedByThisRun).sort(),
              grantedRoles: Array.from(tracker.runnerGrantedRoles).sort(),
            },
          }
        );
      }

      throw new WorkspaceMigrationTestHarnessError(trackingFailureMessage, {
        cause: trackingErr,
        requiresRecovery: true,
        pendingResources: {
          schemas: Array.from(tracker.schemasCreatedByThisRun).sort(),
          roles: Array.from(tracker.rolesCreatedByThisRun).sort(),
          grantedRoles: Array.from(tracker.runnerGrantedRoles).sort(),
        },
      });
    }

    if (migrationError) {
      throw migrationError;
    }
  }
}

export async function withWorkspaceMigrationHarness<T>(
  options: WorkspaceMigrationHarnessOptions,
  fn: (adminSql: postgres.Sql, runnerSql: postgres.Sql) => Promise<T>
): Promise<T> {
  const env = options.env || process.env;
  const runnerUrl = validateTestDatabaseUrl(env);
  const adminUrl = validateAdminDatabaseUrl(env, runnerUrl);
  const runnerRoleName = runnerUrl.username;
  const nominalDb = runnerUrl.pathname.replace(/^\//, "").toLowerCase();

  // Acreditación temprana de topología Docker (si se configuró contenedor para la ejecución)
  const rawContainerId = options.dockerContainerId || env.WORKSPACE_MIGRATION_DOCKER_CONTAINER_ID;
  const dockerInspector = options.dockerInspector || defaultDockerInspector;
  let accreditedDocker: AccreditedDockerTopology | undefined;
  if (rawContainerId) {
    const expectedPort = adminUrl.port || "5432";
    accreditedDocker = accreditDockerContainerTopology(rawContainerId, expectedPort, dockerInspector);
  }

  const sqlFactory = options.postgresFactory || postgres;
  const acquiredLocks: string[] = [];
  const tracker = createWorkspaceResourceTracker();

  let adminRoot: postgres.Sql | null = null;
  let adminReserved: (postgres.Sql & { release(): void }) | null = null;
  let adminPid = 0;
  let runnerSql: postgres.Sql | null = null;
  let primaryError: unknown = null;
  const cleanupErrors: unknown[] = [];
  let migrationsStarted = false;
  let observedResidualSchemas: readonly string[] | undefined;
  let observedResidualRoles: readonly string[] | undefined;

  try {
    // H1: Preflight Runner credential & database verification before acquiring locks or mutations
    const preflightRunner = sqlFactory(runnerUrl.toString(), {
      max: 1,
      idle_timeout: 5,
      connect_timeout: 10,
    });
    let preflightIdentityError: unknown = undefined;
    try {
      await verifyEffectiveSessionIdentity(
        preflightRunner,
        runnerUrl.username,
        nominalDb,
        "Runner Preflight"
      );
    } catch (err) {
      preflightIdentityError = err;
    }

    let preflightEndError: unknown = undefined;
    try {
      await preflightRunner.end({ timeout: 5 });
    } catch (err) {
      preflightEndError = err;
    }

    // M1: Structured preservation of preflight errors
    if (preflightIdentityError !== undefined && preflightEndError !== undefined) {
      const identityMsg =
        preflightIdentityError instanceof Error
          ? preflightIdentityError.message
          : String(preflightIdentityError);
      const endMsg =
        preflightEndError instanceof Error
          ? preflightEndError.message
          : String(preflightEndError);

      throw new WorkspaceMigrationTestHarnessError(
        `[PRIMARY_ERROR]: Runner preflight identity verification failed: ${identityMsg}\n` +
        `[CLEANUP_ERROR]: Runner preflight connection close failed: ${endMsg}`,
        {
          cause: preflightIdentityError,
          cleanupError: preflightEndError,
          cleanupErrors: [preflightEndError],
          requiresRecovery: false,
        }
      );
    } else if (preflightIdentityError !== undefined) {
      if (preflightIdentityError instanceof WorkspaceMigrationTestHarnessError) {
        throw new WorkspaceMigrationTestHarnessError(preflightIdentityError.message, {
          cause: preflightIdentityError.cause ?? preflightIdentityError,
          requiresRecovery: false,
        });
      }
      throw new WorkspaceMigrationTestHarnessError(
        `Runner preflight identity verification failed: ${preflightIdentityError instanceof Error ? preflightIdentityError.message : String(preflightIdentityError)}`,
        {
          cause: preflightIdentityError,
          requiresRecovery: false,
        }
      );
    } else if (preflightEndError !== undefined) {
      throw new WorkspaceMigrationTestHarnessError(
        `Runner preflight connection close failed: ${preflightEndError instanceof Error ? preflightEndError.message : String(preflightEndError)}`,
        {
          cause: preflightEndError,
          cleanupError: preflightEndError,
          cleanupErrors: [preflightEndError],
          requiresRecovery: false,
        }
      );
    }

    adminRoot = sqlFactory(adminUrl.toString(), {
      max: 1,
      idle_timeout: 20,
      connect_timeout: 10,
    });

    // H2: Establish genuine single reserved physical connection for the admin session
    adminReserved = await adminRoot.reserve();

    // H1: Verify effective session user, current user, database and backend PID on SQL connection
    const adminSession = await verifyEffectiveSessionIdentity(
      adminReserved,
      adminUrl.username,
      nominalDb,
      "Admin"
    );
    adminPid = adminSession.backendPid;

    // 1. Concurrencia y Exclusividad: Adquirir locks canónicos de suite de forma serializada sobre la sesión reservada
    for (const lockKey of WORKSPACE_CANONICAL_LOCK_KEYS) {
      await adminReserved`
        SELECT pg_advisory_lock(
          hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
          hashtext(${lockKey})
        )
      `;
      acquiredLocks.push(lockKey);
    }

    // 2. Dentro de la exclusividad serializada: verificar la seguridad y características físicas del clúster
    await assertExclusiveDisposableCluster(
      adminReserved,
      runnerRoleName,
      undefined,
      accreditedDocker
    );

    // 3. Comprobación de seguridad Fail-Closed: recursos administrados preexistentes
    const preExistingManagedSchemas = (
      await adminReserved`
        SELECT nspname
        FROM pg_namespace
        WHERE nspname IN ('authorization', 'hermes_control', 'workspace_private')
      `
    ).map((r) => requireStringField(r, "nspname"));

    const preExistingManagedRoles = (
      await adminReserved`
        SELECT rolname
        FROM pg_roles
        WHERE rolname IN (
          'workspace_coordinator_runtime',
          'workspace_coordinator_login',
          'workspace_private_runtime',
          'workspace_private_login',
          'hermes_control_runtime',
          'hermes_control_login',
          'operator_authorization_runtime',
          'complaints_authorization_runtime',
          'complaints_authorization_login'
        )
      `
    ).map((r) => requireStringField(r, "rolname"));

    validatePreExistingManagedResources(
      preExistingManagedSchemas,
      preExistingManagedRoles
    );

    const preExistingSchemas = new Set(preExistingManagedSchemas);
    const preExistingRoles = new Set(preExistingManagedRoles);

    const migrationsDir =
      options.migrationsDir || join(process.cwd(), "database", "migrations");

    // 4. Verificación previa a migraciones destructivas
    if (rawContainerId && accreditedDocker) {
      const expectedPort = adminUrl.port || "5432";
      const preCheckDocker = accreditDockerContainerTopology(rawContainerId, expectedPort, dockerInspector);
      if (
        preCheckDocker.containerId !== accreditedDocker.containerId ||
        preCheckDocker.serverIp !== accreditedDocker.serverIp ||
        preCheckDocker.clientGateway !== accreditedDocker.clientGateway
      ) {
        throw new WorkspaceMigrationTestHarnessError(
          `Docker container topology changed between initial check and pre-migration verification. ` +
          `Initial: container=${accreditedDocker.containerId}, ip=${accreditedDocker.serverIp}. ` +
          `Current: container=${preCheckDocker.containerId}, ip=${preCheckDocker.serverIp}.`
        );
      }
    }

    await assertExclusiveDisposableCluster(
      adminReserved,
      runnerRoleName,
      undefined,
      accreditedDocker
    );

    // INICIO DE MUTACIONES
    migrationsStarted = true;

    await applyWorkspaceMigrationFiles(
      adminReserved,
      options.migrationFiles,
      migrationsDir,
      preExistingSchemas,
      preExistingRoles,
      tracker
    );

    // 5. Otorgar permisos al rol de ejecución Runner
    const rolesToGrant =
      options.rolesToGrant || [
        "workspace_coordinator_login",
        "workspace_coordinator_runtime",
        "workspace_private_login",
        "workspace_private_runtime",
        "hermes_control_login",
        "hermes_control_runtime",
      ];

    for (const roleName of rolesToGrant) {
      if (tracker.rolesCreatedByThisRun.has(roleName)) {
        await adminReserved.unsafe(
          `GRANT "${roleName}" TO "${runnerRoleName}" WITH INHERIT FALSE, SET TRUE, ADMIN FALSE`
        );
        tracker.runnerGrantedRoles.add(roleName);
      }
    }

    const runnerPoolMax = 10;
    runnerSql = sqlFactory(runnerUrl.toString(), {
      max: runnerPoolMax,
      idle_timeout: 0,
      connect_timeout: 10,
    });

    // H1: Verify effective identity on every physical connection in the runner pool
    const reservedRunnerConnections = await Promise.all(
      Array.from({ length: runnerPoolMax }, () => runnerSql!.reserve())
    );

    try {
      for (const conn of reservedRunnerConnections) {
        await verifyEffectiveSessionIdentity(
          conn,
          runnerUrl.username,
          nominalDb,
          "Runner Pool Connection"
        );
      }
    } finally {
      for (const conn of reservedRunnerConnections) {
        conn.release();
      }
    }

    return await fn(adminReserved, runnerSql);
  } catch (err) {
    primaryError = err;
    throw err;
  } finally {
    // 6. En la fase de limpieza y desmontaje (teardown):
    if (runnerSql) {
      try {
        await runnerSql.end({ timeout: 5 });
      } catch (err) {
        cleanupErrors.push(err);
      }
    }

    if (adminReserved) {
      const hasMutatedResources =
        migrationsStarted ||
        tracker.schemasCreatedByThisRun.size > 0 ||
        tracker.rolesCreatedByThisRun.size > 0 ||
        tracker.runnerGrantedRoles.size > 0 ||
        tracker.trackingCompromised;

      if (hasMutatedResources) {
        let exclusivityLost = false;
        let exclusivityError: unknown = null;

        // H2: Verify admin session continuity and advisory locks ownership before destructive rollback
        const continuity = await verifyAdminSessionContinuity(
          adminReserved,
          adminPid,
          adminUrl.username,
          nominalDb,
          acquiredLocks
        );

        if (!continuity.continuous) {
          exclusivityLost = true;
          exclusivityError = new WorkspaceMigrationTestHarnessError(
            `Admin session continuity check failed: ${continuity.reason || "unknown session failure"}. ` +
            `Exclusivity compromised; advisory lock continuity lost. Destructive rollback forbidden.`,
            {
              requiresRecovery: true,
              pendingResources: {
                schemas: Array.from(tracker.schemasCreatedByThisRun).sort(),
                roles: Array.from(tracker.rolesCreatedByThisRun).sort(),
                grantedRoles: Array.from(tracker.runnerGrantedRoles).sort(),
              },
            }
          );
        } else {
          try {
            await assertExclusiveDisposableCluster(
              adminReserved,
              runnerRoleName,
              undefined,
              accreditedDocker
            );
          } catch (err) {
            exclusivityLost = true;
            exclusivityError = err;
          }
        }

        if (exclusivityLost) {
          const recoveryInfo = generateWorkspaceClusterRecoveryPlan(
            exclusivityError instanceof Error
              ? exclusivityError.message
              : String(exclusivityError),
            tracker
          );

          const abortError = new WorkspaceMigrationTestHarnessError(
            `Cluster requires recovery: exclusivity was lost during execution or teardown. ` +
            `Destructive rollback was aborted to protect external resources. ` +
            `Known pending uncleaned resources: schemas=[${recoveryInfo.knownPendingSchemas.join(", ")}], ` +
            `roles=[${recoveryInfo.knownPendingRoles.join(", ")}], grantedRoles=[${recoveryInfo.knownPendingGrantedRoles.join(", ")}]. ` +
            `Underlying cause: ${recoveryInfo.reason}`,
            {
              cause: exclusivityError,
              requiresRecovery: true,
              pendingResources: {
                schemas: recoveryInfo.knownPendingSchemas,
                roles: recoveryInfo.knownPendingRoles,
                grantedRoles: recoveryInfo.knownPendingGrantedRoles,
              },
            }
          );
          cleanupErrors.push(abortError);
        } else if (tracker.trackingCompromised) {
          const recoveryInfo = generateWorkspaceClusterRecoveryPlan(
            `Resource tracking was compromised: ${tracker.trackingFailureReason || "catalog introspection failure"}`,
            tracker
          );

          const trackingAbortError = new WorkspaceMigrationTestHarnessError(
            `Cluster requires recovery: resource tracking was compromised during migration application. ` +
            `Clean state cannot be verified. Destructive rollback was prohibited to avoid partial or unowned resource manipulation. ` +
            `Known recorded resources (non-exhaustive inventory): schemas=[${recoveryInfo.knownPendingSchemas.join(", ")}], ` +
            `roles=[${recoveryInfo.knownPendingRoles.join(", ")}]. Underlying reason: ${recoveryInfo.reason}`,
            {
              requiresRecovery: true,
              pendingResources: {
                schemas: recoveryInfo.knownPendingSchemas,
                roles: recoveryInfo.knownPendingRoles,
                grantedRoles: recoveryInfo.knownPendingGrantedRoles,
              },
            }
          );
          cleanupErrors.push(trackingAbortError);
        } else {
          try {
            await rollbackWorkspaceResources(
              adminReserved,
              runnerRoleName,
              tracker
            );

            // M2: Complete residual verification
            const residualResult = await verifyNoResidualManagedResources(
              adminReserved,
              tracker
            );

            if (!residualResult.clean) {
              observedResidualSchemas = residualResult.residualSchemas;
              observedResidualRoles = residualResult.residualRoles;

              const residualRecovery = generateWorkspaceClusterRecoveryPlan(
                `Residual managed resources detected after rollback: ` +
                `schemas=[${residualResult.residualSchemas.join(", ")}], roles=[${residualResult.residualRoles.join(", ")}]`,
                tracker
              );

              const residualError = new WorkspaceMigrationTestHarnessError(
                `Cluster requires recovery: residual managed resources detected after rollback: ` +
                `schemas=[${residualResult.residualSchemas.join(", ")}], roles=[${residualResult.residualRoles.join(", ")}].`,
                {
                  requiresRecovery: true,
                  pendingResources: {
                    schemas: residualRecovery.knownPendingSchemas,
                    roles: residualRecovery.knownPendingRoles,
                    grantedRoles: residualRecovery.knownPendingGrantedRoles,
                  },
                }
              );
              cleanupErrors.push(residualError);
            }
          } catch (err) {
            cleanupErrors.push(err);
          }
        }
      }

      // H2: Release advisory locks in reverse order and explicitly verify result
      for (const lockKey of acquiredLocks.slice().reverse()) {
        try {
          const unlockRows = await adminReserved`
            SELECT pg_advisory_unlock(
              hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
              hashtext(${lockKey})
            ) AS unlocked
          `;
          const unlocked = unlockRows[0]?.["unlocked"];
          if (unlocked !== true) {
            cleanupErrors.push(
              new WorkspaceMigrationTestHarnessError(
                `Failed to release advisory lock '${lockKey}': pg_advisory_unlock returned false (lock was not held by session).`
              )
            );
          }
        } catch (err) {
          cleanupErrors.push(
            new WorkspaceMigrationTestHarnessError(
              `Failed to release advisory lock '${lockKey}': ${err instanceof Error ? err.message : String(err)}`,
              { cause: err }
            )
          );
        }
      }

      // H2: Release connection reservation
      try {
        adminReserved.release();
      } catch (err) {
        cleanupErrors.push(err);
      }
    }

    // Close root admin pool
    if (adminRoot) {
      try {
        await adminRoot.end({ timeout: 5 });
      } catch (err) {
        cleanupErrors.push(err);
      }
    }

    // M1: Structured preservation, priority and accumulation of cleanup errors
    const hasObservedResiduals =
      (observedResidualSchemas && observedResidualSchemas.length > 0) ||
      (observedResidualRoles && observedResidualRoles.length > 0);

    const hasMutatedResources =
      migrationsStarted ||
      tracker.schemasCreatedByThisRun.size > 0 ||
      tracker.rolesCreatedByThisRun.size > 0 ||
      tracker.runnerGrantedRoles.size > 0 ||
      tracker.trackingCompromised ||
      Boolean(hasObservedResiduals);

    const anyRequiresRecovery = cleanupErrors.some(
      (e) => e instanceof WorkspaceMigrationTestHarnessError && e.requiresRecovery === true
    );
    const overallRequiresRecovery = hasMutatedResources && (anyRequiresRecovery || cleanupErrors.length > 0);

    const allPendingSchemas = Array.from(
      new Set([
        ...tracker.schemasCreatedByThisRun,
        ...(observedResidualSchemas || []),
      ])
    ).sort();

    const allPendingRoles = Array.from(
      new Set([
        ...tracker.rolesCreatedByThisRun,
        ...(observedResidualRoles || []),
      ])
    ).sort();

    const pendingReport: PendingResourcesReport | undefined = hasMutatedResources
      ? {
        schemas: allPendingSchemas,
        roles: allPendingRoles,
        grantedRoles: Array.from(tracker.runnerGrantedRoles).sort(),
        observedResidualSchemas: observedResidualSchemas ? Array.from(observedResidualSchemas).sort() : undefined,
        observedResidualRoles: observedResidualRoles ? Array.from(observedResidualRoles).sort() : undefined,
      }
      : undefined;

    const criticalCleanupError: unknown =
      cleanupErrors.find(
        (e) => e instanceof WorkspaceMigrationTestHarnessError && e.requiresRecovery === true
      ) ||
      cleanupErrors.find(
        (e) => e instanceof WorkspaceMigrationTestHarnessError
      ) ||
      (cleanupErrors.length > 0 ? cleanupErrors[0] : undefined);

    if (primaryError && cleanupErrors.length > 0) {
      const primaryMsg =
        primaryError instanceof Error ? primaryError.message : String(primaryError);

      let cleanupDetails: string;
      if (cleanupErrors.length === 1) {
        const e = cleanupErrors[0];
        cleanupDetails = e instanceof Error ? e.message : String(e);
      } else {
        cleanupDetails = cleanupErrors
          .map((e, idx) => `  [#${idx + 1}]: ${e instanceof Error ? e.message : String(e)}`)
          .join("\n");
      }

      throw new WorkspaceMigrationTestHarnessError(
        `[PRIMARY_ERROR]: ${primaryMsg}\n[CLEANUP_ERROR]: ${cleanupDetails}`,
        {
          cause: primaryError,
          cleanupError: criticalCleanupError,
          cleanupErrors: cleanupErrors,
          requiresRecovery: overallRequiresRecovery,
          pendingResources: pendingReport,
        }
      );
    }

    if (primaryError) {
      throw primaryError;
    }

    if (cleanupErrors.length === 1) {
      const singleErr = cleanupErrors[0];
      const mergedRequiresRecovery =
        overallRequiresRecovery ||
        (singleErr instanceof WorkspaceMigrationTestHarnessError && singleErr.requiresRecovery === true);
      const mergedPendingResources =
        pendingReport ||
        (singleErr instanceof WorkspaceMigrationTestHarnessError ? singleErr.pendingResources : undefined);

      if (singleErr instanceof WorkspaceMigrationTestHarnessError) {
        if (
          singleErr.requiresRecovery === mergedRequiresRecovery &&
          singleErr.pendingResources === mergedPendingResources &&
          singleErr.cleanupErrors !== undefined
        ) {
          throw singleErr;
        }
        throw new WorkspaceMigrationTestHarnessError(singleErr.message, {
          cause: singleErr.cause ?? singleErr,
          cleanupError: singleErr,
          cleanupErrors,
          requiresRecovery: mergedRequiresRecovery,
          pendingResources: mergedPendingResources,
        });
      }

      throw new WorkspaceMigrationTestHarnessError(
        singleErr instanceof Error ? singleErr.message : String(singleErr),
        {
          cause: singleErr,
          cleanupError: singleErr,
          cleanupErrors,
          requiresRecovery: mergedRequiresRecovery,
          pendingResources: mergedPendingResources,
        }
      );
    }

    if (cleanupErrors.length > 1) {
      const cleanupDetails = cleanupErrors
        .map((e, idx) => `  [#${idx + 1}]: ${e instanceof Error ? e.message : String(e)}`)
        .join("\n");
      throw new WorkspaceMigrationTestHarnessError(
        `Workspace migration harness encountered ${cleanupErrors.length} cleanup error(s):\n${cleanupDetails}`,
        {
          cause: criticalCleanupError,
          cleanupError: criticalCleanupError,
          cleanupErrors,
          requiresRecovery: overallRequiresRecovery,
          pendingResources: pendingReport,
        }
      );
    }
  }
}

export async function withAppliedWorkspaceConversationMigrations<T>(
  fn: (adminSql: postgres.Sql, runnerSql: postgres.Sql) => Promise<T>,
  options?: Partial<WorkspaceMigrationHarnessOptions>
): Promise<T> {
  return withWorkspaceMigrationHarness(
    {
      migrationFiles: WORKSPACE_CONVERSATION_MIGRATION_CHAIN_FILES,
      rolesToGrant: [
        "workspace_coordinator_login",
        "workspace_coordinator_runtime",
        "workspace_private_login",
        "workspace_private_runtime",
        "hermes_control_login",
        "hermes_control_runtime",
      ],
      ...options,
    },
    fn
  );
}

export async function withAppliedWorkspaceProjectMigrations<T>(
  fn: (adminSql: postgres.Sql, runnerSql: postgres.Sql) => Promise<T>,
  options?: Partial<WorkspaceMigrationHarnessOptions>
): Promise<T> {
  return withWorkspaceMigrationHarness(
    {
      migrationFiles: WORKSPACE_PROJECT_MIGRATION_CHAIN_FILES,
      rolesToGrant: [
        "workspace_coordinator_runtime",
        "workspace_private_runtime",
        "hermes_control_runtime",
      ],
      ...options,
    },
    fn
  );
}
