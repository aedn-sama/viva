import DOMPurify from 'dompurify';
import css from './export.css?raw';
import { escapeHtml } from './editor';
import { node } from './viewers';

const cache = new Map<string, Promise<string>>();
let mermaid: Promise<typeof import('mermaid')['default']> | undefined;
let serial = 0;

function engine() {
  mermaid ??= import('mermaid').then(({ default: instance }) => {
    instance.initialize({
      startOnLoad: false, securityLevel: 'strict', theme: 'dark', htmlLabels: false,
      maxTextSize: 64_000, maxEdges: 500,
    });
    return instance;
  });
  return mermaid;
}

function renderDiagram(source: string): Promise<string> {
  const key = source;
  const cached = cache.get(key);
  if (cached) return cached;
  const promise = engine().then(async instance => {
    const { svg } = await instance.render(`vm-diagram-${++serial}`, source);
    return DOMPurify.sanitize(svg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: ['foreignObject', 'a', 'image'],
    });
  });
  if (cache.size >= 128) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, promise);
  return promise;
}

function enlargeDiagram(svg: string) {
  const dialog = node('dialog', 'diagram-dialog');
  dialog.setAttribute('aria-label', 'Enlarged diagram');
  const close = node('button', '', 'Close');
  close.onclick = () => dialog.close();
  const canvas = node('div', 'diagram-canvas');
  canvas.innerHTML = svg.replace(/vm-diagram-\d+/g, `vm-plot-${++serial}`);
  dialog.append(close, canvas);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

async function diagram(code: HTMLElement, target: HTMLElement, mode: 'preview' | 'export') {
  try {
    const svg = await renderDiagram(code.textContent ?? '');
    const namespace = `vm-plot-${++serial}`;
    const content = node('div');
    content.innerHTML = svg.replace(/vm-diagram-\d+/g, namespace);
    target.replaceChildren(content);
    if (mode === 'preview') {
      const enlarge = node('button', '', 'Enlarge diagram');
      enlarge.onclick = () => enlargeDiagram(svg);
      target.prepend(enlarge);
    }
  } catch (error) {
    target.replaceChildren(node('pre', 'diagram-error', String(error)));
  }
}

function markdownContent(source: string, exportMode = false): DocumentFragment {
  const template = node('template');
  template.innerHTML = DOMPurify.sanitize(source, { ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|#)/i });
  for (const image of template.content.querySelectorAll('img')) {
    if (!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(image.getAttribute('src') ?? '')) {
      image.replaceWith(document.createTextNode(image.alt));
    }
  }
  for (const a of template.content.querySelectorAll('a')) {
    const url = a.getAttribute('href');
    if (!exportMode && url && !url.startsWith('#')) a.removeAttribute('href');
  }
  return template.content;
}

export type MarkdownPage = { key: string; lines: number };

export function previewMarkdown(host: HTMLElement) {
  type Page = { key: string; element: HTMLElement; ready: boolean; request: number };
  const article = node('article', 'markdown-preview');
  host.replaceChildren(article);
  const pending = new WeakMap<Element, HTMLElement>();
  const diagrams = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      diagrams.unobserve(entry.target);
      const code = pending.get(entry.target);
      if (code && entry.target instanceof HTMLElement) void diagram(code, entry.target, 'preview');
    }
  }, { root: host, rootMargin: '120px' });
  let pages: Page[] = [];
  let fetchPage: (index: number) => Promise<string>;
  let epoch = 0;
  let closed = false;
  const byElement = new WeakMap<Element, { page: Page; index: number }>();
  const viewport = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const match = byElement.get(entry.target);
      if (!match || match.page.ready || match.page.request === epoch) continue;
      const { page, index } = match;
      const ticket = epoch;
      page.request = ticket;
      viewport.unobserve(page.element);
      void fetchPage(index).then(source => {
        if (closed || ticket !== page.request || !page.element.isConnected) return;
        const fragment = markdownContent(source);
        for (const code of fragment.querySelectorAll<HTMLElement>('pre > code.language-mermaid')) {
          const holder = node('div', 'mermaid-diagram', 'Rendering diagram…');
          code.parentElement?.replaceWith(holder);
          pending.set(holder, code);
          diagrams.observe(holder);
        }
        page.element.replaceChildren(fragment);
        page.element.style.minHeight = '';
        page.ready = true;
      }).catch(error => {
        if (!closed && ticket === page.request && page.element.isConnected) {
          page.element.replaceChildren(node('p', 'error', String(error)));
        }
      });
    }
  }, { root: host, rootMargin: '140px' });
  return {
    update(index: MarkdownPage[], load: (page: number) => Promise<string>) {
      epoch++;
      fetchPage = load;
      if (!index.length) {
        for (const page of pages) viewport.unobserve(page.element);
        pages = [];
        article.replaceChildren(node('p', 'muted', 'No Markdown content.'));
        return;
      }
      for (const page of [...pages.slice(index.length), ...pages.slice(0, index.length).filter((page, i) => page.key !== index[i].key)]) {
        viewport.unobserve(page.element);
        for (const holder of page.element.querySelectorAll('.mermaid-diagram')) diagrams.unobserve(holder);
      }
      const next = index.map(({ key, lines }, i) => {
        let page = pages[i];
        if (!page || page.key !== key) {
          const element = node('section', 'markdown-page');
          element.style.minHeight = `${Math.max(28, lines * 20)}px`;
          page = { key, element, ready: false, request: -1 };
        }
        byElement.set(page.element, { page, index: i });
        if (!page.ready) {
          page.request = -1;
          viewport.unobserve(page.element);
          viewport.observe(page.element);
        }
        return page;
      });
      if (next.length !== pages.length || next.some((page, i) => page !== pages[i])) {
        article.replaceChildren(...next.map(page => page.element));
      }
      pages = next;
    },
    close() { closed = true; viewport.disconnect(); diagrams.disconnect(); article.remove(); },
  };
}

export async function exportMarkdown(source: string): Promise<string> {
  const article = node('article', 'markdown-preview');
  article.append(markdownContent(source, true));
  for (const code of article.querySelectorAll<HTMLElement>('pre > code.language-mermaid')) {
    const holder = node('div', 'mermaid-diagram');
    code.parentElement?.replaceWith(holder);
    await diagram(code, holder, 'export');
  }
  return article.outerHTML;
}

export function exportDocument(filename: string, content: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${escapeHtml(filename)}.html</title>
  <style>
${css.trimEnd()}
  </style>
</head>
<body class="document-export-page">
  <main class="document-export">${content}</main>
</body>
</html>
`;
}
