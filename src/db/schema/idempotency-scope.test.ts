import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import * as schema from "./index";

/**
 * Una chiave di idempotenza è unica per attività, mai globalmente: un vincolo
 * globale blocca due attività che usano per caso la stessa UUID e rivela a una
 * che l'altra l'ha usata.
 */
function idempotencyIndexes() {
  return Object.values<unknown>(schema)
    .filter((value): value is PgTable => is(value, PgTable))
    .flatMap((table) => {
      const config = getTableConfig(table);
      return config.indexes
        .map((index) => ({
          name: `${config.name}.${index.config.name}`,
          unique: index.config.unique,
          columns: index.config.columns.map((column) =>
            "name" in column ? String(column.name) : "",
          ),
        }))
        .filter(
          ({ unique, columns }) =>
            unique && columns.some((c) => c.includes("idempotency")),
        );
    });
}

describe("unicità delle chiavi di idempotenza", () => {
  it("trova l'indice dei documenti commerciali", () => {
    expect(idempotencyIndexes().map(({ name }) => name)).toContain(
      "commercial_documents.idx_commercial_documents_business_idempotency",
    );
  });

  it("ogni indice unico su una chiave di idempotenza include business_id", () => {
    const global = idempotencyIndexes().filter(
      ({ columns }) => !columns.includes("business_id"),
    );
    expect(global).toEqual([]);
  });
});
