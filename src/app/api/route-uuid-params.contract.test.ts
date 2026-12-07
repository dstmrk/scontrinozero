import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Un route handler con un segmento id (`[id]`, `[documentId]`, …) valida il
 * parametro con `isValidUuid()` e risponde 400 prima del service: una stringa
 * non-UUID che arriva a una colonna `uuid` di Postgres produce un 500 che
 * salta tutta la gestione degli errori applicativa.
 */
const APP_DIR = path.resolve(import.meta.dirname, "..");

const ID_SEGMENT = /\[(?:id|\w+Id)\]/;

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(full);
    return entry.name === "route.ts" ? [full] : [];
  });
}

describe("route handler con parametro id", () => {
  const routes = routeFiles(APP_DIR)
    .map((file) => path.relative(APP_DIR, file))
    .filter((file) => ID_SEGMENT.test(file));

  it("trova le route della Developer API e dei PDF", () => {
    expect(routes).toEqual(
      expect.arrayContaining([
        path.join("api", "v1", "receipts", "[id]", "route.ts"),
        path.join("r", "[documentId]", "pdf", "route.ts"),
      ]),
    );
  });

  it("validano l'id con isValidUuid", () => {
    const missing = routes.filter(
      (file) =>
        !readFileSync(path.join(APP_DIR, file), "utf-8").includes(
          "isValidUuid(",
        ),
    );
    expect(missing).toEqual([]);
  });
});
