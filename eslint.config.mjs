import security from "eslint-plugin-security";
import tseslint from "typescript-eslint";
export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/*.tsbuildinfo", "package-lock.json"] },
  ...tseslint.configs.recommended,
  {
    plugins: { security },
    rules: {
      "@typescript-eslint/consistent-type-imports": ["warn", { fixStyle: "inline-type-imports" }],
      "no-console": "off",
    },
  },
  {
    files: [
      "packages/storage/src/backup.ts",
      "scripts/policy.ts",
      "scripts/live-run-artifacts.ts",
      "scripts/release-assets.ts",
      "scripts/plan-status.ts",
      "scripts/retrieval/run.ts",
      "scripts/retrieval-baseline.ts",
    ],
    rules: {
      "security/detect-non-literal-fs-filename": "error",
    },
  },
);
