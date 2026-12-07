import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettierConfig from "eslint-config-prettier";
import vitest from "@vitest/eslint-plugin";
import sonarjs from "eslint-plugin-sonarjs";
import testingLibrary from "eslint-plugin-testing-library";

// Le regole SonarJS che giravano su SonarCloud, ora in locale (SonarCloud
// non c'è più). Il perimetro ricalca quello che aveva lo scan, solo `src/`:
// `scripts/` e i file di config restano fuori.
// Le 18 regole `aws-*` controllano stack AWS CDK che qui non esistono, e una
// da sola costava 7,6 s di lint.
const SONAR_TEST_RULE =
  /assert|test|no-skipped|no-exclusive|no-fixed-wait|stable-tests|vitest-mock|testing-library/;
const sonarRecommended = sonarjs.configs.recommended.rules;
const sonarProdRules = Object.fromEntries(
  Object.entries(sonarRecommended).map(([rule, level]) => [
    rule,
    rule.startsWith("sonarjs/aws-") ? "off" : level,
  ]),
);
// Sui test solo le regole pensate per i test (asserzioni, titoli duplicati,
// test saltati): le altre, applicate a fixture e mock, segnalano IP e
// password finte e confronti esatti tra float voluti.
const sonarTestRules = Object.fromEntries(
  Object.entries(sonarRecommended).filter(([rule]) =>
    SONAR_TEST_RULE.test(rule.slice("sonarjs/".length)),
  ),
);
const TEST_FILES = ["**/*.test.{ts,tsx}", "tests/**/*.{ts,tsx}"];

// Regole di progetto che vivevano come prosa nelle skill. Ognuna aveva zero
// violazioni quando è stata accesa: il messaggio è la documentazione.
const STORAGE_MESSAGE =
  "Usa safeLocalStorage/safeSessionStorage da @/lib/safe-storage: in webview e navigazione privata anche leggere la property lancia SecurityError.";
const PROD_SYNTAX = [
  {
    selector: "Literal[value=/^x-real-ip$/i]",
    message:
      "Solo CF-Connecting-IP è fidato: leggi l'IP con getClientIp() (src/lib/get-client-ip.ts).",
  },
  {
    selector:
      "ImportSpecifier[imported.name='forwardRef'], MemberExpression[object.name='React'][property.name='forwardRef']",
    message: "React 19: ref è una prop normale, niente forwardRef.",
  },
  {
    selector: "NewExpression[callee.name='QueryClient']",
    message:
      "Un solo QueryClient, quello di src/components/providers.tsx: un secondo perde la cache condivisa.",
  },
];
const ROUTE_SYNTAX = [
  ...PROD_SYNTAX,
  {
    selector:
      "CallExpression[arguments.length=0][callee.property.name='json'][callee.object.name=/^req(uest)?$/]",
    message:
      "Body senza tetto: usa readJsonWithLimit(req, maxBytes) da @/lib/request-utils e rispondi 413 prima di JSON.parse.",
  },
];
const PROD_IMPORTS = {
  patterns: [
    {
      group: ["drizzle-orm/*/migrator"],
      message:
        "Le migrazioni hanno un solo owner, scripts/migrate.ts: il migrator nativo traccia in un'altra tabella e su un DB esistente crasha al boot.",
    },
  ],
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Explicitly set react.version to avoid auto-detection overhead on every lint run.
    settings: {
      react: { version: "19" },
    },
    rules: {
      // Honor the `_` prefix convention for intentionally unused variables/args.
      // Required when an interface or signature forces a parameter name (e.g.
      // route handlers `GET(_req)`, mock client `submitSale(_payload)`).
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: TEST_FILES,
    plugins: { sonarjs },
    rules: {
      ...sonarProdRules,
      "no-restricted-imports": ["error", PROD_IMPORTS],
      "no-restricted-syntax": ["error", ...PROD_SYNTAX],
    },
  },
  {
    files: ["src/app/**/route.ts"],
    ignores: TEST_FILES,
    rules: { "no-restricted-syntax": ["error", ...ROUTE_SYNTAX] },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: [...TEST_FILES, "src/lib/safe-storage.ts"],
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "localStorage", message: STORAGE_MESSAGE },
        { name: "sessionStorage", message: STORAGE_MESSAGE },
      ],
      "no-restricted-properties": [
        "error",
        { property: "localStorage", message: STORAGE_MESSAGE },
        { property: "sessionStorage", message: STORAGE_MESSAGE },
      ],
    },
  },
  {
    // Un `it()` senza `expect()` passa `npm run test`: Vitest lo conta come
    // verde. Le altre due trappole storiche (mock di classi con arrow,
    // variabili senza prefisso `mock` nei factory `vi.mock`) fanno già
    // fallire il test run con un errore esplicito — `TypeError: X is not a
    // constructor` e il messaggio di hoisting di Vitest. Misurato, non
    // dedotto (PR #904).
    files: TEST_FILES,
    plugins: { vitest, sonarjs, "testing-library": testingLibrary },
    rules: {
      "vitest/expect-expect": "error",
      ...sonarTestRules,
      "testing-library/no-unnecessary-act": ["error", { isStrict: true }],
      // `testing-library/no-wait-for-side-effects` crasha con ESLint 10
      // ("Fix objects must not be overlapped") proprio sul caso che deve
      // segnalare: lo sostituisce questo selettore.
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.name='waitFor'] CallExpression[callee.object.name=/^(fireEvent|userEvent|user)$/]",
          message:
            "Dentro waitFor solo asserzioni: la callback si ripete a ogni retry e l'evento parte più volte. Aspetta lo stato, poi agisci fuori.",
        },
      ],
    },
  },
  prettierConfig,
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Service worker generato da `serwist build` (bundle esbuild minificato +
    // precache manifest). Prima della PR #790 non veniva mai emesso, quindi
    // non era mai presente nel working tree e nessuno se n'era accorto.
    "public/sw.js",
    // Progetti nativi generati da `cap add` e asset copiati da `cap sync`
    // (native-bridge.js): non sono codice nostro.
    "mobile/ios/**",
    "mobile/android/**",
    "public/sw.js.map",
    // Copia vendorizzata di cloudflare/security-audit-skill (MIT): i validator
    // .cjs restano identici all'upstream, vedi UPSTREAM.md nella directory.
    ".claude/skills/security-audit/**",
  ]),
]);

export default eslintConfig;
