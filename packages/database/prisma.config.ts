import { config } from "dotenv";
import path from "node:path";
import { defineConfig } from "prisma/config";
config({ path: path.resolve(import.meta.dirname, "../../.env"), quiet: true });
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env.DATABASE_URL ?? "postgresql://muj:muj@localhost:5432/muj" },
});
