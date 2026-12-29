import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

/**
 * Governance & architecture ESLint rules for Reseed (AGENTS.md):
 * - Wrap `@stellar/stellar-sdk` behind `packages/stellar`; no SDK imports outside it.
 * - RPC only: disallow Horizon dependencies and Horizon endpoints.
 * - Never depend on RPC JSON views (`xdrFormat: "json"`).
 */
export default defineConfig(
  {
    // Standalone tooling scripts (e.g. scripts/check-docs-drift.mjs) run
    // outside the TypeScript projects; they are covered by their own tests.
    // Release and review tools write generated files under the root artifacts directory.
    ignores: ["**/dist/**", "**/node_modules/**", "**/coverage/**", "artifacts/**", "scripts/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["eslint.config.mjs"],
          defaultProject: "tsconfig.test.json",
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@stellar/stellar-sdk", "@stellar/stellar-sdk/*"],
              message:
                "AGENTS.md: `@stellar/stellar-sdk` may only be imported inside `packages/stellar`.",
            },
            {
              group: ["*horizon*", "*Horizon*"],
              message: "AGENTS.md: Horizon dependencies are forbidden; use Stellar RPC only.",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "ImportSpecifier[imported.name='Horizon'], MemberExpression[property.name='Horizon'], NewExpression[callee.property.name='Server'][callee.object.name='Horizon']",
          message: "AGENTS.md: Horizon SDK usage is forbidden; use Stellar RPC only.",
        },
        {
          selector: "Literal[value=/horizon(?:-testnet|-futurenet)?\\.stellar\\.org/i]",
          message: "AGENTS.md: Horizon URLs are forbidden; use Stellar RPC endpoints only.",
        },
        {
          selector: "Property[key.name='xdrFormat'][value.value='json']",
          message: "AGENTS.md: Never depend on RPC JSON views; decode base64 XDR via the SDK.",
        },
      ],
    },
  },
  {
    files: ["packages/stellar/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@stellar/stellar-sdk",
              importNames: ["Horizon"],
              message: "AGENTS.md: Horizon SDK usage is forbidden; use Stellar RPC only.",
            },
          ],
          patterns: [
            {
              group: ["@stellar/stellar-sdk/*horizon*", "*horizon*"],
              message: "AGENTS.md: Horizon dependencies are forbidden; use Stellar RPC only.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["test/**/*.ts", "packages/*/test/**/*.ts", "apps/*/test/**/*.ts", "vitest.config.ts", "vitest.e2e.config.ts"],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: ["./tsconfig.test.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ["script.js"],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: ["./tsconfig.site.json"],
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { document: "readonly", Element: "readonly" },
    },
  },
  {
    files: [".github/actions/**/*.mjs", "examples/integrations/**/*.mjs"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      parserOptions: { projectService: false, project: false },
      globals: { process: "readonly", console: "readonly", URL: "readonly" },
    },
  },
  {
    files: ["test/**/*.ts"],
    rules: {
      "no-restricted-syntax": "off",
    },
  },
);
