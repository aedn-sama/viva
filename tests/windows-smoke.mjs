import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const temp = await mkdtemp(join(tmpdir(), 'viewmosch-cdp-'));
const server = createServer().listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address();
await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
const binary = resolve(process.argv[2] ?? 'src-tauri/target/release/view-mosch.exe');
const app = spawn(binary, [], {
  env: {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: join(temp, 'profile'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  },
  stdio: 'ignore',
});
const finished = once(app, 'exit');
const powershell = script => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000 });
const requestClose = () => powershell(`
  if (-not [Diagnostics.Process]::GetProcessById(${app.pid}).CloseMainWindow()) { exit 1 }
`);
const waitForExit = async () => {
  const code = await Promise.race([finished.then(([code]) => code), delay(6000, 'timeout', { ref: false })]);
  assert.equal(code, 0, 'The main window must close and the application must exit');
};
let socket;
smoke: try {
  let target;
  for (let attempt = 0; attempt < 120 && !target; attempt++) {
    try {
      const tabs = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
      target = tabs.find(tab => tab.url.includes('tauri.localhost'));
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
    if (!target) await new Promise(resolve => setTimeout(resolve, 125));
  }
  assert(target?.webSocketDebuggerUrl, 'viewMosch WebView2 did not start');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });

  const pending = new Map();
  let id = 0;
  const errors = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description);
    if (message.id) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(message.error);
      else resolve(message.result);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  };
  const waitFor = async (label, condition, milliseconds = 6000) => {
    const cutoff = Date.now() + milliseconds;
    while (Date.now() < cutoff) {
      if (await evaluate(condition)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(label + ': ' + JSON.stringify(await evaluate(`[document.querySelector('.status')?.textContent, document.querySelector('.viewer-host')?.textContent.slice(0,500)]`)));
  };
  const input = text => send('Input.insertText', { text });
  const el = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = selector => evaluate(`${el(selector)}.click()`);
  const key = (key, selector = '.viewer-host') => evaluate(`${el(selector)}.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true }))`);
  const update = (selector, value, event = 'input') => evaluate(`{ const field = ${el(selector)}; field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event(${JSON.stringify(event)}, {bubbles:true})); }`);
  const status = `document.querySelector('.status-state')?.textContent`;
  const tabs = `document.querySelector('.tab.active')`;
  const add = () => click('.add-tab');
  const load = async text => { await add(); await input(text); };

  await send('Runtime.enable');
  await waitFor('startup', `${status} === 'ready'`);
  if (process.env.VIEWMOSCH_TEST_CLEAN_CLOSE === '1') {
    requestClose();
    await waitForExit();
    console.log('The Windows close button exits a clean workspace');
    break smoke;
  }
  await input('{"first":{"label":"café 😀"},"second":[3,4]}');
  await waitFor('JSON detection', `${tabs}.textContent.includes('.json') && !!document.querySelector('.tree-row:nth-child(3)')`);
  const punctuation = await evaluate(`[...document.querySelectorAll('.cm-content span')]
    .filter(span => span.textContent === ':' || span.textContent === ',')
    .map(span => ({
      text: span.textContent,
      classes: span.className,
      decoration: getComputedStyle(span).textDecorationLine,
    }))`);
  assert(punctuation.some(token => token.text === ':'));
  assert(punctuation.some(token => token.text === ','));
  assert(punctuation.every(token => token.decoration === 'none'), JSON.stringify(punctuation));
  await key('ArrowDown');
  await key('ArrowRight');
  await waitFor('tree expansion', `document.querySelector('.viewer-host').textContent.includes('label')`);
  await update('[aria-label="Search mode"]', 'JSONPath', 'change');
  await update('[aria-label="Search document"]', '$.first.label');
  await waitFor('JSONPath', `document.querySelector('.match-count').value === '1 / 1'`);
  await update('[aria-label="Search mode"]', 'Text', 'change');
  await update('[aria-label="Search document"]', 'café 😀');
  await waitFor('UTF-16 text search', `document.querySelector('.match-count').value === '1 / 1'`);
  await click('[aria-label="Toggle replace"]');
  await update('[aria-label="Replace with"]', 'updated');
  await click('[aria-label="Replace all"]');
  await waitFor('replace and incremental reparse', `document.querySelector('.cm-content').textContent.includes('updated') && ${status} === 'ready'`);
  await click('[aria-label="Pretty Print"]');
  await waitFor('pretty print', `document.querySelectorAll('.cm-line').length > 2 && ${status} === 'ready'`);
  await click('.tab.active .format-badge');
  await update('#format-input', 'plain');
  await key('Enter', '#format-input');
  await waitFor('Manual format selection', `${tabs}.textContent.includes('.txt') && document.querySelector('.preview-pane').hidden && ${status} === 'ready'`);
  await evaluate(`${el('.cm-content')}.focus()`);
  await input(' ');
  await waitFor('Manual format survives editing', `${tabs}.textContent.includes('.txt') && ${status} === 'ready'`);
  await click('.tab.active .format-badge');
  await update('#format-input', '.jso');
  assert.equal(await evaluate(`document.querySelector('#format-suggestions .format-option').textContent`), 'JSON.json');
  await key('Escape', '#format-input');
  assert(await evaluate(`document.activeElement.matches('.tab.active .format-badge')`));
  await click('.tab.active .format-badge');
  await update('#format-input', 'auto');
  await click('#format-suggestions [role="option"]');
  await waitFor('Return to auto detection', `${tabs}.textContent.includes('.json') && !document.querySelector('.preview-pane').hidden && ${status} === 'ready'`);
  console.log('Clickable format badge, autocomplete, keyboard selection and auto detection');
  console.log('JSON, tree navigation, Unicode search, replacement, pretty print');
  await update('[aria-label="Search document"]', '');

  await load('<root xmlns="urn:demo"><item code="01">Café</item><item code="02" /></root>');
  await waitFor('XML tree', `document.querySelector('.viewer-host').textContent.includes('@xmlns')`);
  await update('[aria-label="Search mode"]', 'XPath', 'change');
  await update('[aria-label="Search document"]', '//*[local-name()="item"]/@code');
  await waitFor('XPath', `document.querySelector('.match-count').value === '1 / 2'`);
  await update('[aria-label="Search document"]', '');
  console.log('XML attributes and XPath');

  await load('Name;Value;Notes\r\nAlice;1;"Line A\r\nLine B"\r\nBob;2;Last');
  await waitFor('CSV', `document.querySelector('.viewer-host').textContent.includes('Alice') && document.querySelector('[aria-label="CSV delimiter"]').value === ';'`);
  await key('ArrowDown');
  await key('ArrowRight');
  await waitFor('CSV keyboard selection', `document.querySelector('.csv-cell.current')?.textContent === '1'`);
  await update('[aria-label="CSV delimiter"]', ',', 'change');
  await waitFor('CSV delimiter override', `document.querySelector('.csv-cell')?.textContent === 'Name;Value;Notes'`);
  console.log('CSV delimiter detection, multiline fields, selection and override');

  await load('# Dashboard\n\n~~deleted text~~\n\n| Key | Value |\n| --- | --- |\n| one | two |\n\n```mermaid\nflowchart LR\nA-->B\n```');
  await waitFor('Markdown table and Mermaid SVG', `!!document.querySelector('.markdown-preview table') && !!document.querySelector('.mermaid-diagram svg')`, 15000);
  assert(await evaluate(`[...document.querySelectorAll('.cm-content span')]
    .some(span => span.textContent.includes('deleted text') && getComputedStyle(span).textDecorationLine === 'line-through')`));
  console.log('JSON punctuation is undecorated and Markdown strikethrough renders');
  await click('.pane-switches button:last-child');
  await waitFor('Centered standalone Markdown preview', `(() => {
    const host = document.querySelector('.viewer-host');
    const page = document.querySelector('.markdown-preview').getBoundingClientRect();
    return !document.querySelector('.panes.split') &&
      Math.abs(page.left - host.getBoundingClientRect().left - (host.clientWidth - page.width) / 2) < 1;
  })()`);
  await click('.mermaid-diagram button');
  await waitFor('Enlarged Mermaid diagram', `document.querySelector('.diagram-dialog[open] svg')?.clientWidth >
    document.querySelector('.mermaid-diagram svg').clientWidth`);
  await click('.diagram-dialog button');
  await waitFor('Diagram closed', `!document.querySelector('.diagram-dialog')`);
  await click('.pane-switches button:last-child');
  console.log('Centered Markdown preview and Mermaid enlargement');
  const source = '<!doctype html><meta charset="utf-8"><style>@media print{ @page{margin:14mm} }</style><h1>viewMosch print verification</h1>';
  const pdfPath = join(temp, 'verification.pdf');
  await evaluate(`window.__TAURI_INTERNALS__.invoke('save_pdf', {path: ${JSON.stringify(pdfPath)}, source:${JSON.stringify(source)}})`);
  assert.equal((await readFile(pdfPath)).toString('ascii', 0, 5), '%PDF-');
  console.log('Native headless print produced a PDF');

  const csvPath = join(temp, 'large.csv');
  await writeFile(csvPath, 'A;B;C;D;E;F;G;H;I;J\r\n' + Array.from({ length: 100_000 }, (_, i) => `row-${i};1;2;3;4;5;6;7;8;tail\r\n`).join(''));
  // Direct IPC verifies native read and the actual windowed CSV index without automating a system file dialog.
  const measurement = await evaluate(`(async () => {
    const run = window.__TAURI_INTERNALS__.invoke;
    const {name,source} = await run('read_file', {path:${JSON.stringify(csvPath)}});
    const result = await run('parse', {id: 9000, revision:1, name, input:{kind:'full',text:source}});
    const data = await run('csv_slice', {id:9000,revision:1,rows:[99999,100001],columns:[8,10]});
    await run('release',{id:9000});
    return {result, data};
  })()`);
  assert.equal(measurement.result.units, 100001);
  assert.deepEqual(measurement.data, [['8', 'tail'], ['8', 'tail']]);
  console.log('100,001-record CSV indexed in', measurement.result.elapsed.toFixed(1), 'ms');
  const drop = path => evaluate(`window.__TAURI_INTERNALS__.invoke('plugin:event|emit_to',{target:{kind:'AnyLabel',label:'main'},event:'tauri://drag-drop',payload:{paths:[${JSON.stringify(path)}],position:{x:40,y:40}}})`);
  await drop(csvPath);
  await waitFor('CSV drop and render', `${tabs}.textContent.includes('large.csv') && document.querySelectorAll('.csv-cell').length > 20`, 15000);
  await evaluate(`${el('.viewer-host')}.scrollTop=99980*28`);
  await waitFor('CSV window at end of file', `[...document.querySelectorAll('.csv-index')].some(row=>row.textContent==='100001')`);
  const cells = await evaluate(`document.querySelectorAll('.csv-cell').length`);
  assert(cells < 500);
  assert(await evaluate(`!${el('[aria-label="Copy"]')}.disabled`));
  for (const width of [650, 950, 1300]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    assert(await evaluate(`document.querySelector('#app').scrollWidth <= window.innerWidth`), `Horizontal overflow at ${width}px`);
  }
  await send('Emulation.clearDeviceMetricsOverride');
  console.log('100,001-record CSV drag event and virtualization:', cells, 'mounted cells');

  const logPath = join(temp, 'production.log');
  const logRow = '2026-12-09T15:51:32Z;INFO;consumer;' + JSON.stringify({
    topic: 'orders', msg: 'received', kafkamessage: JSON.stringify({
      specversion: '1.0', type: 'order.created', data: { customer: 'Alice' },
    }),
  });
  const warning = '2026-12-09T15:51:33Z WARN slow worker';
  const failure = '2026-12-09T15:51:34Z ERROR worker failed\r\n    at process (worker.js:42)';
  await writeFile(logPath, [logRow, warning, failure, ...Array(55000).fill(warning)].join('\r\n'));
  await drop(logPath);
  await waitFor('Log file and virtualization', `${tabs}.textContent.includes('production.log') && ${el('.log-count')}?.textContent.startsWith((55003).toLocaleString() + ' of ' + (55003).toLocaleString())`, 15000);
  assert(await evaluate(`document.querySelectorAll('.log-row').length < 100`));
  await waitFor('Full virtual log height', `${el('.log-stream .row-canvas')}.offsetHeight === 55003 * 28`);
  await evaluate(`${el('.log-stream')}.scrollTop=${el('.log-stream')}.scrollHeight`);
  await waitFor('Last log entry', `[...document.querySelectorAll('.log-id')].some(row=>row.textContent==='55004')`);
  await click('.log-levels .level-error');
  await waitFor('Log level filter', `${el('.log-count')}.textContent.startsWith('1 of') && ${el('.log-row')}?.textContent.includes('worker failed')`);
  await click('.log-row');
  assert.match(await evaluate(`${el('.log-inspector-body')}.textContent`), /worker\.js:42/);
  await click('[aria-label="Raw"]');
  assert.equal(await evaluate(`${el('.log-inspector-body pre')}.textContent`), failure);
  await click('[aria-label="Copy raw"]');
  await waitFor('Log copy', `${status} === 'Copied to clipboard'`);
  await click('[aria-label="Close log details"]');
  await click('.log-levels .level-error');
  await update('[aria-label="Filter by topic"]', 'orders', 'change');
  await update('[aria-label="Search log summaries and structured data"]', 'Alice');
  await waitFor('Nested log search and topic filter', `${el('.log-count')}.textContent.startsWith('1 of') && ${el('.log-row')}?.textContent.includes('order.created')`);
  await click('.log-row');
  await evaluate(`[...document.querySelectorAll('.log-field summary')].find(item => item.textContent.startsWith('kafkamessage')).click()`);
  await waitFor('Nested log inspector', `${el('.log-inspector-body')}.textContent.includes('specversion')`);
  await click('.log-filters input[type=checkbox]');
  await update('[aria-label="Search log summaries and structured data"]', '^unmatched$');
  await waitFor('Log regular expression excludes entries', `${el('.log-count')}.textContent.startsWith('0 of')`);
  await update('[aria-label="Search log summaries and structured data"]', 'customer.*Alice');
  await waitFor('Log regular expression', `${el('.log-count')}.textContent.startsWith('1 of')`);
  await update('[aria-label="Search log summaries and structured data"]', '[');
  await waitFor('Invalid log expression', `${el('.log-count')}.matches('.error')`);
  for (const width of [650, 950, 1300]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    assert(await evaluate(`document.querySelector('#app').scrollWidth <= window.innerWidth`), `Log overflow at ${width}px`);
  }
  await send('Emulation.clearDeviceMetricsOverride');
  console.log('55,003 log entries, virtual scroll, level/topic filters, nested search, raw/structured inspector and clipboard');

  const markdownPath = join(temp, 'long.md');
  await writeFile(markdownPath, '# Long preview\n\n' + Array.from({ length: 270 }, (_, i) => `Paragraph ${i}\n\n`).join(''));
  await drop(markdownPath);
  await waitFor('First Markdown page', `!!document.querySelector('.markdown-page h1')`);
  assert.equal(await evaluate(`document.querySelector('.markdown-preview').textContent.includes('Paragraph 269')`), false);
  await evaluate(`${el('.viewer-host')}.scrollTop=${el('.viewer-host')}.scrollHeight`);
  await waitFor('Last Markdown page', `document.querySelector('.markdown-preview').textContent.includes('Paragraph 269')`);
  console.log('Long Markdown preview loads later pages on scroll');

  const textPath = join(temp, 'line-endings.txt');
  await writeFile(textPath, 'alpha\r\nbeta\ngamma');
  await drop(textPath);
  await waitFor('Mixed-ending document', `${tabs}.textContent.includes('line-endings.txt') && ${status}==='ready'`);
  await update('[aria-label="Search document"]', '\\r\\n');
  await waitFor('Exact CRLF query', `document.querySelector('.match-count').value === '1 / 1'`);
  await update('[aria-label="Replace with"]', '\\r');
  await click('[aria-label="Replace all"]');
  await waitFor('Replace only line ending', `document.querySelector('.match-count').value === '0 matches' && !!document.querySelector('.tab.active .unsaved')`);
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{ctrlKey:true,key:'s',bubbles:true}))`);
  await waitFor('Native save Ctrl+S', `${status}==='saved'`);
  assert.equal(await readFile(textPath, 'utf8'), 'alpha\rbeta\ngamma');
  await update('[aria-label="Search document"]', '');
  console.log('Mixed line endings, escaped CRLF replacement and Ctrl+S');

  const diff = await evaluate(`(async () => {
    const run = window.__TAURI_INTERNALS__.invoke;
    const common = Array.from({length:20},(_,i)=>'same '+i+'\\n').join('');
    const meta = await run('compare',{id:9001,left:{kind:'text',text:common+'before\\n'},right:{kind:'text',text:common+'after\\n'}});
    const rows = await run('diff_slice',{id:9001,collapsed:true,start:0,count:20});
    await run('release',{id:9001});
    return {meta,rows};
  })()`);
  assert.equal(diff.meta.changes, 1);
  assert(diff.rows.some(row => row.hidden === 14));
  assert(diff.rows.at(-1).left.parts.some(part => part.emphasis));
  console.log('Diff inline changes and collapse');
  const common = Array.from({ length: 20 }, (_, i) => `common ${i}\n`).join('');
  await load(common + 'old value\n');
  await waitFor('Left comparison input', `${status}==='ready'`);
  const left = await evaluate(`${tabs}.querySelector('.tab-name').textContent`);
  await load(common + 'new value\n');
  await waitFor('Right comparison input', `${status}==='ready'`);
  await evaluate(`${tabs}.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:40,clientY:100}))`);
  await evaluate(`[...document.querySelectorAll('.context-menu button')].find(button=>button.textContent===${JSON.stringify('Compare with ' + left)}).click()`);
  await waitFor('Side-by-side comparison tab', `${tabs}.textContent.includes('diff') && !!document.querySelector('.diff-emphasis')`);
  await click('[aria-label="Next change"]');
  await waitFor('Diff change navigation', `!!document.querySelector('.diff-current')`);
  assert(await evaluate(`document.querySelector('.diff-hidden').textContent.includes('14 unchanged')`));
  console.log('Comparison context menu, diff tab and next change');

  const tabName = '.tab.active .tab-name';
  for (const [fixture, expected, format] of [
    ['First line: launch\nSecond line', 'First line launch', 'txt'],
    ['{"product":"Catalog","count":2}', 'product Catalog', 'json'],
    ['{"field":{}}', 'field', 'json'],
    ['{"items":[{"kind":"gift"}]}', 'items', 'json'],
    ['"Team, region";Owner\nFrance;Ana', 'Team region', 'csv'],
    ['Introduction\n\n# Release C#\n\n~~~text\nexample\n~~~\n\n| A | B |\n| --- | --- |', 'Release C', 'md'],
    ['2026-12-09T15:51:32Z;INFO;Worker;{"topic":"orders"}', 'topic orders', 'log'],
  ]) {
    await load(fixture);
    await waitFor('Filename suggestion for ' + format, `document.querySelector('${tabName}')?.textContent === ${JSON.stringify(expected)} && ${tabs}.textContent.includes('.${format}')`);
  }

  const filenameInput = '[aria-label="Filename"]';
  const point = await evaluate(`(() => {
    const rect = ${el('.tab.active .tab-label')}.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  for (const clickCount of [1, 2]) {
    await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount });
    await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount });
  }
  assert.equal(await evaluate(`${el(filenameInput)}?.value`), 'topic orders');
  await update(filenameInput, 'Billing events.log');
  await key('Enter', filenameInput);
  assert.equal(await evaluate(`${el(tabName)}.textContent`), 'Billing events.log');
  await key('F2', '.tab.active .tab-label');
  await update(filenameInput, 'discard this name');
  await key('Escape', filenameInput);
  assert.equal(await evaluate(`${el(tabName)}.textContent`), 'Billing events.log');
  await evaluate(`${el('.cm-content')}.focus()`);
  await input(' ');
  await waitFor('Custom filename survives a reparse', `${status} === 'ready' && ${el(tabName)}.textContent === 'Billing events.log'`);
  console.log('Format-based names, double-click editing, F2, Escape and name persistence');

  await drop(textPath);
  await waitFor('Original document before Save As', `${tabs}.textContent.includes('line-endings.txt') && ${status} === 'ready'`);
  await key('F2', '.tab.active .tab-label');
  await update(filenameInput, 'renamed-copy.txt');
  await key('Enter', filenameInput);
  const renamedPath = join(temp, 'renamed-copy.txt');
  await evaluate(`(() => {
    const fetch = window.fetch;
    const saveDialog = window.__TAURI_INTERNALS__.convertFileSrc('plugin:dialog|save', 'ipc');
    window.fetch = (url, options) => {
      if (url !== saveDialog) return fetch(url, options);
      window.fetch = fetch;
      window.testSaveDefaultPath = JSON.parse(options.body).options.defaultPath;
      return Promise.resolve(new Response(JSON.stringify(${JSON.stringify(renamedPath)}), {
        headers: { 'Content-Type': 'application/json', 'Tauri-Response': 'ok' },
      }));
    };
  })()`);
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{ctrlKey:true,key:'s',bubbles:true}))`);
  await waitFor('Save As finishes with the new name', `${status} === 'saved' && ${el(tabName)}.textContent === 'renamed-copy.txt'`);
  assert.equal(await evaluate('window.testSaveDefaultPath'), renamedPath);
  assert.equal(await readFile(renamedPath, 'utf8'), 'alpha\rbeta\ngamma');
  assert.equal(await readFile(textPath, 'utf8'), 'alpha\rbeta\ngamma');
  console.log('Renamed tab supplies the Save As filename and writes a new file');

  assert.deepEqual(errors, []);
  assert(await evaluate(`!!document.querySelector('.tab .unsaved')`));
  requestClose();
  await waitFor('Unsaved close confirmation', `!!document.querySelector('.close-dialog[open]')`);
  await click('.close-dialog [aria-label="Cancel"]');
  await waitFor('Cancel leaves the workspace open', `!document.querySelector('.close-dialog[open]')`);
  requestClose();
  await waitFor('Repeated close confirmation', `!!document.querySelector('.close-dialog[open]')`);
  await click('.close-dialog [aria-label="Discard and close"]');
  await waitForExit();
  console.log('The Windows close button respects Cancel and exits after confirming discard');
} finally {
  socket?.close();
  app.kill();
  await finished;
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
