import { describe, expect, it } from "vitest";
import { detectPastedLanguage, fileNameWithExtension, languageFor } from "../src/documentFormats";

const validators = {
  isValidXml(text: string): boolean {
    const document = new DOMParser().parseFromString(text, "application/xml");
    return document.documentElement !== null && !document.querySelector("parsererror");
  },
};

describe("pasted document detection", () => {
  it.each([
    [' {"title":"# Still JSON","items":[true,null]} \n', "JSON"],
    ["[1,2,3]", "JSON"],
    ['"a JSON string"', "JSON"],
    ["false", "JSON"],
    ['<?xml version="1.0"?><root><item>value</item></root>', "XML"],
    ["<!-- comment -->\n<root/>", "XML"],
    ["<root />", "XML"],
    ["# Notes\n\nSome text", "Markdown"],
    ["Notes\n=====", "Markdown"],
    ["- first\n- second", "Markdown"],
    ["1. first\n2. second", "Markdown"],
    ["```json\n{}\n```", "Markdown"],
    ["| Name | Status |\n| --- | --- |\n| Alex | Ready |", "Markdown"],
    ["Some **bold** and *italic* text.", "Markdown"],
    ["A [link](https://example.com) and `code`.", "Markdown"],
    ["Plain text with no markup", "Text"],
    ["", "Text"],
    [" \n\t", "Text"],
    ['{"broken":}', "Text"],
    ["<root><child></root>", "Text"],
    ["<root/><another/>", "Text"],
    ["a < b and b > c", "Text"],
    ["name: Alex", "Text"],
    ["contact@example.com and snake_case", "Text"],
  ])("detects %j as %s", (source, language) => {
    expect(detectPastedLanguage(source, validators)).toBe(language);
  });
});

describe("editable filename extensions", () => {
  it.each([
    ["untitled.json", "md", "untitled.md"],
    ["my.notes.json", ".XML", "my.notes.XML"],
    ["report.md", " log ", "report.log"],
    ["report.txt", "tar.gz", "report.tar.gz"],
    ["report", "json", "report.json"],
  ])("renames %s using %s", (name, extension, expected) => {
    expect(fileNameWithExtension(name, extension)).toEqual({ ok: true, value: expected });
  });

  it.each(["", " ", ".", "json/other", "json\\other", "bad?", "bad\nvalue", "json."])("rejects invalid extension %j", (extension) => {
    expect(fileNameWithExtension("notes.json", extension).ok).toBe(false);
  });

  it("uses plain text for custom extensions", () => {
    expect(languageFor("notes.log")).toBe("Text");
    expect(languageFor("notes.XML")).toBe("XML");
  });
});
