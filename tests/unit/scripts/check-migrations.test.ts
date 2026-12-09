import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  checkMigrations,
  checkSqlFile,
} from "../../../scripts/check-migrations.mjs";

const { mockReaddir, mockReadFile } = vi.hoisted(() => ({
  mockReaddir: vi.fn(),
  mockReadFile: vi.fn(),
}));

vi.mock("fs/promises", () => ({
  default: { readdir: mockReaddir, readFile: mockReadFile },
  readdir: mockReaddir,
  readFile: mockReadFile,
}));

function makeDirents(names: string[]) {
  return names.map((name) => ({
    name,
    isFile: () => name.endsWith(".sql"),
  }));
}

function makeJournal(tags: string[]) {
  return JSON.stringify({
    version: "7",
    dialect: "postgresql",
    entries: tags.map((tag, idx) => ({
      idx,
      version: "7",
      when: 0,
      tag,
      breakpoints: true,
    })),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("checkMigrations", () => {
  it("returns ok when all SQL files match journal entries", async () => {
    mockReaddir.mockResolvedValue(
      makeDirents(["0000_initial.sql", "0001_rls.sql"]),
    );
    mockReadFile.mockResolvedValue(makeJournal(["0000_initial", "0001_rls"]));

    const result = await checkMigrations("/fake/migrations");

    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("returns error when SQL file is missing from journal", async () => {
    mockReaddir.mockResolvedValue(
      makeDirents(["0000_initial.sql", "0002_new_feature.sql"]),
    );
    mockReadFile.mockResolvedValue(makeJournal(["0000_initial"]));

    const result = await checkMigrations("/fake/migrations");

    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("0002_new_feature.sql");
    expect(result.errors[0]).toContain("not registered");
  });

  it("returns error when journal entry has no SQL file", async () => {
    mockReaddir.mockResolvedValue(makeDirents(["0000_initial.sql"]));
    mockReadFile.mockResolvedValue(makeJournal(["0000_initial", "0001_ghost"]));

    const result = await checkMigrations("/fake/migrations");

    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("0001_ghost");
    expect(result.errors[0]).toContain("no corresponding SQL file");
  });

  it("returns multiple errors when several files and entries are mismatched", async () => {
    mockReaddir.mockResolvedValue(
      makeDirents(["0000_initial.sql", "0002_extra.sql"]),
    );
    mockReadFile.mockResolvedValue(makeJournal(["0000_initial", "0001_ghost"]));

    const result = await checkMigrations("/fake/migrations");

    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(2);
  });

  it("returns ok with empty directory and empty journal", async () => {
    mockReaddir.mockResolvedValue([]);
    mockReadFile.mockResolvedValue(makeJournal([]));

    const result = await checkMigrations("/fake/migrations");

    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("returns error when migrations directory cannot be read", async () => {
    mockReaddir.mockRejectedValue(new Error("ENOENT"));

    const result = await checkMigrations("/nonexistent");

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("Cannot read migrations directory");
  });

  it("returns error when journal file cannot be parsed", async () => {
    mockReaddir.mockResolvedValue(makeDirents(["0000_initial.sql"]));
    mockReadFile.mockRejectedValue(new Error("ENOENT"));

    const result = await checkMigrations("/fake/migrations");

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("Cannot read or parse journal");
  });

  it("ignores non-SQL files and subdirectories", async () => {
    mockReaddir.mockResolvedValue([
      { name: "0000_initial.sql", isFile: () => true },
      { name: "meta", isFile: () => false },
      { name: "README.md", isFile: () => true },
    ]);
    mockReadFile.mockResolvedValue(makeJournal(["0000_initial"]));

    const result = await checkMigrations("/fake/migrations");

    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
  });
});

describe("checkMigrations — SQL rieseguibile dal runner", () => {
  function withFiles(files: Record<string, string>) {
    const names = Object.keys(files).sort();
    mockReaddir.mockResolvedValue(makeDirents(names));
    mockReadFile.mockImplementation(async (file: string) =>
      file.endsWith("_journal.json")
        ? makeJournal(names.map((n) => n.replace(/\.sql$/, "")))
        : files[file.split("/").pop() ?? ""],
    );
  }

  const OLD = (n: number) => `${String(n).padStart(4, "0")}_old.sql`;
  const legacy = Object.fromEntries(
    Array.from({ length: 49 }, (_, i) => [OLD(i), "SELECT 1;"]),
  );

  it("boccia CONCURRENTLY in qualunque migrazione: il runner apre una transazione per file", async () => {
    withFiles({
      ...legacy,
      [OLD(3)]: "CREATE INDEX CONCURRENTLY idx_x ON t (a);",
    });

    const result = await checkMigrations("/fake/migrations");

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([
      expect.stringContaining("0003_old.sql: CONCURRENTLY"),
    ]);
  });

  it("dalla 0014 pretende IF NOT EXISTS su CREATE TABLE/INDEX e ADD COLUMN", async () => {
    withFiles({
      ...legacy,
      "0049_new.sql": [
        "CREATE TABLE t (id uuid);",
        "CREATE UNIQUE INDEX idx_t ON t (id);",
        "ALTER TABLE t ADD COLUMN c text;",
      ].join("\n"),
    });

    const result = await checkMigrations("/fake/migrations");

    expect(result.errors).toEqual([
      expect.stringMatching(/0049_new\.sql: CREATE TABLE .*IF NOT EXISTS/),
      expect.stringMatching(
        /0049_new\.sql: CREATE UNIQUE INDEX .*IF NOT EXISTS/,
      ),
      expect.stringMatching(/0049_new\.sql: ADD COLUMN .*IF NOT EXISTS/),
    ]);
  });

  it("accetta ADD COLUMN senza IF NOT EXISTS dentro un DO block guardato su information_schema.columns", async () => {
    withFiles({
      ...legacy,
      "0049_new.sql": `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_name = 't' AND column_name = 'c') THEN
    ALTER TABLE t ADD COLUMN c bigint;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_c ON t (c);`,
    });

    const result = await checkMigrations("/fake/migrations");

    expect(result.ok).toBe(true);
  });

  it("non applica la regola alle migrazioni storiche prima della 0014", async () => {
    withFiles({ ...legacy, [OLD(13)]: "CREATE INDEX idx_x ON t (a);" });

    const result = await checkMigrations("/fake/migrations");

    expect(result.ok).toBe(true);
  });

  it("pretende journal contiguo e tag col numero dell'idx", async () => {
    mockReaddir.mockResolvedValue(makeDirents(["0000_a.sql", "0002_b.sql"]));
    mockReadFile.mockImplementation(async (file: string) =>
      file.endsWith("_journal.json")
        ? JSON.stringify({
            entries: [
              { idx: 0, when: 1, tag: "0000_a" },
              { idx: 2, when: 2, tag: "0002_b" },
            ],
          })
        : "SELECT 1;",
    );

    const result = await checkMigrations("/fake/migrations");

    expect(result.errors).toEqual([
      expect.stringContaining("idx 2 at position 1"),
    ]);
  });
});

describe("checkSqlFile — dev e sandbox condividono il DB", () => {
  const NEW = "0049_new.sql";

  it("boccia una colonna nuova NOT NULL senza DEFAULT, anche con virgole nel tipo", () => {
    const sql = `ALTER TABLE t
  ADD COLUMN IF NOT EXISTS a numeric(10, 2) NOT NULL,
  ADD COLUMN IF NOT EXISTS "b" text;`;

    expect(checkSqlFile(NEW, sql)).toEqual([
      expect.stringMatching(
        /0049_new\.sql: column a .*NOT NULL.*later migration/,
      ),
    ]);
  });

  it("boccia il SET NOT NULL nella stessa migrazione che aggiunge la colonna", () => {
    const sql = `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_name = 't' AND column_name = 'c') THEN
    ALTER TABLE t ADD COLUMN c bigint;
    UPDATE t SET c = 1;
    ALTER TABLE t ALTER COLUMN "c" SET NOT NULL;
  END IF;
END $$;`;

    expect(checkSqlFile(NEW, sql)).toEqual([
      expect.stringMatching(/0049_new\.sql: column c .*NOT NULL/),
    ]);
  });

  it("accetta NOT NULL con DEFAULT e il SET NOT NULL su una colonna di una migrazione precedente", () => {
    const sql = `ALTER TABLE t ADD COLUMN IF NOT EXISTS n integer NOT NULL DEFAULT 0;
ALTER TABLE t ALTER COLUMN old_col SET NOT NULL;`;

    expect(checkSqlFile(NEW, sql)).toEqual([]);
  });

  it("vuole un commento -- contract: per DROP COLUMN, DROP TABLE e RENAME", () => {
    const sql = `ALTER TABLE t DROP COLUMN IF EXISTS a;
DROP TABLE IF EXISTS u;
ALTER TABLE t RENAME COLUMN b TO c;
ALTER TABLE t RENAME CONSTRAINT k1 TO k2;`;

    expect(checkSqlFile(NEW, sql)).toEqual([
      expect.stringMatching(/0049_new\.sql: DROP COLUMN .*-- contract:/),
      expect.stringMatching(/0049_new\.sql: DROP TABLE .*-- contract:/),
      expect.stringMatching(/0049_new\.sql: RENAME COLUMN .*-- contract:/),
    ]);
    expect(
      checkSqlFile(
        NEW,
        `-- contract: a non è più letta né scritta dalla v1.40\n${sql}`,
      ),
    ).toEqual([]);
  });

  it("non tocca le migrazioni scritte prima della regola", () => {
    const sql = `ALTER TABLE t ADD COLUMN IF NOT EXISTS c text;
ALTER TABLE t ALTER COLUMN c SET NOT NULL;
ALTER TABLE t DROP COLUMN d;`;

    expect(checkSqlFile("0031_old.sql", sql)).toEqual([]);
  });
});
