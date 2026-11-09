import { describe, expect, it } from "vitest";
import { detectPastedLanguage, fileAccept, isSupportedFile, languageFor } from "../src/documentFormats";
import { initialTabs, pastedPatch, tabsReducer } from "../src/documentTabs";

const validators = { isValidXml: () => false };

describe("SQL documents", () => {
  it.each(["query.sql", "schema.SQL", "/scripts/query.Sql", "C:\\scripts\\query.sql"])("recognizes %s", (name) => {
    expect(languageFor(name)).toBe("SQL");
    expect(isSupportedFile(name)).toBe(true);
    expect(fileAccept.split(",")).toContain(".sql");
  });

  it.each([
    "SELECT * FROM users;",
    "select id, name\nfrom users where id = 42;",
    "SELECT DISTINCT u.name AS display_name, u.id FROM users u",
    'SELECT "full name" FROM "users"',
    "SELECT [user].[name] FROM [users]",
    "SELECT 1;",
    "SELECT 'hello';",
    "SELECT count(*) FROM users;",
    "-- migration\n/* schema */\nCREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);",
    "\uFEFF/* report */\nWITH active AS (SELECT * FROM users) SELECT * FROM active;",
    "WITH RECURSIVE counts AS (SELECT 1 UNION ALL SELECT n + 1 FROM counts) SELECT * FROM counts;",
    "INSERT INTO users (id, name) VALUES (1, 'Alex');",
    "UPDATE users SET name = 'Alex' WHERE id = 1;",
    "DELETE FROM users WHERE id = 1;",
    "ALTER TABLE users ADD COLUMN name TEXT;",
    "DROP TABLE IF EXISTS users;",
    "CREATE OR REPLACE VIEW names AS SELECT name FROM users;",
    "TRUNCATE TABLE users;",
    "EXPLAIN SELECT * FROM users;",
    "BEGIN;\nINSERT INTO users VALUES (1);\nCOMMIT;",
    "-- SQL with Markdown-like syntax\nSELECT * FROM users WHERE name LIKE '%**%';",
  ])("detects pasted SQL: %s", (text) => {
    expect(detectPastedLanguage(text, validators)).toBe("SQL");
  });

  it.each([
    "Select a file from the folder",
    "Update users when ready",
    "Create table layouts for the report",
    "Delete from this list",
    "With this change, the result is ready",
    "SELECT",
    "/* unfinished comment SELECT * FROM users;",
    "-- SELECT * FROM users;",
  ])("keeps ordinary or ambiguous text out of SQL: %s", (text) => {
    expect(detectPastedLanguage(text, validators)).not.toBe("SQL");
  });

  it("preserves Markdown fences around SQL", () => {
    expect(detectPastedLanguage("```sql\nSELECT * FROM users;\n```", validators)).toBe("Markdown");
  });

  it("opens SQL tabs and detects pasted SQL while preserving the basename", () => {
    const state = tabsReducer(initialTabs(), { type: "open", documents: [{ fileName: "report.sql", content: "SELECT 1;" }] });
    expect(state.tabs[0]).toMatchObject({ fileName: "report.sql", language: "SQL", isDirty: false });
    expect(pastedPatch({ ...state.tabs[0], fileName: "report.txt" }, "SELECT 2;", validators.isValidXml)).toMatchObject({
      fileName: "report.sql", language: "SQL", content: "SELECT 2;",
    });
  });
});
