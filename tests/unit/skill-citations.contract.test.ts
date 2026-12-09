import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Ogni skill citata nel codice, nei test, negli script e nei config esiste
 * sotto `.claude/skills/`.
 *
 * Un commento che rimanda a una skill cancellata o rinominata manda il
 * lettore a cercare una spiegazione che non c'è più. `npm run arch:check`
 * copre i doc per agenti (CLAUDE.md, `docs/architecture/`, le skill);
 * questo test copre il resto dei file tracciati. Restano fuori le
 * migrazioni già applicate (il runner ne controlla il checksum) e
 * `eval/`, che documenta le condizioni di un esperimento passato.
 *
 * Forma riconosciuta: la parola `skill` (o `skills`, anche seguita da `:`)
 * e un nome con almeno un trattino: tra backtick o apici; nudo se lo segue
 * una punteggiatura o la fine riga; dopo un a capo dentro un commento solo
 * tra backtick.
 */
const ROOT = path.resolve(import.meta.dirname, "../..");
const SKIPPED = [
  /^supabase\/migrations\//,
  /^eval\//,
  /^docs\/architecture\//,
  /^\.claude\/skills\//,
  /^CLAUDE\.md$/,
  /\.(png|jpe?g|webp|ico|svg|woff2?|pdf|har)$/,
  /(^|\/)package-lock\.json$/,
  /^tests\/unit\/skill-citations\.contract\.test\.ts$/, // i suoi esempi
];

const NAME = String.raw`([a-z0-9]+(?:-[a-z0-9]+)+)`;
const CITATION = new RegExp(
  String.raw`\bskills?:?(?:[ \t]+[\x60'"]${NAME}[\x60'"]` +
    String.raw`|[ \t]+${NAME}(?=[).,;:]|$)` +
    String.raw`|\s*\n\s*(?:\/\/|#|--|\*)?\s*\x60${NAME}\x60)`,
  "gim",
);

export function citedSkills(text: string): string[] {
  return [...text.matchAll(CITATION)].map((m) => m[1] ?? m[2] ?? m[3]);
}

describe("citazioni di skill fuori dai doc per agenti", () => {
  it("riconosce le forme usate nei commenti", () => {
    expect(
      citedSkills(
        "(skill `aa-bb`) skill cc-dd; See skill 'a-b'. skill: c-d. skills `e-f`",
      ),
    ).toEqual(["aa-bb", "cc-dd", "a-b", "c-d", "e-f"]);
    expect(
      citedSkills("/* vedi la skill\n * `g-h` */ // Skill\n// `i-j`"),
    ).toEqual(["g-h", "i-j"]);
    expect(
      citedSkills(
        "the skill level, una skill\n * cross-references. Skill cross-references are",
      ),
    ).toEqual([]);
  });

  it("puntano a una skill che esiste", () => {
    const files = execFileSync("git", ["ls-files"], { cwd: ROOT })
      .toString()
      .split("\n")
      .filter((f) => f && !SKIPPED.some((re) => re.test(f)));
    const dangling: string[] = [];
    for (const file of files) {
      const full = path.join(ROOT, file);
      if (!existsSync(full)) continue;
      for (const name of citedSkills(readFileSync(full, "utf-8"))) {
        if (!existsSync(path.join(ROOT, ".claude", "skills", name))) {
          dangling.push(`${file}: skill ${name}`);
        }
      }
    }
    expect(dangling).toEqual([]);
  });
});
