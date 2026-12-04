import path from "node:path";
import eslint from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["**/dist/", ".deploy/", "packages/db/drizzle/"]),
  eslint.configs.recommended,
  {
    // Core Web Vitals includes React Hooks' compiler diagnostics.
    basePath: "apps/web",
    extends: [nextVitals],
    settings: { next: { rootDir: path.join(import.meta.dirname, "apps/web") } },
  },
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
    },
  },
);
