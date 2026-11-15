import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, type ComponentProps } from "react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Element, Root, Text } from "hast";
import { MermaidDiagram } from "./MermaidDiagram";

type MarkdownPreviewProps = {
  text: string;
  query: string;
  activeMatch: number;
  onMatchCount: (count: number) => void;
};

const DiagramSearchContext = createContext<{ query: string; onRendered: () => void }>({ query: "", onRendered: () => undefined });

function isMermaidCode(node: Element) {
  const classes = node.properties.className;
  return node.tagName === "code" && Array.isArray(classes) && classes.some((name) => String(name).toLowerCase() === "language-mermaid");
}

function MarkdownCodeBlock({ node, children, ...props }: ComponentProps<"pre"> & ExtraProps) {
  const { query, onRendered } = useContext(DiagramSearchContext);
  const code = node?.children.find((child) => child.type === "element" && isMermaidCode(child));
  if (code?.type === "element") {
    const source = code.children.map((child) => child.type === "text" ? child.value : "").join("");
    return <MermaidDiagram source={source} query={query} onRendered={onRendered} />;
  }
  return <pre {...props}>{children}</pre>;
}

const components: Components = { pre: MarkdownCodeBlock };

function highlightText(query: string) {
  return () => (tree: Root) => {
    if (!query) return;
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    function visit(parent: Root | Element) {
      if (parent.type === "element" && isMermaidCode(parent)) return;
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
  const content = useMemo(() => <Markdown components={components} remarkPlugins={[remarkGfm]} rehypePlugins={[highlightText(query)]}>{text}</Markdown>, [text, query]);

  const refreshMatches = useCallback(() => {
    const hits = container.current?.querySelectorAll<HTMLElement | SVGElement>("[data-search-hit]") ?? [];
    onMatchCount(hits.length);
    hits.forEach((hit, index) => hit.classList.toggle("active-search-match", index === activeMatch));
    if (previousSearch.current.query !== query || previousSearch.current.activeMatch !== activeMatch) hits[activeMatch]?.scrollIntoView?.({ block: "center" });
    previousSearch.current = { query, activeMatch };
  }, [query, activeMatch, onMatchCount]);
  useEffect(refreshMatches, [text, refreshMatches]);

  return <DiagramSearchContext.Provider value={{ query, onRendered: refreshMatches }}><article ref={container} className="markdown-preview" aria-label="Markdown preview">{content}</article></DiagramSearchContext.Provider>;
});
