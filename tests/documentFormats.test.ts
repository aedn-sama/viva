import { describe, expect, it } from "vitest";
import { fileAccept, isSupportedFile, languageFor, parseData, prettyPrint, type Language } from "../src/documentFormats";

function formatted(text: string, language: Language): string {
  const result = prettyPrint(text, language);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

describe("document formats", () => {
  it.each([
    ["example.JSON", "JSON"], ["example.xml", "XML"], ["example.yml", "YAML"],
    ["example.yaml", "YAML"], ["example.md", "Markdown"], ["example.markdown", "Markdown"],
    ["C:\\files\\example.TOML", "TOML"], ["/files/example.json5", "JSON5"], ["example.jsonl", "JSONL"], ["example.TXT", "Text"],
  ])("recognizes %s", (name, language) => {
    expect(languageFor(name)).toBe(language);
    expect(isSupportedFile(name)).toBe(true);
    expect(fileAccept.split(",")).toContain(`.${name.split(".").pop()?.toLowerCase()}`);
  });

  it("rejects unsupported extensions", () => {
    expect(isSupportedFile("example.log")).toBe(false);
    expect(isSupportedFile("example.json.bak")).toBe(false);
  });

  it("formats JSON with two-space indentation", () => {
    expect(formatted('{"items":[1,true,null]}', "JSON")).toBe('{\n  "items": [\n    1,\n    true,\n    null\n  ]\n}\n');
  });

  it("supports JSON5 syntax and preserves special numeric values", () => {
    const input = "// configuration\n{unquoted: 'value', hex: 0x10, infinite: Infinity, missing: NaN,}";
    const result = formatted(input, "JSON5");
    expect(parseData(result, "JSON5")).toEqual(parseData(input, "JSON5"));
    expect(result).toContain("  unquoted: 'value'");
    expect(result).toContain("Infinity");
  });

  it("formats each JSONL record independently while preserving record order", () => {
    const input = ' { "id": 1 }\r\n[ 2, 3 ]\r\nnull\r\n"text"\r\n';
    expect(formatted(input, "JSONL")).toBe('{"id":1}\n[2,3]\nnull\n"text"\n');
    expect(parseData(input, "JSONL")).toEqual({ ok: true, value: [{ id: 1 }, [2, 3], null, "text"] });
  });

  it("reports the original JSONL line number and rejects blank records", () => {
    expect(parseData('{"id":1}\ninvalid\n', "JSONL")).toMatchObject({ ok: false, error: expect.stringContaining("line 2") });
    expect(prettyPrint('{}\n\n{}', "JSONL")).toMatchObject({ ok: false, error: expect.stringContaining("line 2") });
  });

  it("preserves TOML large integers, floats, local dates, and arrays of tables", () => {
    const input = '# settings\nlarge=9223372036854775807\nwholeFloat=1.0\ndate=2026-10-18\ntime=12:30:00\nlocal=2026-10-18T12:30:00\n[[users]]\nname="Alex"\n';
    const result = formatted(input, "TOML");
    expect(result).toContain("large = 9223372036854775807");
    expect(result).toContain("wholeFloat = 1.0");
    expect(parseData(result, "TOML")).toEqual(parseData(input, "TOML"));
  });

  it("keeps existing YAML support", () => {
    const input = "settings: {active: true, items: [1, 2]}";
    expect(parseData(formatted(input, "YAML"), "YAML")).toEqual(parseData(input, "YAML"));
  });

  it("indents XML while preserving declaration, comments, entities, and CDATA", () => {
    const input = '<?xml version="1.0"?><root><!-- note --><item value="&amp;"><![CDATA[a < b]]></item><empty/></root>';
    const result = formatted(input, "XML");
    expect(result).toContain('\n  <!-- note -->\n  <item value="&amp;">');
    expect(result).toContain('<![CDATA[a < b]]>');
    expect(result).toContain('<?xml version="1.0"?>');
    const document = new DOMParser().parseFromString(result, "application/xml");
    expect(document.querySelector("parsererror")).toBeNull();
    expect(document.querySelector("item")?.getAttribute("value")).toBe("&");
  });

  it("preserves mixed XML content and xml:space", () => {
    const input = '<root><p>Hello <b>world</b> !</p><pre xml:space="preserve">  a\n b  </pre></root>';
    const result = formatted(input, "XML");
    const before = new DOMParser().parseFromString(input, "application/xml");
    const after = new DOMParser().parseFromString(result, "application/xml");
    expect(after.querySelector("p")?.textContent).toBe(before.querySelector("p")?.textContent);
    expect(after.querySelector("pre")?.textContent).toBe(before.querySelector("pre")?.textContent);
  });

  it.each<Language>(["JSON", "JSON5", "JSONL", "XML", "TOML", "YAML"])("returns an explicit error for invalid %s", (language) => {
    expect(prettyPrint(language === "XML" ? "<root><child></root>" : "{invalid", language).ok).toBe(false);
  });

  it("does not format Markdown", () => {
    expect(prettyPrint("# Heading", "Markdown").ok).toBe(false);
  });

  it("does not format plain text", () => {
    expect(prettyPrint("  Plain text\n\n\tunchanged", "Text").ok).toBe(false);
  });
});
