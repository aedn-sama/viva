import { memo, useEffect, useMemo, useRef, type ReactNode } from "react";
import { highlightSql } from "./sql";

type PlainTextPreviewProps = {
  text: string;
  query: string;
  activeMatch: number;
  onMatchCount: (count: number) => void;
  language?: "Text" | "SQL";
};

export const PlainTextPreview = memo(function PlainTextPreview({ text, query, activeMatch, onMatchCount, language = "Text" }: PlainTextPreviewProps) {
  const container = useRef<HTMLPreElement>(null);
  const previousSearch = useRef({ query, activeMatch });
  const highlights = useMemo(() => language === "SQL" ? highlightSql(text) : [], [text, language]);
  const content = useMemo(() => {
    let tokenIndex = 0;
    function renderText(from: number, to: number): ReactNode[] {
      if (from === to) return [];
      const parts: ReactNode[] = [];
      let cursor = from;
      while (tokenIndex < highlights.length && highlights[tokenIndex].to <= from) tokenIndex++;
      while (tokenIndex < highlights.length && highlights[tokenIndex].from < to) {
        const token = highlights[tokenIndex];
        const start = Math.max(cursor, token.from);
        const end = Math.min(to, token.to);
        parts.push(text.slice(cursor, start));
        parts.push(<span className={token.className} key={start}>{text.slice(start, end)}</span>);
        cursor = end;
        if (token.to > to) break;
        tokenIndex++;
      }
      parts.push(text.slice(cursor, to));
      return parts;
    }
    const lines = text.split("\n");
    let offset = 0;
    return lines.map((line, index) => {
      const parts: ReactNode[] = [];
      let cursor = 0;
      if (query) {
        const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
        for (const match of line.matchAll(pattern)) {
          parts.push(...renderText(offset + cursor, offset + match.index));
          parts.push(<mark key={`match-${match.index}`} data-search-hit="">{renderText(offset + match.index, offset + match.index + match[0].length)}</mark>);
          cursor = match.index + match[0].length;
        }
      }
      parts.push(...renderText(offset + cursor, offset + line.length));
      offset += line.length + 1;
      return <span className="text-line" data-line={index + 1} key={index}>{parts}{index < lines.length - 1 ? "\n" : ""}</span>;
    });
  }, [text, query, highlights]);

  useEffect(() => {
    const hits = container.current?.querySelectorAll<HTMLElement>("mark[data-search-hit]") ?? [];
    onMatchCount(hits.length);
    hits.forEach((hit, index) => hit.classList.toggle("active-search-match", index === activeMatch));
    if (previousSearch.current.query !== query || previousSearch.current.activeMatch !== activeMatch) hits[activeMatch]?.scrollIntoView?.({ block: "center" });
    previousSearch.current = { query, activeMatch };
  }, [text, query, activeMatch, onMatchCount, language]);

  return <pre ref={container} className="plain-text-preview" aria-label={language === "SQL" ? "SQL preview" : "Plain text preview"}>{content}</pre>;
});
