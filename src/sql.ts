import { StreamLanguage } from "@codemirror/language";
import { standardSQL } from "@codemirror/legacy-modes/mode/sql";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { highlightTree } from "@lezer/highlight";

export type SqlHighlight = { from: number; to: number; className: string };
export const sqlLanguage = StreamLanguage.define(standardSQL);

export function highlightSql(text: string): SqlHighlight[] {
  const highlights: SqlHighlight[] = [];
  highlightTree(sqlLanguage.parser.parse(text), oneDarkHighlightStyle, (from, to, className) => {
    highlights.push({ from, to, className });
  });
  return highlights;
}
