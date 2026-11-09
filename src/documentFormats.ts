import JSON5 from "json5";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import formatXml from "xml-formatter";

export type Language = "JSON" | "XML" | "YAML" | "Markdown" | "Text" | "TOML" | "JSON5" | "JSONL" | "CSV" | "SQL";
export type DataLanguage = Exclude<Language, "XML" | "Markdown" | "Text" | "CSV" | "SQL">;
export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
export type PastedLanguage = Extract<Language, "JSON" | "XML" | "Markdown" | "Text" | "SQL">;
export type FormatValidators = { isValidXml: (text: string) => boolean };

export const fileExtensions: Record<Language, string[]> = {
  JSON: ["json"], XML: ["xml"], YAML: ["yaml", "yml"],
  Markdown: ["md", "markdown"], Text: ["txt"], TOML: ["toml"], JSON5: ["json5"], JSONL: ["jsonl"], CSV: ["csv"],
  SQL: ["sql"],
};
export const fileAccept = Object.values(fileExtensions).flat().map((extension) => `.${extension}`).join(",");

export function languageFor(name: string): Language {
  const extension = name.split(".").pop()?.toLowerCase();
  return (Object.keys(fileExtensions) as Language[]).find((language) => extension && fileExtensions[language].includes(extension)) ?? "Text";
}

export function escapeBareXmlAmpersands(text: string): string {
  // Comments, CDATA, and processing instructions already allow literal ampersands.
  // Leave entity references intact so the XML parser can resolve or reject them.
  return text.replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|&(?!(?:#\d+|#x[\dA-Fa-f]+|[\p{L}_:][\p{L}\p{N}\p{M}_.:\-\u00B7\u203F\u2040]*);)/gu, (token) => token === "&" ? "&amp;" : token);
}

function looksLikeSql(text: string): boolean {
  const statement = text.replace(/^(?:\s+|--[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/)*/, "");
  // Require statement structure, rather than words such as "select" or "update" in prose.
  return [
    /^SELECT\s+(?:DISTINCT\s+|ALL\s+)?(?:\*|[-+]?\d|['"`[(]|\w+\s*\()/i,
    /^SELECT\s+(?:DISTINCT\s+|ALL\s+)?[\w."`[\]]+(?:\s+AS\s+[\w."`[\]]+)?(?:\s*,\s*[\w."`[\]]+(?:\s+AS\s+[\w."`[\]]+)?)*\s+FROM\s+\S/i,
    /^SELECT\s+\S[\s\S]*\bFROM\s+\S[\s\S]*;\s*$/i,
    /^WITH\s+(?:RECURSIVE\s+)?\S+(?:\s*\([^)]*\))?\s+AS\s*\(/i,
    /^INSERT\s+INTO\s+\S/i,
    /^UPDATE\s+\S+\s+SET\s+\S/i,
    /^DELETE\s+FROM\s+\S+(?:\s+(?:WHERE|USING|RETURNING)\b|\s*;|\s*$)/i,
    /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:TEMPORARY|TEMP|UNIQUE)\s+)?(?:TABLE|VIEW|INDEX|DATABASE|SCHEMA|FUNCTION|PROCEDURE|TRIGGER)\s+\S[\s\S]*[;(]/i,
    /^ALTER\s+TABLE\s+\S+\s+(?:ADD|DROP|ALTER|RENAME|MODIFY)\s+\S/i,
    /^DROP\s+(?:TABLE|VIEW|INDEX|DATABASE|SCHEMA|FUNCTION|PROCEDURE|TRIGGER)\s+\S+[^;]*;/i,
    /^TRUNCATE\s+TABLE\s+\S/i,
    /^EXPLAIN\s+(?:ANALYZE\s+)?(?:SELECT|WITH|INSERT|UPDATE|DELETE)\s+\S/i,
    /^(?:BEGIN(?:\s+TRANSACTION)?|START\s+TRANSACTION|COMMIT|ROLLBACK)\s*;/i,
  ].some((pattern) => pattern.test(statement));
}

export function detectPastedLanguage(text: string, validators: FormatValidators): PastedLanguage {
  const content = text.trim();
  if (!content) return "Text";
  if (parseData(content, "JSON").ok) return "JSON";
  if (content.startsWith("<") && validators.isValidXml(content)) return "XML";
  if (looksLikeSql(content)) return "SQL";
  const markdownBlock = /^(?: {0,3}#{1,6}\s+\S| {0,3}(?:`{3,}|~{3,})| {0,3}>\s+\S|\s*[-+*]\s+\S|\s*\d+[.)]\s+\S| {0,3}(?:\*\s*){3,}$| {0,3}(?:-\s*){3,}$| {0,3}(?:_\s*){3,}$)/m;
  const markdownHeadingOrTable = /\S[^\n]*\n {0,3}(?:={3,}|-{3,})\s*$|^\s*\|?.+\|.+\n\s*\|?\s*:?-{3,}:?\s*\|/m;
  const markdownInline = /!?\[[^\]\n]+\]\([^\n)]+\)|(`+)[^`\n]+\1|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|(?:^|\s)\*[^*\s][^*\n]*\*(?=\s|[.,!?;:]|$)|(?:^|\s)_[^_\s][^_\n]*_(?=\s|[.,!?;:]|$)/m;
  return markdownBlock.test(content) || markdownHeadingOrTable.test(content) || markdownInline.test(content) ? "Markdown" : "Text";
}

export function fileNameWithExtension(name: string, extension: string): Result<string> {
  const normalized = extension.trim().replace(/^\.+/, "");
  if (!normalized || normalized.endsWith(".") || /[<>:"/\\|?*]|\p{Cc}/u.test(normalized)) {
    return { ok: false, error: "Enter a valid file extension." };
  }
  const dot = name.lastIndexOf(".");
  return { ok: true, value: `${dot > 0 ? name.slice(0, dot) : name}.${normalized}` };
}

export function validateFileName(name: string): Result<string> {
  const value = name.trim();
  if (!value || value === "." || value === ".." || /[<>:"/\\|?*]|\p{Cc}/u.test(value) || value.endsWith(".") || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) {
    return { ok: false, error: "Invalid filename" };
  }
  return { ok: true, value };
}

export function isSupportedFile(name: string): boolean {
  const extension = name.split(".").pop()?.toLowerCase();
  return extension !== undefined && Object.values(fileExtensions).some((extensions) => extensions.includes(extension));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unable to process document";
}

function parseJsonLines(text: string): Result<unknown[]> {
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  const records: unknown[] = [];
  for (let index = 0; index < lines.length; index++) {
    try { records.push(JSON.parse(lines[index]) as unknown); }
    catch (error) { return { ok: false, error: `JSONL line ${index + 1}: ${errorMessage(error)}` }; }
  }
  return { ok: true, value: records };
}

export function parseData(text: string, language: DataLanguage): Result<unknown> {
  try {
    switch (language) {
      case "JSON": return { ok: true, value: JSON.parse(text) as unknown };
      case "JSON5": return { ok: true, value: JSON5.parse(text) as unknown };
      case "JSONL": return parseJsonLines(text);
      case "TOML": return { ok: true, value: parseToml(text, { integersAsBigInt: true }) };
      case "YAML": return { ok: true, value: parseYaml(text) as unknown };
    }
  } catch (error) { return { ok: false, error: errorMessage(error) }; }
}

export function prettyPrint(text: string, language: Language): Result<string> {
  if (language === "SQL") return { ok: false, error: "SQL uses a source preview" };
  if (language === "CSV") return { ok: false, error: "CSV uses a table preview" };
  if (language === "Markdown") return { ok: false, error: "Markdown uses a rendered preview" };
  if (language === "Text") return { ok: false, error: "Plain text has no formatting rules" };
  try {
    if (language === "XML") return { ok: true, value: `${formatXml(text, {
      indentation: "  ", lineSeparator: "\n", collapseContent: true, throwOnFailure: true, strictMode: true,
    }).trimEnd()}\n` };
    if (language === "JSONL") {
      const parsed = parseJsonLines(text);
      return parsed.ok ? { ok: true, value: `${parsed.value.map((record) => JSON.stringify(record)).join("\n")}\n` } : parsed;
    }
    const parsed = parseData(text, language);
    if (!parsed.ok) return parsed;
    let formatted: string;
    switch (language) {
      case "JSON": formatted = JSON.stringify(parsed.value, null, 2); break;
      case "JSON5": formatted = JSON5.stringify(parsed.value, null, 2); break;
      case "TOML": formatted = stringifyToml(parsed.value, { numbersAsFloat: true }); break;
      case "YAML": formatted = stringifyYaml(parsed.value, { indent: 2 }); break;
    }
    return { ok: true, value: `${formatted.trimEnd()}\n` };
  } catch (error) { return { ok: false, error: errorMessage(error) }; }
}
