import { basicSetup, EditorView } from 'codemirror';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { type ChangeSet, Compartment, EditorSelection, EditorState, type Text } from '@codemirror/state';
import { drawSelection, keymap, lineNumbers, rectangularSelection } from '@codemirror/view';
import { Language, StreamLanguage, syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { json } from '@codemirror/lang-json';
import { xml } from '@codemirror/lang-xml';
import { sql } from '@codemirror/lang-sql';
import { markdown } from '@codemirror/lang-markdown';
import { yaml } from '@codemirror/lang-yaml';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { javascript } from '@codemirror/legacy-modes/mode/javascript';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';

export type Format = 'json' | 'json5' | 'jsonl' | 'xml' | 'csv' | 'md' | 'yaml' | 'toml' | 'sql' | 'abap' | 'txt';

const abap = StreamLanguage.define({
  token(stream) {
    if ((stream.sol() && stream.eat('*')) || stream.eat('"')) { stream.skipToEnd(); return 'comment'; }
    if (stream.match(/^(?:'(?:''|[^'])*'|`(?:``|[^`])*`)/)) return 'string';
    if (stream.match(/^(?:\d+(?:\.\d+)?)/)) return 'number';
    if (stream.match(/^(?:REPORT|CLASS|PUBLIC|PRIVATE|SECTION|METHODS?|ENDMETHOD|ENDCLASS|DATA|TYPES|CONSTANTS|IF|ELSEIF|ELSE|ENDIF|LOOP|ENDLOOP|SELECT|FROM|WHERE|INTO|TABLE|WRITE|FORM|ENDFORM|FUNCTION|ENDFUNCTION|IMPORTING|EXPORTING|RETURNING|VALUE|NEW|TYPE|LIKE|ENDSELECT|TRY|CATCH|ENDTRY)\b/i)) return 'keyword';
    if (!stream.eatWhile(/[\w-]/)) stream.next();
    return null;
  },
});

const languages: Record<Format, Language | null> = {
  json: json().language, json5: StreamLanguage.define(javascript), jsonl: json().language,
  xml: xml().language, csv: null, md: markdown().language, yaml: yaml().language,
  toml: StreamLanguage.define(toml), sql: sql().language, abap, txt: null,
};

const styles = [
  { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword], class: 'ͼ6' },
  { tag: [tags.tagName, tags.deleted, tags.invalid], class: 'ͼ7' },
  { tag: [tags.propertyName, tags.attributeName, tags.function(tags.variableName)], class: 'ͼ8' },
  { tag: [tags.number, tags.bool, tags.null], class: 'ͼ9' },
  { tag: [tags.punctuation, tags.separator, tags.bracket], class: 'ͼa' },
  { tag: [tags.typeName, tags.className], class: 'ͼb' },
  { tag: [tags.operator, tags.escape, tags.regexp], class: 'ͼc' },
  { tag: tags.comment, class: 'ͼd' },
  { tag: [tags.heading, tags.strong], class: 'ͼe' },
  { tag: tags.emphasis, class: 'ͼf' },
  { tag: tags.strikethrough, class: 'ͼg' },
  { tag: [tags.link, tags.url], class: 'ͼh' },
  { tag: tags.annotation, class: 'ͼi' },
  { tag: tags.atom, class: 'ͼj' },
  { tag: [tags.string, tags.attributeValue], class: 'ͼk' },
  { tag: tags.variableName, class: 'ͼl' },
];

export const colors = tagHighlighter(styles);
const language = new Compartment();
const features = new Compartment();
const largeEditor = [lineNumbers(), history(), drawSelection(), keymap.of([...defaultKeymap, ...historyKeymap])];
const columns = new Compartment();
const theme = EditorView.theme({}, { dark: true });
export const eol = (text: string) => text.includes('\r\n') ? '\r\n' : text.includes('\r') && !text.includes('\n') ? '\r' : '\n';
export const normalize = (text: string) => text.replace(/\r\n?/g, '\n');

export class LineBreaks {
  private constructor(
    readonly preferred: string,
    private readonly endings: readonly string[] | null,
    private readonly extra: readonly number[],
  ) {}

  static read(text: string, preferred = eol(text)): LineBreaks {
    const mixed = preferred === '\r\n' ? /(?<!\r)\n|\r(?!\n)/ : preferred === '\r' ? /\n/ : /\r/;
    if (!mixed.test(text)) return new LineBreaks(preferred, null, []);
    return LineBreaks.from(preferred, Array.from(text.matchAll(/\r\n|\r|\n/g), match => match[0]));
  }

  private static from(preferred: string, endings: string[]): LineBreaks {
    if (endings.every(ending => ending === preferred)) return new LineBreaks(preferred, null, []);
    const extra = [0];
    for (const ending of endings) extra.push(extra[extra.length - 1] + ending.length - 1);
    return new LineBreaks(preferred, endings, extra);
  }

  slice(text: Text, from = 0, to = text.length): string {
    if (!this.endings) return text.sliceString(from, to, this.preferred);
    const parts = text.sliceString(from, to).split('\n');
    const start = text.lineAt(from).number - 1;
    return parts.map((part, i) => i + 1 === parts.length ? part : part + this.endings?.[start + i]).join('');
  }

  edit(original: Text, changes: ChangeSet): LineBreaks {
    if (!this.endings) return this;
    const endings: string[] = [];
    let last = 0;
    changes.iterChanges((from, to, _newFrom, _newTo, insert) => {
      const first = original.lineAt(from).number - 1;
      const end = original.lineAt(to).number - 1;
      for (let i = last; i < first; i++) endings.push(this.endings?.[i] ?? this.preferred);
      for (let i = 1; i < insert.lines; i++) endings.push(this.preferred);
      last = end;
    });
    for (let i = last; i < this.endings.length; i++) endings.push(this.endings[i]);
    return LineBreaks.from(this.preferred, endings);
  }

  offset(text: Text, units: number): number {
    if (!this.endings && this.preferred.length === 1) return units;
    const before = (line: number) => this.endings ? this.extra[line - 1] : line - 1;
    let lo = 1;
    let hi = text.lines;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (text.line(mid).from + before(mid) <= units) lo = mid;
      else hi = mid - 1;
    }
    return Math.min(text.line(lo).to, units - before(lo));
  }

  equals(other: LineBreaks): boolean {
    if (this === other) return true;
    if (!this.endings || !other.endings) return !this.endings && !other.endings && this.preferred === other.preferred;
    return this.endings.length === other.endings.length && this.endings.every((ending, i) => ending === other.endings?.[i]);
  }
}

export function editorState(document: string, format: Format, onEdit: (changes: ChangeSet) => void): EditorState {
  return EditorState.create({
    doc: document,
    extensions: [
      features.of(document.length >= 10_000_000 ? largeEditor : basicSetup),
      theme, language.of(languages[format]?.extension ?? []), columns.of([]),
      syntaxHighlighting(HighlightStyle.define(styles)),
      EditorState.allowMultipleSelections.of(true),
      EditorView.updateListener.of(update => { if (update.docChanged) onEdit(update.changes); }),
    ],
  });
}

export function configureEditor(view: EditorView, format: Format, large: boolean) {
  view.dispatch({ effects: [
    language.reconfigure(languages[format]?.extension ?? []),
    features.reconfigure(large ? largeEditor : basicSetup),
  ] });
}

export function setColumns(view: EditorView, enabled: boolean) {
  view.dispatch({ effects: columns.reconfigure(enabled ? rectangularSelection({ eventFilter: event => event.button === 0 }) : []) });
}

export function select(view: EditorView, from: number, to = from, focus = false) {
  const size = view.state.doc.length;
  view.dispatch({
    selection: EditorSelection.single(Math.min(size, from), Math.min(size, to)),
    effects: EditorView.scrollIntoView(Math.min(size, from), { y: 'center' }),
  });
  if (focus) view.focus();
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
}

export function highlighted(text: string, format: Format): string {
  const parser = languages[format]?.parser;
  const parts: string[] = [];
  let previous = 0;
  if (parser) {
    const highlight = (source: string) => {
      previous = 0;
      highlightTree(parser.parse(source), colors, (from, to, classes) => {
        if (from > previous) parts.push(escapeHtml(source.slice(previous, from)));
        parts.push(`<span class="${classes}">${escapeHtml(source.slice(from, to))}</span>`);
        previous = to;
      });
      parts.push(escapeHtml(source.slice(previous)));
    };
    if (format === 'jsonl') {
      for (const line of text.split(/(?<=\n)/)) highlight(line);
    } else highlight(text);
  } else parts.push(escapeHtml(text));
  return `<pre class="plain-text-preview"><code class="text-line">${parts.join('')}</code></pre>`;
}

