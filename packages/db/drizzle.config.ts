import { defineConfig } from "drizzle-kit";

// Migrations are generated from src/schema.ts and applied by `pnpm db:migrate`.
export default defineConfig({
  schema: "./src/schema.ts",
  out: "./drizzle",
  dialect: "sqlite",
});
