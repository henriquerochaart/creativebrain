import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // The database tests share one disposable Postgres and each starts by emptying it: one file at a time.
    fileParallelism: !process.env.TEST_DATABASE_URL,
  },
  resolve: {
    alias: { "@": path.resolve(process.cwd(), "src") },
  },
});
