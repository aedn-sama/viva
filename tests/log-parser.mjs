import assert from 'node:assert/strict';
import { parseLog } from '../src/logs.ts';

const event = {
  specversion: '1.0', type: 'order.created', source: '/orders', id: '1',
  data: JSON.stringify({ order: JSON.stringify({ items: '[1,2]' }) }),
};
const hybrid = '2026-12-09T15:51:32Z;WARN;consumer;' + JSON.stringify({
  topic: 'orders', partition: 2, offset: 13, kafkamessage: JSON.stringify(event),
});
const trace = '2026-12-09 15:51:33 [ERROR] failed\r\n  at process (main.js:42)\r\nCaused by: timeout\r\n{bad json';
const lines = [
  hybrid,
  trace,
  '{"time":1796831494000,"level":30,"msg":"started"}',
  '{"Timestamp":"2026-12-09T15:51:35Z","Level":"Warning","Message":"serilog"}',
  '{"time":"2026-12-09T15:51:36Z","stream":"stderr","log":"Docker error\\n    at main()\\n"}',
  '2026-12-09T15:51:37.123456789Z stdout P hello ',
  '2026-12-09T15:51:37.123456790Z stdout F world',
  'ts=2026-12-09T15:51:38Z level=info caller=main.go msg="started process"',
  '<34>1 2026-12-09T15:51:39Z host service 42 ID47 [meta value="1"] failure',
  'Dec  9 15:51:40 host sshd[1]: accepted',
  '127.0.0.1 - - [09/Dec/2026:15:51:41 +0100] "GET /home HTTP/1.1" 404 12',
  '2026/12/09 15:51:42 [error] 12#12: upstream failed',
  '[Wed Dec  9 15:51:43.123456 2026] [core:error] code AH001',
  'REPORT RequestId: abcd Duration: 12 ms',
];
const entries = [...parseLog(lines.join('\r\n'))];
assert.deepEqual(entries.map(row => row.format), [
  'dsv-json', 'plain-log', 'ndjson', 'ndjson', 'ndjson', 'k8s-cri', 'logfmt',
  'syslog', 'syslog', 'clf', 'clf', 'clf', 'plain-log',
]);
assert.equal(entries[0].timestamp, '2026-12-09T15:51:32.000Z');
assert.equal(entries[0].summary, 'order.created');
assert.equal(entries[0].topic, 'orders');
assert.equal(entries[0].source, 'consumer');
assert(entries[0].badges.includes('partition:offset=2:13'));
assert.deepEqual(entries[0].structuredData.kafkamessage.data.order.items, [1, 2]);
assert.equal(entries[1].raw, trace);
assert.equal(entries[1].level, 'ERROR');
assert.match(entries[1].stack, /Caused by: timeout/);
assert.equal(entries[2].id, 5);
assert.equal(entries[2].level, 'INFO');
assert.equal(entries[3].level, 'WARN');
assert.equal(entries[4].level, 'ERROR');
assert.equal(entries[5].summary, 'hello world');
assert.equal(entries[6].summary, 'started process');
assert.equal(entries[7].level, 'FATAL');
assert.equal(entries[8].source, 'sshd[1]');
assert.equal(entries[9].timestamp, '2026-12-09T14:51:41.000Z');
assert(entries[9].badges.includes('404'));
assert.equal(entries[10].source, 'Nginx');
assert.equal(entries[11].source, 'core');
assert.equal(entries[12].structuredData.requestId, 'abcd');

for (const separator of ['|', '\t']) {
  assert.equal([...parseLog(['2026-12-09T15:51:32Z', 'INFO', 'service', '{"message":"ok"}'].join(separator))][0].format, 'dsv-json');
}
const eventExport = '{\n "logStreamName":"stream",\n "events":[\n  {"timestamp":1796831494000,"message":"ok","eventId":"x"},\n  {"timestamp":1796831495000,"message":"done"}\n ]\n}';
const exported = [...parseLog(eventExport)];
assert.equal(exported.length, 2);
assert.equal(exported[0].source, 'stream');
assert.equal(exported[0].id, 3);
assert.equal(exported[0].raw, '{"timestamp":1796831494000,"message":"ok","eventId":"x"}');
const insights = [...parseLog('[[{"field":"@message","value":"hello"},{"field":"@timestamp","value":"2026-12-09T15:51:32Z"}]]')];
assert.equal(insights[0].summary, 'hello');
assert.equal(insights[0].timestamp, '2026-12-09T15:51:32.000Z');

const [cloud] = parseLog('{"@timestamp":"2026-12-09T15:51:32Z","@logStream":"production","@message":"REPORT RequestId: abcd Duration: 12 ms"}');
assert.equal(cloud.level, 'INFO');
assert(cloud.badges.includes('request=abcd'));
assert.equal(cloud.source, 'production');
const wrapped = Array.from({ length: 5 }).reduce(value => JSON.stringify({ nested: value }), '{"last":true}');
const [depth] = parseLog(JSON.stringify({ payload: wrapped }));
assert.equal(typeof depth.structuredData.payload.nested.nested.nested.nested, 'string');

const kafkaEvent = {
  specversion: '1.0', type: 'net.stg-darwincx.event.financial-item.opened',
  source: 'dcx-ledger-consumer', time: '2026-12-09T15:51:31.623Z',
  datacontenttype: 'application/json', data: { amount: 10.7, currency: 'EUR', account_name: null },
};
const encodedEvent = JSON.stringify(kafkaEvent);
for (const kafkamessage of [encodedEvent, JSON.stringify(encodedEvent), JSON.stringify(encodedEvent).slice(1, -1)]) {
  const raw = '2026-12-09T15:51:32.272Z;info;Consumer;' + JSON.stringify({
    topic: 'financial-item-opened-local', partition: 0, offset: '0',
    kafkamessage, additional: { results: [JSON.stringify('[{"valid":true}]'), '{broken'] },
  });
  const [row] = parseLog(raw);
  assert.equal(row.raw, raw);
  assert.equal(row.summary, kafkaEvent.type);
  assert.deepEqual(row.structuredData.kafkamessage, kafkaEvent);
  assert.deepEqual(row.structuredData.additional.results, [[{ valid: true }], '{broken']);
}

const count = 55_000;
const large = '2026-12-09T15:51:32Z INFO one\n'.repeat(count);
const start = performance.now();
assert.equal([...parseLog(large)].length, count);
console.log(`Log parser passed. Indexed ${count} lines in ${Math.round(performance.now() - start)} ms.`);
