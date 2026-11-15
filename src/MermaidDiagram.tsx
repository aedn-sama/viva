import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Mermaid, RenderResult } from "mermaid";

type DiagramState = { source: string; result: RenderResult } | { source: string; error: string };
type MermaidDiagramProps = { source: string; query: string; onRendered: () => void };
let renderer: Promise<Mermaid> | undefined;

function loadRenderer() {
  renderer ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "dark", htmlLabels: false, suppressErrorRendering: true });
    return mermaid;
  });
  return renderer;
}

function highlightLabels(container: HTMLElement, query: string) {
  if (!query) return;
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const labels: Text[] = [];
  while (walker.nextNode()) {
    if (walker.currentNode instanceof Text && walker.currentNode.parentElement?.closest("text")) labels.push(walker.currentNode);
  }
  for (const label of labels) {
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const match of label.data.matchAll(pattern)) {
      fragment.append(label.data.slice(cursor, match.index));
      const hit = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
      hit.setAttribute("data-search-hit", "");
      hit.textContent = match[0];
      fragment.append(hit);
      cursor = match.index + match[0].length;
    }
    if (!cursor) continue;
    fragment.append(label.data.slice(cursor));
    label.replaceWith(fragment);
  }
}

export const MermaidDiagram = memo(function MermaidDiagram({ source, query, onRendered }: MermaidDiagramProps) {
  const id = `mermaid-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const container = useRef<HTMLDivElement>(null);
  const [rendered, setRendered] = useState<DiagramState>();
  const current = rendered?.source === source ? rendered : undefined;

  useEffect(() => {
    let cancelled = false;
    async function render() {
      try {
        const mermaid = await loadRenderer();
        if (cancelled) return;
        const result = await mermaid.render(id, source);
        if (!cancelled) setRendered({ source, result });
      } catch (error) {
        if (!cancelled) setRendered({ source, error: error instanceof Error ? error.message : "Diagram rendering failed" });
      }
    }
    void render();
    return () => { cancelled = true; };
  }, [id, source]);

  useLayoutEffect(() => {
    const element = container.current;
    if (!element || !current || !("result" in current)) return;
    // Mermaid sanitizes its SVG output in strict mode.
    element.innerHTML = current.result.svg;
    current.result.bindFunctions?.(element);
    highlightLabels(element, query);
    onRendered();
  }, [current, query, onRendered]);

  const hasDiagram = current && "result" in current;
  return <div className="mermaid-diagram" aria-label="Mermaid diagram" aria-busy={!current}>
    <div ref={container} hidden={!hasDiagram} />
    {!hasDiagram && <pre><code className="language-mermaid">{source}</code></pre>}
    {current && "error" in current && <div className="diagram-error" role="alert">{current.error}</div>}
  </div>;
});
