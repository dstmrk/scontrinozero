/**
 * Validates supabase/migrations/. Exits with code 1 on any finding.
 *
 * - every SQL file is registered in meta/_journal.json and vice versa;
 * - the journal is contiguous (idx 0..n-1) and each tag starts with its idx;
 * - no file uses CONCURRENTLY: scripts/migrate.ts wraps every file in a
 *   transaction, where CREATE INDEX CONCURRENTLY cannot run;
 * - from FIRST_RERUNNABLE on, a file can be applied twice: CREATE TABLE,
 *   CREATE INDEX and ADD COLUMN carry IF NOT EXISTS, unless the ADD COLUMN
 *   sits in a DO block guarded on information_schema.columns (the pattern
 *   that binds a backfill to the creation of its column);
 * - from FIRST_SHARED_DB on, a migration keeps the previous code working:
 *   dev and sandbox share one database, so whichever deploys first applies
 *   it while the other still runs the old code. A new column is not made
 *   NOT NULL in the file that adds it unless it has a DEFAULT; DROP COLUMN,
 *   DROP TABLE and RENAME need a `-- contract:` comment saying why the
 *   previous release no longer uses what goes away.
 *
 * Run: node scripts/check-migrations.mjs
 */

import { readdir, readFile } from "fs/promises";
import { join } from "path";

/** First migration written to be re-runnable; the older ones predate it. */
export const FIRST_RERUNNABLE = 14;

/** First migration written for the database dev and sandbox share. */
export const FIRST_SHARED_DB = 49;

const CONTRACT_RULES = [
  { re: /\bDROP\s+COLUMN\b/gi, label: "DROP COLUMN" },
  { re: /\bDROP\s+TABLE\b/gi, label: "DROP TABLE" },
  { re: /\bRENAME\s+(?!CONSTRAINT\b)(?:COLUMN\b)?/gi, label: "RENAME" },
];

const RERUN_RULES = [
  { re: /\bCREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS)/gi, label: "CREATE TABLE" },
  {
    re: /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?!IF\s+NOT\s+EXISTS)/gi,
    label: "CREATE INDEX",
  },
  { re: /\bADD\s+COLUMN\s+(?!IF\s+NOT\s+EXISTS)/gi, label: "ADD COLUMN" },
];

/**
 * Text of an ADD COLUMN clause after the column name, up to the next comma
 * outside parentheses or the end of the statement.
 * @param {string} code
 * @param {number} from
 */
function clauseAt(code, from) {
  let depth = 0;
  let end = from;
  for (; end < code.length; end++) {
    const ch = code[end];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0 && (ch === "," || ch === ";")) break;
  }
  return code.slice(from, end);
}

/**
 * @param {string} name
 * @param {string} code  SQL without comments
 * @param {string} sql   SQL as written, for the `-- contract:` marker
 * @returns {string[]}
 */
function sharedDbErrors(name, code, sql) {
  const errors = [];
  const why =
    "dev and sandbox share one database, and the one still on the previous code inserts rows without it";
  const added = code.matchAll(
    /\bADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?/gi,
  );
  for (const match of added) {
    const column = match[1];
    const clause = clauseAt(code, match.index + match[0].length);
    const setNotNull = new RegExp(
      String.raw`\bALTER\s+COLUMN\s+"?${column}"?\s+SET\s+NOT\s+NULL\b`,
      "i",
    );
    const notNull = /\bNOT\s+NULL\b/i.test(clause) || setNotNull.test(code);
    if (notNull && !/\b(?:DEFAULT|GENERATED)\b/i.test(clause)) {
      errors.push(
        `${name}: column ${column} becomes NOT NULL in the migration that adds it — ${why}. Add it nullable (or with a DEFAULT), backfill, and SET NOT NULL in a later migration once both run the new code`,
      );
    }
  }
  if (/--\s*contract:\s*\S/i.test(sql)) return errors;
  for (const { re, label } of CONTRACT_RULES) {
    for (const match of code.matchAll(re)) {
      const shown = label === "RENAME" ? match[0].trim().toUpperCase() : label;
      errors.push(
        `${name}: ${shown} breaks the previous code, which dev or sandbox may still run on this database — say why it is unused in a "-- contract:" comment`,
      );
    }
  }
  return errors;
}

/**
 * @param {string} name  file name, e.g. 0049_x.sql
 * @param {string} sql
 * @returns {string[]}
 */
export function checkSqlFile(name, sql) {
  const errors = [];
  const code = sql.replaceAll(/--.*$/gm, "");
  if (/\bCONCURRENTLY\b/i.test(code)) {
    errors.push(
      `${name}: CONCURRENTLY cannot run inside the transaction scripts/migrate.ts opens for each file`,
    );
  }
  const number = Number.parseInt(name, 10);
  if (number >= FIRST_SHARED_DB)
    errors.push(...sharedDbErrors(name, code, sql));
  if (!(number >= FIRST_RERUNNABLE)) return errors;
  const guardedAddColumn = /information_schema\.columns/i.test(code);
  for (const { re, label } of RERUN_RULES) {
    if (label === "ADD COLUMN" && guardedAddColumn) continue;
    for (const match of code.matchAll(re)) {
      const shown = match[0].trim().replaceAll(/\s+/g, " ");
      errors.push(
        `${name}: ${shown} without IF NOT EXISTS — a migration must survive a second run (or guard ADD COLUMN in a DO block on information_schema.columns)`,
      );
    }
  }
  return errors;
}

/**
 * @param {string} migrationsDir  Absolute path to supabase/migrations/
 * @returns {Promise<{ ok: boolean; errors: string[] }>}
 */
export async function checkMigrations(migrationsDir) {
  const errors = [];

  // 1. Collect all .sql files (top-level only, skip meta/ subfolder)
  let allEntries;
  try {
    allEntries = await readdir(migrationsDir, { withFileTypes: true });
  } catch {
    return {
      ok: false,
      errors: [`Cannot read migrations directory: ${migrationsDir}`],
    };
  }

  const sqlFiles = allEntries
    .filter((e) => e.isFile() && e.name.endsWith(".sql"))
    .map((e) => e.name.replace(/\.sql$/, ""))
    .sort();

  // 2. Read journal
  const journalPath = join(migrationsDir, "meta", "_journal.json");
  let journal;
  try {
    const raw = await readFile(journalPath, "utf-8");
    journal = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      errors: [`Cannot read or parse journal: ${journalPath}`],
    };
  }

  const entries = journal.entries ?? [];
  entries.forEach((entry, position) => {
    const prefix = String(position).padStart(4, "0") + "_";
    if (entry.idx !== position || !String(entry.tag).startsWith(prefix)) {
      errors.push(
        `Journal entry "${entry.tag}" has idx ${entry.idx} at position ${position}: entries must be contiguous and each tag must start with "${prefix}"`,
      );
    }
  });
  const journalTags = entries.map((e) => e.tag).sort();

  // 3. SQL files missing from journal
  for (const tag of sqlFiles) {
    if (!journalTags.includes(tag)) {
      errors.push(
        `Migration file "${tag}.sql" is not registered in _journal.json`,
      );
    }
  }

  // 4. Journal entries without SQL file
  for (const tag of journalTags) {
    if (!sqlFiles.includes(tag)) {
      errors.push(
        `Journal entry "${tag}" has no corresponding SQL file in migrations/`,
      );
    }
  }

  // 5. SQL the runner can apply, and apply again
  for (const tag of sqlFiles) {
    let sql;
    try {
      sql = await readFile(join(migrationsDir, `${tag}.sql`), "utf-8");
    } catch {
      errors.push(`Cannot read ${tag}.sql`);
      continue;
    }
    errors.push(...checkSqlFile(`${tag}.sql`, String(sql)));
  }

  return { ok: errors.length === 0, errors };
}

// Run when executed directly (not when imported in tests)
const isMain = process.argv[1]?.endsWith("check-migrations.mjs") === true;
if (isMain) {
  const migrationsDir = join(process.cwd(), "supabase", "migrations");
  checkMigrations(migrationsDir).then((result) => {
    if (!result.ok) {
      console.error("❌ Migration check failed:");
      for (const err of result.errors) {
        console.error(`   - ${err}`);
      }
      console.error(
        "\nMigrations are handwritten: fix the SQL or supabase/migrations/meta/_journal.json by hand.",
      );
      process.exit(1);
    }
    console.log(
      "✅ Migration check passed: journal consistent, SQL re-runnable.",
    );
  });
}
