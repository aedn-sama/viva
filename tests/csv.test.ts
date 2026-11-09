import { describe, expect, it } from "vitest";
import { columnLabel, parseCsv, serializeSelection } from "../src/csv";
import { validateFileName } from "../src/documentFormats";

describe("explicit CSV parsing", () => {
  it("preserves strings, quotes, empty cells, BOM, CRLF and embedded newlines", () => {
    expect(parseCsv('\uFEFFname,value,notes\r\n"001","a,b","line 1\r\nline ""2"""\r\n,; ,\r\n', ",")).toEqual({
      ok: true, value: { columnCount: 3, rows: [["name", "value", "notes"], ["001", "a,b", 'line 1\r\nline "2"'], ["", "; ", ""]] },
    });
  });
  it("uses only the selected delimiter", () => {
    expect(parseCsv("a;b\n01;false", ",")).toMatchObject({ value: { columnCount: 1, rows: [["a;b"], ["01;false"]] } });
    expect(parseCsv("a;b\n01;false", ";")).toMatchObject({ value: { columnCount: 2, rows: [["a", "b"], ["01", "false"]] } });
  });
  it.each(['a,"unfinished', 'a,"closed"extra', 'un"quoted,b'])("returns a domain error for malformed input %s", (source) => {
    expect(parseCsv(source, ",").ok).toBe(false);
  });
  it("handles empty and ragged records without inventing trailing rows", () => {
    expect(parseCsv("", ",")).toEqual({ ok: true, value: { rows: [], columnCount: 0 } });
    expect(parseCsv("a,b,\nx\n\n", ",")).toMatchObject({ value: { rows: [["a", "b", ""], ["x"], [""]], columnCount: 3 } });
  });
  it("copies one cell literally and rectangular selections as quoted TSV", () => {
    const table = { rows: [["001", "a\tb"], ["", 'line\n"quoted"']], columnCount: 2 };
    expect(serializeSelection(table, { anchor: { row: 1, column: 1 }, focus: { row: 1, column: 1 } })).toBe('line\n"quoted"');
    expect(serializeSelection(table, { anchor: { row: 1, column: 1 }, focus: { row: 0, column: 0 } })).toBe('001\t"a\tb"\r\n\t"line\n""quoted"""');
    expect(serializeSelection(table, { anchor: { row: 0, column: 0 }, focus: { row: 1, column: 0 } })).toBe("001\r\n");
  });
  it("labels columns beyond Z", () => {
    expect([0, 25, 26, 701, 702].map(columnLabel)).toEqual(["A", "Z", "AA", "ZZ", "AAA"]);
  });
});

describe("filename validation", () => {
  it.each(["", " ", ".", "..", "bad/name.txt", "bad\\name.txt", "bad\nname", "name.", "CON", "nul.txt", "lpt1.csv"])("rejects %j", (name) => {
    expect(validateFileName(name).ok).toBe(false);
  });
  it("keeps valid multi-dot and Unicode names", () => {
    expect(validateFileName(" Bericht.Änderung.csv ")).toEqual({ ok: true, value: "Bericht.Änderung.csv" });
  });
});
