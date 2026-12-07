import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Moduli che un Client Component non deve importare (gli `import type` sono
 * cancellati dal compilatore e restano ammessi):
 *
 * - `@/db` e `document-lines`: portano il driver `postgres` nel bundle del
 *   browser. La matematica degli importi pura sta in `receipt-totals.ts`.
 * - `marketing-to-app-href`: `appHref()` legge `APP_HOSTNAME`, che nel bundle
 *   client non esiste; l'href giusto emesso in SSR viene sostituito in
 *   hydration con quello di produzione. Si calcola nel Server Component padre
 *   e si passa come prop.
 */
const SRC_DIR = path.resolve(import.meta.dirname, "..");

const SERVER_ONLY = [
  { module: /^@\/db(\/.*)?$/, why: "porta il driver postgres nel browser" },
  {
    module: /^@\/lib\/receipts\/document-lines$/,
    why: "importa getDb(): usa @/lib/receipts/receipt-totals",
  },
  {
    module: /^@\/lib\/marketing-to-app-href$/,
    why: "appHref() va calcolato nel Server Component padre e passato come prop",
  },
];

const USE_CLIENT =
  /^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*["']use client["']/;
const VALUE_IMPORT = /^import\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gm;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) {
      return [];
    }
    return [full];
  });
}

function violations(code: string): string[] {
  if (!USE_CLIENT.test(code)) return [];
  return [...code.matchAll(VALUE_IMPORT)].flatMap(([, specifier]) =>
    SERVER_ONLY.filter(({ module }) => module.test(specifier)).map(
      ({ why }) => `${specifier} (${why})`,
    ),
  );
}

describe("confine client/server", () => {
  it("riconosce un import di valore in un file 'use client'", () => {
    expect(
      violations('"use client";\nimport { getDb } from "@/db";\n'),
    ).toHaveLength(1);
    expect(
      violations(
        '"use client";\nimport { appHref } from "@/lib/marketing-to-app-href";\n',
      ),
    ).toHaveLength(1);
  });

  it("ammette import type e i file server", () => {
    expect(
      violations('"use client";\nimport type { Db } from "@/db";\n'),
    ).toEqual([]);
    expect(violations('import { getDb } from "@/db";\n')).toEqual([]);
  });

  it("nessun Client Component importa moduli server-only", () => {
    const found = sourceFiles(SRC_DIR).flatMap((file) =>
      violations(readFileSync(file, "utf-8")).map(
        (v) => `${path.relative(SRC_DIR, file)}: ${v}`,
      ),
    );
    expect(found).toEqual([]);
  });
});
