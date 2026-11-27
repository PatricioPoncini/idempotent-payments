import js from "@eslint/js";
import tseslint from "typescript-eslint";

const layer = (files, patterns, message) => ({
  files,
  rules: {
    "no-restricted-imports": ["error", { patterns: [{ group: patterns, message }] }],
  },
});

export default tseslint.config(
  { ignores: ["node_modules", "dist"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["public/**/*.js"],
    languageOptions: { globals: { document: "readonly", window: "readonly", fetch: "readonly", crypto: "readonly", performance: "readonly", Option: "readonly", setTimeout: "readonly", clearTimeout: "readonly", setInterval: "readonly", localStorage: "readonly" } },
  },
  {
    rules: {
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  layer(
    ["src/domain/**/*.ts"],
    ["**/application/**", "**/infrastructure/**", "**/http/**", "**/idempotency/**", "**/config/**", "hono", "hono/*", "@hono/*", "postgres", "ioredis", "zod"],
    "The domain layer must not depend on other layers or frameworks.",
  ),
  layer(
    ["src/application/**/*.ts"],
    ["**/infrastructure/**", "**/http/**", "**/container*", "hono", "hono/*", "@hono/*", "postgres", "ioredis"],
    "The application layer only talks to the outside world through its ports.",
  ),
  layer(
    ["src/infrastructure/**/*.ts"],
    ["**/http/**", "**/container*", "hono", "hono/*", "@hono/*"],
    "Infrastructure adapters must not depend on the HTTP layer.",
  ),
);
