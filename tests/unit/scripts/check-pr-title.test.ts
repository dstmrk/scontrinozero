import { describe, expect, it } from "vitest";
import { isConventionalTitle } from "../../../scripts/check-pr-title.mjs";

describe("isConventionalTitle", () => {
  it.each([
    "fix(ade): sessione CIE chiusa dopo il logout",
    "chore(deps-dev): bump vitest from 5.1.0 to 5.1.1 in /mobile",
    "docs: aggiorna la skill deploy-release",
    "feat(api)!: rimuove paymentMethod scalare",
  ])("accetta %s", (title) => {
    expect(isConventionalTitle(title)).toBe(true);
  });

  it.each([
    "Fix half-cent rounding",
    "fix:senza spazio",
    "fix(ADE): scope maiuscolo",
    "feature: tipo inesistente",
    "",
  ])("rifiuta %j", (title) => {
    expect(isConventionalTitle(title)).toBe(false);
  });
});
