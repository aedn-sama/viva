import { describe, expect, it } from "vitest";
import { escapeBareXmlAmpersands } from "../src/documentFormats";
import { findSourceRange, type SourceTarget } from "../src/sourceNavigation";

function selectedText(text: string, target: SourceTarget) {
  const range = findSourceRange(text, target);
  return range && text.slice(range.from, range.to);
}

function xmlDocument(text: string) {
  const document = new DOMParser().parseFromString(escapeBareXmlAmpersands(text), "application/xml");
  expect(document.querySelector("parsererror")).toBeNull();
  return document;
}

describe("JSON source navigation", () => {
  it("distinguishes repeated keys, arrays, escaped names, numeric keys and duplicate properties", () => {
    const text = '{"2":"two","1":"one","first":{"name":0},"items":[{"na\\u006de":1},{"name":2}],"same":0,"same":3}';
    const cases: Array<{ path: (string | number)[]; token: string; from: number }> = [
      { path: ["2"], token: '"2"', from: text.indexOf('"2"') },
      { path: ["1"], token: '"1"', from: text.indexOf('"1"') },
      { path: ["items", 0, "name"], token: '"na\\u006de"', from: text.indexOf('"na\\u006de"') },
      { path: ["items", 1, "name"], token: '"name"', from: text.lastIndexOf('"name"') },
      { path: ["same"], token: '"same"', from: text.lastIndexOf('"same"') },
    ];
    for (const { path, token, from } of cases) {
      expect(findSourceRange(text, { kind: "json", path })).toEqual({ from, to: from + token.length });
    }
  });
  it("selects array values and container openings", () => {
    expect(selectedText('[false, null, "value", {}, []]', { kind: "json", path: [2] })).toBe('"value"');
    expect(selectedText('[false, null, "value", {}, []]', { kind: "json", path: [3] })).toBe("{");
    expect(selectedText("\n [1]", { kind: "json", path: [] })).toBe("[");
    expect(selectedText('"root"', { kind: "json", path: [] })).toBe('"root"');
  });
  it.each([["missing"], ["items", 3], ["items", -1], ["items", 0.5], ["items", "0"], ["items", 0, "missing"]])("returns no location for an absent path %j", (path) => {
    expect(findSourceRange('{"items":[1]}', { kind: "json", path })).toBeUndefined();
  });
});

describe("XML source navigation", () => {
  it("finds repeated nested elements and namespaced attributes after declarations and comments", () => {
    const text = '<?xml version="1.0"?><root xmlns:x="urn:test"><!-- <item/> --><item/><group><item x:id="a > b"/></group></root>';
    const document = xmlDocument(text);
    const item = document.getElementsByTagName("item")[1];
    const attribute = item.getAttributeNode("x:id");
    if (!attribute) throw new Error("Missing test attribute");
    const from = text.lastIndexOf("<item") + 1;
    expect(findSourceRange(text, { kind: "xml", node: item })).toEqual({ from, to: from + 4 });
    expect(selectedText(text, { kind: "xml", node: attribute })).toBe("x:id");
    expect(selectedText(text, { kind: "xml", node: document.documentElement })).toBe("root");
  });
  it("maps DOM text nodes across entities, comments, CDATA, processing instructions and bare ampersands", () => {
    const text = '<root>first &amp; &#65; & literal<!-- skip -->second<![CDATA[ignored]]>third<?test value?>fourth<item/>last</root>';
    const document = xmlDocument(text);
    const texts = Array.from(document.documentElement.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE);
    expect(texts.map((node) => selectedText(text, { kind: "xml", node }))).toEqual([
      "first &amp; &#65; & literal", "second", "third", "fourth", "last",
    ]);
  });
  it("keeps original source offsets when the preview escapes bare ampersands", () => {
    const text = '<root note="A & B">before & after<item id="x & y"/></root>';
    const document = xmlDocument(text);
    const item = document.getElementsByTagName("item")[0];
    expect(findSourceRange(text, { kind: "xml", node: item })?.from).toBe(text.indexOf("<item") + 1);
  });
  it("returns no location for detached nodes", () => {
    expect(findSourceRange("<root/>", { kind: "xml", node: document.createTextNode("detached") })).toBeUndefined();
  });
  it("selects whitespace-only XPath text nodes without reversing the range", () => {
    const text = "<root>\n  <item/>\n</root>";
    const node = xmlDocument(text).documentElement.firstChild;
    if (!node) throw new Error("Missing test text node");
    expect(findSourceRange(text, { kind: "xml", node })).toEqual({ from: 6, to: 9 });
  });
});
