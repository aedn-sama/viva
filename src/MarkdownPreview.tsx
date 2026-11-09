import { memo, useEffect, useMemo, useRef } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Element, Root, Text } from "hast";

type MarkdownPreviewProps = {
  text: string;
  query: string;
  activeMatch: number;
  onMatchCount: (count: number) => void;
};

function highlightText(query: string) {
  return () => (tree: Root) => {
    if (!query) return;
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    function visit(parent: Root | Element) {
      for (let index = 0; index < parent.children.length; index++) {
        const child = parent.children[index];
        if (child.type === "element") visit(child);
        if (child.type !== "text") continue;
        const nodes: Array<Element | Text> = [];
        let cursor = 0;
        for (const match of child.value.matchAll(pattern)) {
          const start = match.index;
          if (start > cursor) nodes.push({ type: "text", value: child.value.slice(cursor, start) });
          nodes.push({ type: "element", tagName: "mark", properties: { "data-search-hit": "" }, children: [{ type: "text", value: match[0] }] });
          cursor = start + match[0].length;
        }
        if (!nodes.length) continue;
        if (cursor < child.value.length) nodes.push({ type: "text", value: child.value.slice(cursor) });
        parent.children.splice(index, 1, ...nodes);
        index += nodes.length - 1;
      }
    }
    visit(tree);
  };
}

export const MarkdownPreview = memo(function MarkdownPreview({ text, query, activeMatch, onMatchCount }: MarkdownPreviewProps) {
  const container = useRef<HTMLElement>(null);
  const previousSearch = useRef({ query, activeMatch });
  const content = useMemo(() => <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[highlightText(query)]}>{text}</Markdown>, [text, query]);

  useEffect(() => {
    const hits = container.current?.querySelectorAll<HTMLElement>("mark[data-search-hit]") ?? [];
    onMatchCount(hits.length);
    hits.forEach((hit, index) => hit.classList.toggle("active-search-match", index === activeMatch));
    if (previousSearch.current.query !== query || previousSearch.current.activeMatch !== activeMatch) hits[activeMatch]?.scrollIntoView?.({ block: "center" });
    previousSearch.current = { query, activeMatch };
  }, [text, query, activeMatch, onMatchCount]);

  return <article ref={container} className="markdown-preview" aria-label="Markdown preview">{content}</article>;
});
