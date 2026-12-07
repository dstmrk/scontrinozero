import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Il lordo di riga (`prezzo × quantità`, in centesimi) si calcola in
 * `receipt-totals.ts` e in nessun altro posto: una copia della formula che
 * dimentica un campo della riga (lo sconto, v1.7.4) compila e sbaglia il
 * totale stampato o trasmesso all'AdE.
 *
 * Le copie elencate in `KNOWN_COPIES` esistono oggi, ognuna col motivo; quelle
 * della issue #1206 vanno tolte. Una voce che non trova più la sua copia fa
 * fallire il test, così chi la toglie dal codice la toglie anche da qui.
 */
const SRC_DIR = path.resolve(import.meta.dirname, "..", "..");

const CANONICAL = path.join("lib", "receipts", "receipt-totals.ts");

const KNOWN_COPIES: Readonly<Record<string, string>> = {
  [path.join("lib", "ade", "mapper.ts")]: "issue #1206",
  [path.join("lib", "receipts", "receipt-schema.ts")]: "issue #1206",
  [path.join("components", "cassa", "cart-line-item.tsx")]: "issue #1206",
  [path.join("server", "analytics-helpers.ts")]: "issue #1206",
  [path.join("lib", "services", "receipt-service.ts")]:
    "legacyFloatCents: replica voluta del totale pre-PR #702, serve alla recovery",
};

const PRICE = /\b\w*(?:price|Price)\w*\b/;
const QUANTITY = /\b(?:qty|quantity|\w*Quantity)\b/;
const TIMES_100 = /\*\s*100\b/;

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

function stripComments(code: string): string {
  return code.replaceAll(/\/\*[\s\S]*?\*\//g, "").replaceAll(/\/\/.*$/gm, "");
}

/** Argomenti di ogni `Math.round(…)`, con le parentesi bilanciate. */
function mathRoundArguments(code: string): string[] {
  const args: string[] = [];
  let from = code.indexOf("Math.round(");
  while (from !== -1) {
    const open = from + "Math.round".length;
    let depth = 0;
    let end = open;
    for (; end < code.length; end++) {
      if (code[end] === "(") depth++;
      if (code[end] === ")" && --depth === 0) break;
    }
    args.push(code.slice(open + 1, end));
    from = code.indexOf("Math.round(", open);
  }
  return args;
}

function hasLineGrossFormula(code: string): boolean {
  return mathRoundArguments(stripComments(code)).some(
    (arg) => PRICE.test(arg) && QUANTITY.test(arg) && TIMES_100.test(arg),
  );
}

describe("formula del lordo di riga", () => {
  it("riconosce la formula, anche su più righe e a fattori invertiti", () => {
    expect(hasLineGrossFormula("Math.round(price * qty * 100)")).toBe(true);
    expect(
      hasLineGrossFormula(
        "Math.round(\n  line.grossUnitPrice * line.quantity * 100,\n)",
      ),
    ).toBe(true);
    expect(hasLineGrossFormula("Math.round(qty * unitPrice * 100)")).toBe(true);
  });

  it("ignora commenti e arrotondamenti che non sono il lordo di riga", () => {
    expect(hasLineGrossFormula("// Math.round(price * qty * 100)")).toBe(false);
    expect(hasLineGrossFormula("Math.round(l.grossUnitPrice * 100)")).toBe(
      false,
    );
    expect(hasLineGrossFormula("Math.round(Number(line.quantity) * 100)")).toBe(
      false,
    );
  });

  it("vive solo in receipt-totals.ts, più le copie note da togliere", () => {
    const offenders = sourceFiles(SRC_DIR)
      .map((file) => path.relative(SRC_DIR, file))
      .filter((file) => file !== CANONICAL && !(file in KNOWN_COPIES))
      .filter((file) =>
        hasLineGrossFormula(readFileSync(path.join(SRC_DIR, file), "utf-8")),
      );
    expect(
      offenders,
      "Usa le funzioni di src/lib/receipts/receipt-totals.ts invece di riscrivere prezzo × quantità × 100",
    ).toEqual([]);
  });

  it("ogni copia nota esiste ancora: tolta dal codice, va tolta dalla lista", () => {
    const gone = Object.keys(KNOWN_COPIES).filter(
      (file) =>
        !hasLineGrossFormula(readFileSync(path.join(SRC_DIR, file), "utf-8")),
    );
    expect(gone, "Rimuovi queste voci da KNOWN_COPIES").toEqual([]);
  });
});
