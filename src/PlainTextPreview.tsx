import { memo, useEffect, useMemo, useRef, type ReactNode } from "react";

type PlainTextPreviewProps = {
  text: string;
  query: string;
  activeMatch: number;
  onMatchCount: (count: number) => void;
};

export const PlainTextPreview = memo(function PlainTextPreview({ text, query, activeMatch, onMatchCount }: PlainTextPreviewProps) {
  const container = useRef<HTMLPreElement>(null);
  const content = useMemo(() => {
    if (!query) return text;
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    const parts: ReactNode[] = [];
    let cursor = 0;
    for (const match of text.matchAll(pattern)) {
      parts.push(text.slice(cursor, match.index));
      parts.push(<mark key={match.index} data-search-hit="">{match[0]}</mark>);
      cursor = match.index + match[0].length;
    }
    parts.push(text.slice(cursor));
    return parts;
  }, [text, query]);

  useEffect(() => {
    const hits = container.current?.querySelectorAll<HTMLElement>("mark[data-search-hit]") ?? [];
    onMatchCount(hits.length);
    hits.forEach((hit, index) => hit.classList.toggle("active-search-match", index === activeMatch));
    hits[activeMatch]?.scrollIntoView?.({ block: "center" });
  }, [text, query, activeMatch, onMatchCount]);

  return <pre ref={container} className="plain-text-preview" aria-label="Plain text preview">{content}</pre>;
});
