import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "database/evidence-ledger/schema.ts",
  out: "database/evidence-ledger/migrations",
  dialect: "postgresql",
});
