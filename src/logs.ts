export const logLevels = ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL', 'UNKNOWN'] as const;
type Level = typeof logLevels[number];
type Json = null | boolean | number | string | Json[] | Fields;
type Fields = { [key: string]: Json };
type Format = 'dsv-json' | 'ndjson' | 'k8s-cri' | 'logfmt' | 'syslog' | 'clf' | 'plain-log';

export type LogEntry = {
  id: number;
  raw: string;
  format: Format;
  timestamp?: string;
  level: Level;
  source?: string;
  topic?: string;
  summary: string;
  badges: string[];
  stack?: string;
  readonly structuredData: Fields;
};

type RecordData = { format: Format; fields: Fields };
const datePattern = String.raw`\d{4}[-/]\d\d[-/]\d\d(?:[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z| ?[+-]\d\d:?\d\d)?)?`;
const cri = new RegExp(`^(${datePattern}) (stdout|stderr) ([FP]) (.*)$`);
const levels = 'TRACE|TRC|DEBUG|DBG|VERBOSE|VRB|INFO|INFORMATION|INF|NOTICE|WARN(?:ING)?|WRN|ERROR|ERR|FATAL|FTL|CRITICAL|CRIT|ALERT|EMERG|PANIC';
const plain = new RegExp(`^\\[?(${datePattern})\\]?\\s*(?:[-|]\\s*)?(?:\\[?(${levels})\\b\\]?[\\s:|-]*)?(.*)$`, 'i');
const leadingLevel = new RegExp(`^\\[?(${levels})\\b\\]?[\\s:|-]+(.*)$`, 'i');
const month = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec';
const syslog3164 = new RegExp(`^(?:<(\\d{1,3})>)?((?:${month}) +\\d{1,2} \\d\\d:\\d\\d:\\d\\d) (\\S+) (?:(\\S+?): )?(.*)$`, 'i');
const syslog5424 = /^<(\d{1,3})>([1-9]\d*) (\S+) (\S+) (\S+) (\S+) (\S+) (-|(?:\[(?:\\.|[^\]\\])*\])+)(?: (.*))?$/;
const access = /^(.*?)\[([^\]]+)\] "([^"]*)" (\d{3}) (\d+|-)(.*)$/;
const apacheError = new RegExp(`^\\[(\\w{3} (?:${month}) +\\d{1,2} [\\d:.]+ \\d{4})\\] \\[([^\\]]+)\\] (.*)$`, 'i');
const nginxError = new RegExp(`^(${datePattern}) \\[([^\\]]+)\\] (.*)$`, 'i');
const lambdaMessage = /^(\S+)\t([^\t]+)\t([A-Z]+)\t(.*)$/;
const kafkaMetadata = /\b(topic|partition|offset|group|groupId)\s*[=:]\s*["']?([\w.-]+)/g;
const lambda = /^(?:(\S+)\s+)?(?:START|END|REPORT) RequestId:\s*(\S+).*$/;
const frame = /^\s*(?:at\s|Caused by:|Suppressed:|Traceback \(|File ".+", line \d+|During handling of the above|The above exception|--- End of|\.\.\. \d+ (?:more|common frames omitted)|stack backtrace:|thread '.+' panicked|note: .*RUST_BACKTRACE|[\w.]+(?:Error|Exception):)/i;

function json(text: string): Json | undefined {
  try { return JSON.parse(text); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}
const object = (value: Json | undefined): value is Fields => value !== null && typeof value === 'object' && !Array.isArray(value);
const scalar = (value: Json | undefined) => typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
const first = (fields: Fields, keys: string[]) => keys.map(key => fields[key]).find(value => value != null && value !== '' && value !== '-');
const pick = (fields: Fields, ...keys: string[]) => scalar(first(fields, keys));

function decodePayload(value: Json | undefined, limit: number): { value: Fields | Json[]; layers: number } | undefined {
  for (let layers = 1; layers <= limit && typeof value === 'string'; layers++) {
    const text = value.trim();
    if (/^[{\[]/.test(text)) {
      const decoded = json(text);
      if (object(decoded) || Array.isArray(decoded)) return { value: decoded, layers };
      // Some producers drop the outer quotes from a JSON-encoded payload.
      if (!text.includes('\\"')) return;
      value = json('"' + text + '"');
    } else if (text.startsWith('"')) {
      value = json(text);
    } else {
      return;
    }
  }
}

function unpack(fields: Fields): Fields {
  const result: Fields = Object.fromEntries(Object.entries(fields));
  const pending: { target: Fields | Json[]; depth: number }[] = [{ target: result, depth: 4 }];
  while (pending.length) {
    const current = pending.pop();
    if (!current) break;
    for (const [key, initial] of Object.entries(current.target)) {
      let value: Json = initial;
      let depth = current.depth;
      const decoded = decodePayload(value, depth);
      if (decoded) {
        value = decoded.value;
        depth -= decoded.layers;
      }
      if (depth && Array.isArray(value)) {
        value = value.slice();
        pending.push({ target: value, depth });
      } else if (depth && object(value)) {
        value = Object.fromEntries(Object.entries(value));
        pending.push({ target: value, depth });
      }
      if (Array.isArray(current.target)) current.target[Number(key)] = value;
      else current.target[key] = value;
    }
  }
  return result;
}

function readRecord(line: string): RecordData | undefined {
  const trimmed = line.trim();
  if (trimmed.startsWith('{')) {
    const fields = json(trimmed);
    if (object(fields)) return { format: 'ndjson', fields };
  } else {
    const brace = line.indexOf('{');
    if (brace > 0) {
      const prefix = line.slice(0, brace).trimEnd();
      const separator = prefix.endsWith(';') ? ';' : prefix.endsWith('|') ? '|' : /\t\s*$/.test(line.slice(0, brace)) ? '\t' : '';
      if (separator) {
        const last = line.slice(0, brace).lastIndexOf(separator);
        const parts = line.slice(0, last).split(separator).map(part => part.trim());
        const payload = json(line.slice(brace));
        if (object(payload)) {
          const [time, severity, source] = parts;
          const header = Object.fromEntries(Object.entries({ timestamp: time, level: severity, source }).filter(([, value]) => value));
          const collision = Object.keys(header).some(key => key in payload) || 'prefix' in payload;
          return { format: 'dsv-json', fields: { ...payload, ...header, prefix: parts, ...(collision ? { payload } : {}) } };
        }
      }
    }
  }
  const container = cri.exec(line);
  if (container) return { format: 'k8s-cri', fields: { time: container[1], stream: container[2], flag: container[3], log: container[4] } };
  if (/^[\w@.-]+=/.test(trimmed)) {
    const pairs = [...trimmed.matchAll(/([\w@.-]+)=("(?:\\.|[^"\\])*"|[^\s"]*)(?:\s+|$)/gy)];
    const last = pairs.at(-1);
    if (pairs.length >= 2 && last && last.index + last[0].length === trimmed.length) {
      return { format: 'logfmt', fields: Object.fromEntries(pairs.map(([, key, value]) => [key, value.startsWith('"') ? json(value) ?? value.slice(1, -1) : value])) };
    }
  }
  const modern = syslog5424.exec(line);
  const legacy = syslog3164.exec(line);
  const severities = ['FATAL', 'FATAL', 'FATAL', 'ERROR', 'WARN', 'INFO', 'INFO', 'DEBUG'];
  if (modern) return { format: 'syslog', fields: { priority: +modern[1], version: +modern[2], level: severities[+modern[1] % 8], timestamp: modern[3], host: modern[4], logger: modern[5], pid: modern[6], messageId: modern[7], structured: modern[8], message: modern[9] ?? '' } };
  if (legacy) return { format: 'syslog', fields: { timestamp: legacy[2], host: legacy[3], logger: legacy[4] ?? legacy[3], ...(legacy[1] ? { priority: +legacy[1], level: severities[+legacy[1] % 8] } : {}), message: legacy[5] } };
  const http = access.exec(line);
  if (http && /^\d{1,2}\/\w{3}\/\d{4}:/.test(http[2])) return { format: 'clf', fields: { client: http[1].trim(), timestamp: http[2], message: http[3], http_status: +http[4], bytes: http[5], extra: http[6].trim() } };
  const apache = apacheError.exec(line);
  if (apache) {
    const [source, level] = apache[2].split(':');
    return { format: 'clf', fields: { timestamp: apache[1], source: level ? source : 'Apache', level: level ?? source, message: apache[3] } };
  }
  const nginx = nginxError.exec(line);
  if (nginx && /^\d+#[^:]+:/.test(nginx[3])) return { format: 'clf', fields: { timestamp: nginx[1], source: 'Nginx', level: nginx[2], message: nginx[3] } };
  const request = lambda.exec(line);
  if (request) return { format: 'plain-log', fields: { ...(request[1] ? { timestamp: request[1] } : {}), source: 'Lambda', requestId: request[2], level: 'INFO', message: line } };
  const cloud = lambdaMessage.exec(line);
  if (cloud && timestamp(cloud[1]) && /^[\da-f-]{36}$/i.test(cloud[2])) {
    return { format: 'plain-log', fields: { timestamp: cloud[1], requestId: cloud[2], level: cloud[3], message: cloud[4], source: 'Lambda' } };
  }
  const dated = plain.exec(line);
  if (dated) return { format: 'plain-log', fields: { timestamp: dated[1], level: dated[2] ?? '', message: dated[3] } };
  const severity = leadingLevel.exec(line);
  if (severity) return { format: 'plain-log', fields: { level: severity[1], message: severity[2] } };
}

function timestamp(value: string | undefined): string | undefined {
  if (!value || value === '-') return undefined;
  let input: string | number = value;
  if (/^\d{10}(?:\.\d+)?$/.test(value)) input = +value * 1000;
  else if (/^\d{13}$/.test(value)) input = +value;
  else if (!/\d/.test(value) || /^\d+$/.test(value)) return undefined;
  else if (/^\d{4}[-/]/.test(value)) {
    input = value.replace(/^(\d{4})\/(\d\d)\/(\d\d)/, '$1-$2-$3').replace(' ', 'T').replace(',', '.').replace(/ (?=[+-]\d)/, '');
  } else {
    input = value.replace(/^(\d{1,2})\/(\w{3})\/(\d{4}):/, '$2 $1 $3 ').replace(/(\d\d:\d\d:\d\d\.\d{3})\d+/, '$1');
    if (new RegExp(`^(?:${month}) +\\d{1,2} \\d\\d:`, 'i').test(value)) input += ` ${new Date().getFullYear()}`;
  }
  const parsed = new Date(input);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function levelOf(fields: Fields): Level {
  const value = pick(fields, 'level', 'severity', 'severityText', 'Level', '@l', 'log.level');
  const named = value?.trim().replace(/^\[|[\]:]+$/g, '').toUpperCase();
  if (named === 'TRACE' || named === 'TRC' || named === 'VERBOSE' || named === 'VRB') return 'TRACE';
  if (named === 'DEBUG' || named === 'DBG' || named === '20') return 'DEBUG';
  if (named === 'INFO' || named === 'INFORMATION' || named === 'INF' || named === 'NOTICE' || named === '30') return 'INFO';
  if (named === 'WARN' || named === 'WARNING' || named === 'WRN' || named === '40') return 'WARN';
  if (named === 'ERROR' || named === 'ERR' || named === '50') return 'ERROR';
  if (named && ['FATAL', 'FTL', 'CRIT', 'CRITICAL', 'ALERT', 'EMERG', 'EMERGENCY', 'PANIC', '60'].includes(named)) return 'FATAL';
  if (named === '10') return 'TRACE';
  const status = Number(scalar(fields.http_status));
  if (status >= 500) return 'ERROR';
  if (status >= 400) return 'WARN';
  if (status >= 100) return 'INFO';
  if (fields.stream === 'stderr') return 'ERROR';
  return 'UNKNOWN';
}

function entry(id: number, raw: string, record: RecordData, continuation: string): LogEntry {
  const { format } = record;
  let { fields } = record;
  const text = pick(fields, 'message', 'msg', '@message', 'log');
  if (text && /\b(?:topic|partition|offset|group(?:Id)?)\s*[=:]/.test(text)) {
    const metadata = Object.fromEntries([...text.matchAll(kafkaMetadata)].map(([, key, value]) => [key, value]));
    const kafka = /\bkafkamessage\s*[=:]\s*(.+)$/i.exec(text);
    if ('topic' in metadata || kafka) fields = { ...metadata, ...(kafka ? { kafkamessage: kafka[1] } : {}), ...fields };
  }
  const message = first(fields, ['msg', 'message', '@message', 'Message', 'RenderedMessage', '@m', 'log', 'event', 'payload']);
  const error = first(fields, ['err', 'error', 'Exception', '@x', 'exception']);
  const stack = [pick(fields, 'stack', 'stacktrace', 'stack_trace') ?? (object(error) ? pick(error, 'stack', 'stacktrace', 'message') : scalar(error)), typeof message === 'string' && /[\r\n]/.test(message.trimEnd()) ? message.trimEnd() : undefined, continuation].filter(Boolean).join('\n');
  const context = [fields];
  if (typeof message === 'string' && (fields['@message'] !== undefined || fields.log !== undefined || fields.logStreamName !== undefined)) {
    const wrapped = readRecord(message.split(/\r\n|\r|\n/, 1)[0].trimStart());
    if (wrapped) context.push(wrapped.fields);
  }
  // Read only envelopes here. Full payload expansion belongs to the inspector or search.
  for (const key of ['kafkamessage', '@message', 'message', 'msg', 'log', 'payload', 'data', 'value']) {
    const value = fields[key];
    const nested = decodePayload(value, 4)?.value ?? value;
    if (object(nested)) {
      context.push(nested);
      for (const name of ['value', 'payload', 'data']) {
        const child = nested[name];
        const decoded = decodePayload(child, 4)?.value ?? child;
        if (object(decoded)) context.push(decoded);
      }
    }
  }
  const meta = (...keys: string[]) => context.map(item => pick(item, ...keys)).find(value => value !== undefined);
  const event = context.find(item => item.specversion === '1.0' && typeof item.type === 'string');
  const topic = meta('topic', 'kafka.topic');
  const partition = meta('partition', 'kafka.partition');
  const offset = meta('offset', 'kafka.offset');
  const badges = [
    topic && `topic=${topic}`, (partition || offset) && `partition:offset=${partition ?? '?'}:${offset ?? '?'}`,
    event && pick(event, 'type'), meta('http_status', 'statusCode', 'http.status_code'),
    meta('group', 'groupId') && `group=${meta('group', 'groupId')}`,
    meta('trace_id', 'traceId', 'trace.id') && `trace=${meta('trace_id', 'traceId', 'trace.id')}`,
    meta('requestId', 'request_id') && `request=${meta('requestId', 'request_id')}`,
  ].filter((value): value is string => Boolean(value));
  const summary = (event ? pick(event, 'type') : undefined)
    ?? scalar(message) ?? meta('type', 'MessageTemplate', '@mt') ?? raw;
  const level = context.map(levelOf).find(value => value !== 'UNKNOWN') ?? 'UNKNOWN';
  return {
    id, raw, format, level,
    timestamp: timestamp(meta('timestamp', '@timestamp', 'time', 'ts', 'Timestamp', '@t')),
    source: meta('logger', 'logger_name', 'SourceContext', 'service', 'service.name', 'container', '@logStream', 'logStreamName', 'source', 'stream', 'host') ?? topic,
    topic, summary: summary.trim().replace(/\s+/g, ' ').slice(0, 360) || '(empty message)', badges, stack: stack || undefined,
    get structuredData() {
      return unpack(continuation ? { ...fields, continuation } : fields);
    },
  };
}

// CloudWatch export envelopes and Insights results contain records rather than lines.
function* exportRecords(source: string): Generator<LogEntry> {
  const beginning = /^\s*\[(?=\s*[\[{])/.exec(source);
  const wrapped = /^\s*\{/.test(source) ? /"(events|logEvents|results)"\s*:\s*\[/.exec(source) : null;
  if (!beginning && !wrapped) return;
  if (wrapped) {
    const data = json(source);
    if (object(data) ? !Array.isArray(data[wrapped[1]]) : !/^\s*\{[^\S\r\n]*[\r\n]/.test(source)) return;
  }
  const start = beginning?.[0].length ?? (wrapped ? wrapped.index + wrapped[0].length : 0);
  // Include non-structural tokens in the scan while ignoring brackets inside strings.
  const scan = /"(?:\\.|[^"\\])*"|[\[\]{}]|[^"\[\]{}]+/g;
  let depth = 0;
  const envelope = wrapped ? source.slice(0, wrapped.index) : '';
  const streamMatch = /"(?:logStreamName|@logStream)"\s*:\s*("(?:\\.|[^"\\])*")/.exec(envelope);
  const stream = streamMatch && json(streamMatch[1]);
  let itemStart = start;
  let line = 0;
  let cursor = 0;
  const breaks = /\r\n|\r|\n/g;
  let nextBreak = breaks.exec(source);
  for (const token of source.slice(start).matchAll(scan)) {
    const value = token[0];
    const index = start + token.index;
    if (value === '[' || value === '{') {
      if (!depth) itemStart = index;
      depth++;
    } else if (value === ']' || value === '}') {
      if (depth === 0) break;
      if (--depth) continue;
      const raw = source.slice(itemStart, index + 1);
      const data = json(raw);
      const fields = object(data) ? data : Array.isArray(data) && data.every(pair => object(pair) && typeof pair.field === 'string')
        ? Object.fromEntries(data.flatMap(pair => object(pair) && typeof pair.field === 'string' ? [[pair.field, pair.value]] : []))
        : undefined;
      if (!fields) continue;
      while (nextBreak && nextBreak.index < itemStart) {
        line++;
        nextBreak = breaks.exec(source);
      }
      yield entry(Math.max(cursor, line), raw, { format: 'ndjson', fields: stream && !fields.logStreamName ? { logStreamName: stream, ...fields } : fields }, '');
      cursor = Math.max(cursor, line) + 1;
    }
  }
}

export function* parseLog(source: string): Generator<LogEntry> {
  const exported = exportRecords(source);
  const first = exported.next();
  if (!first.done) {
    yield first.value;
    yield* exported;
    return;
  }
  const lines = source.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g);
  let group: { id: number; start: number; end: number; bodyEnd: number; record: RecordData } | undefined;
  let id = 0;
  function finish(current: NonNullable<typeof group>) {
    const raw = source.slice(current.start, current.end);
    const merged = current.end > current.bodyEnd ? readRecord(raw.trimStart()) : undefined;
    if (merged && (merged.format === 'ndjson' || merged.format === 'dsv-json')) return entry(current.id, raw, merged, '');
    const continuation = source.slice(current.bodyEnd, current.end).replace(/^(?:\r\n|\r|\n)/, '');
    return entry(current.id, raw, current.record, continuation);
  }
  for (const match of lines) {
    if (!match[0]) break;
    const start = match.index;
    const raw = match[0].replace(/[\r\n]+$/, '');
    const line = id === 0 ? raw.replace(/^\uFEFF/, '') : raw;
    const currentId = id++;
    const record = frame.test(line) ? undefined : readRecord(line.trimStart());
    if (!record && group) {
      if (line.trim()) group.end = start + raw.length;
      continue;
    }
    if (record?.format === 'k8s-cri' && group?.record.fields.flag === 'P'
      && group.record.format === 'k8s-cri' && group.record.fields.stream === record.fields.stream) {
      group.record.fields.log = String(group.record.fields.log) + String(record.fields.log);
      group.record.fields.flag = record.fields.flag;
      group.end = group.bodyEnd = start + raw.length;
      continue;
    }
    if (group) yield finish(group);
    if (line.trim()) group = { id: currentId, start, end: start + raw.length, bodyEnd: start + raw.length, record: record ?? { format: 'plain-log', fields: { message: line } } };
  }
  if (group) yield finish(group);
}
