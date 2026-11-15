import { jsonLanguage } from "@codemirror/lang-json";
import { xmlLanguage } from "@codemirror/lang-xml";

export type SourceRange = { from: number; to: number };
export type SourceTarget =
  | { kind: "json"; path: readonly (string | number)[] }
  | { kind: "xml"; node: Node };
type SyntaxNode = ReturnType<typeof jsonLanguage.parser.parse>["topNode"];

function jsonSourceRange(text: string, path: readonly (string | number)[]): SourceRange | undefined {
  let value = jsonLanguage.parser.parse(text).topNode.firstChild;
  let selected = value;
  for (const key of path) {
    if (!value) return;
    if (value.name === "Object" && typeof key === "string") {
      // JSON.parse retains the last value of a duplicate property.
      const property = value.getChildren("Property").reverse().find((candidate) => {
        const name = candidate.getChild("PropertyName");
        return name && JSON.parse(text.slice(name.from, name.to)) === key;
      });
      selected = property?.getChild("PropertyName") ?? null;
      value = property?.lastChild ?? null;
    } else if (value.name === "Array" && typeof key === "number" && Number.isInteger(key) && key >= 0) {
      let item = value.firstChild?.nextSibling ?? null;
      for (let index = 0; index < key && item; index++) item = item.nextSibling?.nextSibling ?? null;
      value = item?.name === "]" ? null : item;
      selected = value;
    } else return;
  }
  if (!value || !selected) return;
  const isContainer = selected.name === "Object" || selected.name === "Array";
  return { from: selected.from, to: isContainer ? selected.from + 1 : selected.to };
}

function xmlContentRanges(element: SyntaxNode): SourceRange[] {
  const ranges: SourceRange[] = [];
  let previousWasText = false;
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (["OpenTag", "SelfClosingTag", "CloseTag"].includes(child.name)) continue;
    // DOM text nodes combine text, entity references, and literal ampersands.
    const isText = ["Text", "EntityReference", "CharacterReference"].includes(child.name) || child.type.isError;
    if (isText && previousWasText) ranges[ranges.length - 1].to = child.to;
    else ranges.push({ from: child.from, to: child.to });
    previousWasText = isText;
  }
  return ranges;
}

function xmlSourceRange(text: string, node: Node): SourceRange | undefined {
  let element: Element | null = node.parentElement;
  if (node instanceof Element) element = node;
  if (node instanceof Attr) element = node.ownerElement;
  if (!element) return;
  const path: number[] = [];
  for (let ancestor = element; ancestor.parentElement; ancestor = ancestor.parentElement) {
    path.push(Array.from(ancestor.parentElement.children).indexOf(ancestor));
  }
  let source = xmlLanguage.parser.parse(text).topNode.getChild("Element");
  for (const index of path.reverse()) source = source?.getChildren("Element")[index] ?? null;
  if (!source) return;
  const opening = source.getChild("OpenTag") ?? source.getChild("SelfClosingTag");
  if (node instanceof Element) {
    const name = opening?.getChild("TagName");
    if (name) return { from: name.from, to: name.to };
    return;
  }
  if (node instanceof Attr) {
    const attribute = opening?.getChildren("Attribute").find((candidate) => {
      const name = candidate.getChild("AttributeName");
      return name && text.slice(name.from, name.to) === node.name;
    });
    const name = attribute?.getChild("AttributeName");
    if (name) return { from: name.from, to: name.to };
    return;
  }
  const index = Array.from(element.childNodes).findIndex((child) => child === node);
  const range = xmlContentRanges(source)[index];
  if (!range) return;
  const content = text.slice(range.from, range.to);
  if (!content.trim()) return range;
  return { from: range.from + content.length - content.trimStart().length, to: range.from + content.trimEnd().length };
}

export function findSourceRange(text: string, target: SourceTarget): SourceRange | undefined {
  if (target.kind === "json") return jsonSourceRange(text, target.path);
  return xmlSourceRange(text, target.node);
}
