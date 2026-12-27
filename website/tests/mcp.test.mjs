// The MCP server for the docs (mcp/), with a small made-up website behind it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { answers, instructions, LIMIT, tools } from '../mcp/answers.mjs';
import { full, make } from '../mcp/build.mjs';
import { dataFrom, server, siteFrom } from '../mcp/server.mjs';
import { markdown, sections } from '../mcp/text.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const read = (file) => readFileSync(path.join(repo, file), 'utf8').replaceAll('\r', '');
const RAW = 'https://raw.githubusercontent.com/cindermod/cinder/main/';
const long = `# Long\n\nThe beginning.\n\n${Array.from({ length: 40 }, (_, i) => `## Part ${i}\n\n${'Many words. '.repeat(100)}`).join('\n\n')}`;
const made = (more = {}) =>
  make({
    read: (file) => (file === 'docs/colours.md' ? '# Themes\n\nColours, see [install](install.md#start) and [here](#two).\n\n## Two\n\nText.\n' : file === 'docs/long.md' ? long : read(file)),
    pages: {
      '': { address: '/docs', html: '<h1>Plugin reference</h1><p>Look things up.</p>' },
      data: {
        address: '/docs-data',
        html: '<h1>Events</h1><p>See <a href="/docs#x">this</a>.</p><section id="m"><h2><code>@api/Fake</code></h2><p>A module.</p><section class="part" id="s"><h3><code>sendThing</code><span class="tag next">from the next version</span><a class="anchor" href="#s" aria-label="Link">#</a></h3><p>Sends a thing.</p></section></section>',
      },
    },
    chapters: { 'dev-events': { html: '<div class="course"><aside aria-label="Chapters"><a href="/developers">Guide</a></aside><article><h1>Count messages</h1><p>With flux.</p></article></div>' } },
    api: [
      [['sendThing'], '@api/Fake', '/docs-data#s', '<h3><code>sendThing</code></h3><p>Sends a thing.</p>'],
      [['flux'], 'fields', '/docs-fields#flux', '<p><code>flux</code>: events.</p>'],
    ],
    plugins: [['Wave', 'Waves hello', ['Ported', 'Unconfirmed', 'Unavailable'], ['a1']], ['ReadAloud', 'Reads messages', ['Ported', 'Ported', 'Partial'], ['b2']]],
    notes: { Wave: { privacy: [], security: [] }, ReadAloud: { privacy: ['Sends text to a voice service.'], security: ['Opens a port.'] } },
    missing: [['CustomCss', 'Phoenix has no CSS.']],
    folders: { Wave: 'wave', ReadAloud: 'readAloud' },
    release: { released: true, version: '1.0.0', systems: ['windows'] },
    agents: '# Cinder for AI agents\n\nRead this.\n\n## Out of scope\n\nTokens.\n',
    guides: ['docs/colours.md', 'docs/long.md', 'docs/plugin-status.md'],
    changelog: {
      planned: { version: '1.0.2', items: [[{ kind: 'bold', text: 'A campfire', to: '' }, { kind: 'text', text: ' on the page.', to: '' }]] },
      released: [{ version: '1.0.0', date: '2026-01-02', day: '2 January 2026', parts: [
        { title: 'New', texts: [], items: [[{ kind: 'text', text: 'The first one, ', to: '' }, { kind: 'link', text: 'install it', to: '/install' }]] }] }],
    },
    ...more,
  });
const data = made();
const able = answers(data);
const open = { pages: new Set(), plugins: new Set(), notes: {} };

test('the page as Markdown', () => {
  const html =
    '<h1>A &amp; b</h1><p>One <strong>two</strong> <code>x &lt; y</code> <a href="#z">z</a></p><ul><li>a<ul><li>b</li></ul></li></ul><ol start="3"><li>c</li><li>d</li></ol>' +
    '<figure class="listing"><figcaption>Example</figcaption><pre tabindex="0"><code><span class="tok-keyword">if</span> (a)\n  # b</code></pre></figure>' +
    '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table><div class="byte-lab" hidden><div>x</div></div><p>End</p>';
  assert.equal(
    markdown(html, '/docs-data'),
    '# A & b\n\nOne **two** `x < y` [z](https://cinder.inimi.dev/docs-data#z)\n\n- a\n\n  - b\n\n3. c\n4. d\n\nExample:\n\n```\nif (a)\n  # b\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nEnd',
  );
  assert.throws(() => markdown('<p>a</p><video></video>'), /Unknown tag <video>/);
  assert.throws(() => markdown('<p>&copy;</p>'), /Unknown entity/);
  assert.throws(() => markdown('<ul><li>a'), /not complete/);
  const parts = sections('# A\n\na\n\n## `B` {group: x}\n\nb\n\n```sh\n# not one\n```\n\n### C\n\nc\n\n## D\n\nd');
  assert.deepEqual(parts.map(({ title }) => title), ['A', 'B', 'C', 'D']);
  assert.match(parts[1].text, /not one[^]*### C\n\nc$/);
  assert.doesNotMatch(parts[1].own, /### C/);
});

test('the data has the pages, and nothing it shouldn’t', () => {
  assert.deepEqual(data.docs.map(({ name }) => name), ['docs', 'docs-data', 'dev-events', 'agents', 'changelog', 'colours', 'long']);
  assert.match(data.docs[5].text, new RegExp(`\\(${RAW}docs/install.md#start\\) and \\[here\\]\\(${RAW}docs/colours.md#two\\)`));
  assert.equal(data.plugins[1].source, 'https://github.com/cindermod/cinder/tree/v1.0.0/runtime/plugins/readAloud');
  assert.doesNotMatch(JSON.stringify(data), /"a1"|"b2"|Chapters/);
  assert.match(full(data), /^# All of Cinder's docs in one file[^]*From https:\/\/cinder\.inimi\.dev\/docs-data\n\n# Events/);
  assert.throws(() => made({ guides: ['docs/colours.md', 'website/colours.md'], read: () => '# T\n' }), /Two docs/);
});

test('the example of start_here is complete and passes Cinder’s own check', { timeout: 120000 }, () => {
  assert.doesNotMatch(data.start, /@@/);
  // The same files as in the developer guide: check_examples.py runs the test that belongs to it.
  const plugin = read('website/examples/plugins/wave/index.ts').replaceAll('\r', '').trim();
  assert.ok(data.start.includes(plugin));
  assert.ok(data.start.includes(read('website/examples/test/wave_test.mjs').replaceAll('\r', '').trim()));
  const folder = mkdtempSync(path.join(tmpdir(), 'cinder-mcp-'));
  const file = path.join(folder, 'index.ts');
  writeFileSync(file, plugin);
  try {
    const { ok, profiles } = JSON.parse(execFileSync(process.execPath, [path.join(repo, 'runtime/tools/check-plugin.mjs'), '--json', file], { encoding: 'utf8' }));
    assert.ok(ok);
    assert.equal(profiles.filter(({ label, status }) => /Windows|macOS|Linux/.test(label) && status === 'starts').length >= 3, true);
  } finally {
    unlinkSync(file);
    rmdirSync(folder);
  }
  // What it tells to read and to run exists.
  for (const [, file] of data.start.matchAll(/node (runtime\/tools\/\S+)/g)) assert.ok(read(file));
  for (const [, name] of data.start.matchAll(/read_doc "([^"]+)"/g))
    assert.ok(/^docs-/.test(name) ? read(`website/docs/pages/${name.slice(5)}.md`) : read(`docs/${name}.md`), name);
  assert.ok(sections(read('docs/writing-plugins.md')).some(({ title }) => title === 'Privacy and security notes'));
  assert.ok(sections(read('AGENTS.md')).some(({ title }) => title === 'Out of scope'));
});

test('the tools ask for plain texts only', () => {
  assert.deepEqual(tools.map(({ name }) => name).sort(), Object.keys(able).sort());
  for (const { name, description, inputSchema, annotations } of tools) {
    assert.match(name, /^[a-z_]+$/);
    assert.ok(description.length < 400);
    assert.ok(annotations.readOnlyHint);
    for (const one of Object.values(inputSchema.properties)) assert.deepEqual(Object.keys(one), ['type', 'description']);
  }
  for (const [name] of instructions.matchAll(/\b[a-z]+_[a-z]+\b/g)) assert.ok(Object.hasOwn(able, name), name);
});

test('search_docs and read_doc', () => {
  assert.match(able.search_docs({ query: 'sends a thing' }, open), /name "docs-data", section "sendThing - from the next version"/);
  assert.throws(() => able.search_docs({ query: 'zebra' }, open), /Nothing matches these words[^]*- colours: Themes/);
  assert.throws(() => able.search_docs({ query: '?!' }, open), /any words/);
  assert.match(able.read_doc({ name: 'Colours' }, open), /^From https:\/\/raw[^]*# Themes/);
  assert.match(able.read_doc({ name: 'agents', section: '## out of scope' }, open), /Tokens\.$/);
  assert.throws(() => able.read_doc({ name: '../../etc/passwd' }, open), /no page with this name[^]*- docs-data: Events/);
  assert.throws(() => able.read_doc({ name: '__proto__' }, open), /no page/);
  assert.throws(() => able.read_doc({ name: 'colours', section: 'Two things' }, open), /Did you mean Two\?/);
  const text = able.read_doc({ name: 'long' }, open);
  assert.match(text, /This page is long[^]*- Part 39[^]*The beginning/);
  assert.ok(text.length < 10000);
  const whole = able.read_doc({ name: 'long', section: 'Long' }, open);
  assert.ok(whole.length <= LIMIT && /Cut here/.test(whole));
});

test('get_api, list_plugins and get_plugin', () => {
  assert.match(able.get_api({ name: '`SendThing()`' }, open), /^From "@api\/Fake" \(https:\/\/cinder\.inimi\.dev\/docs-data#s\)[^]*Sends a thing/);
  assert.match(able.get_api({ name: '@api/Fake sendThing' }, open), /Sends a thing/);
  assert.match(able.get_api({ name: '@api/fake' }, open), /^Module @api\/Fake: sendThing[^]*A module/);
  assert.match(able.get_api({ name: 'flux.MESSAGE_CREATE' }, open), /^Kind: fields/);
  assert.throws(() => able.get_api({ name: 'sendThings' }, open), /doesn’t have anything with this name[^]*Did you mean sendThing\?/);
  assert.throws(() => able.get_api({ name: 'constructor' }, open), /doesn’t have anything with this name/);
  assert.match(able.list_plugins({}, open), /Cinder 1\.0\.0 is out for Windows\. 2 plugins:[^]*- Wave: Waves hello \(Windows: Ported, macOS: Unconfirmed, Linux: Unavailable\)/);
  assert.match(able.list_plugins({ query: 'MESSAGES reads' }, open), /1 plugins:\n\n- ReadAloud/);
  assert.throws(() => able.list_plugins({ query: 'zebra' }, open), /None of Cinder’s plugins/);
  assert.match(able.get_plugin({ name: 'readaloud' }, open), /Privacy: Sends text to a voice service\.[^]*Security: Opens a port\.[^]*tree\/v1\.0\.0\/runtime\/plugins\/readAloud/);
  assert.match(able.get_plugin({ name: 'Wave' }, open), /Privacy: the plugin declares nothing/);
  assert.match(able.get_plugin({ name: 'customcss' }, open), /doesn't have CustomCss\. Phoenix has no CSS/);
  assert.throws(() => able.get_plugin({ name: 'Wav' }, open), /Did you mean Wave\?/);
});

test('the changelog has every version, and the plans of the moment', () => {
  const read = (planned, able_ = able) => able_.read_doc({ name: 'changelog' }, planned === undefined ? open : { ...open, planned });
  assert.match(read(), /^From https:\/\/cinder\.inimi\.dev\/changelog\n\n# Cinder changelog\n\n## Planned for Cinder 1\.0\.2\n\nThis isn’t out yet\. These are plans: they can change[^]*- \*\*A campfire\*\* on the page\.\n\n## Cinder 1\.0\.0\n\n2 January 2026\n\n### New\n\n- The first one, \[install it\]\(https:\/\/cinder\.inimi\.dev\/install\)$/);
  const own = { version: '1.1.0', items: ['**Zebras** everywhere'] };
  assert.match(read(own), /Planned for Cinder 1\.1\.0[^]*- \*\*Zebras\*\* everywhere/);
  assert.doesNotMatch(read(own), /campfire/);
  for (const none of [null, { ...own, version: '1.0.0' }]) assert.doesNotMatch(read(none), /Planned|Zebras|campfire/);
  assert.match(able.search_docs({ query: 'zebras planned' }, { ...open, planned: own }), /name "changelog", section "Planned for Cinder 1\.1\.0"/);
  assert.throws(() => able.search_docs({ query: 'campfire' }, { ...open, planned: null }), /Nothing matches/);
  assert.match(able.read_doc({ name: 'changelog', section: 'Planned for Cinder 1.0.2' }, open), /campfire/);
  // Data from before the changelog, and a file that everybody can read.
  const older = answers({ ...data, planned: undefined, docs: data.docs.filter(({ name }) => name !== 'changelog') });
  assert.throws(() => read(undefined, older), /no page with this name/);
  assert.doesNotMatch(full(data), /campfire/);
  assert.match(full(data), /What is planned next is on https:\/\/cinder\.inimi\.dev\/changelog/);
});

test('what the owner hides isn’t here, and their own words are', () => {
  const site = { pages: new Set(['docs']), plugins: new Set(['Wave']), notes: { ReadAloud: 'My words' } };
  assert.doesNotMatch(able.list_plugins({}, site), /Wave|Reads messages/);
  assert.match(able.get_plugin({ name: 'ReadAloud' }, site), /My words/);
  assert.throws(() => able.get_plugin({ name: 'wave' }, site), (error) => !/Did you mean Wave/.test(error.message));
  assert.throws(() => able.read_doc({ name: 'docs-data' }, site), (error) => !/docs-data:/.test(error.message));
  assert.throws(() => able.search_docs({ query: 'thing' }, site), /Nothing matches/);
  assert.throws(() => able.get_api({ name: 'flux' }, site), /isn’t available/);
  assert.match(able.read_doc({ name: 'colours' }, site), /Colours/);
  assert.throws(() => able.list_plugins({}, { ...open, pages: new Set(['library']) }), /None of Cinder’s plugins/);
});

// ---- the server ----
async function started(t, more = {}) {
  const http = server({ data: () => ({ cinder: '1.0.0', able }), ...more });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => (http.closeAllConnections(), http.close()));
  const { port } = http.address();
  const post = async (body, headers = {}) => {
    const answer = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    });
    const text = await answer.text();
    return { status: answer.status, headers: answer.headers, body: text ? JSON.parse(text) : undefined };
  };
  const now = (method, params = {}, headers = {}, meta = {}) =>
    post(
      { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, ...meta } } },
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': method, ...(params.name && { 'Mcp-Name': params.name }), ...headers },
    );
  return { port, post, now };
}
const code = ({ status, body }) => [status, body.error?.code];

test('the protocol of 2026-07-28', async (t) => {
  const { now, post } = await started(t);
  const found = await now('server/discover');
  assert.equal(found.status, 200);
  assert.match(found.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(found.body.result.supportedVersions, ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26']);
  assert.equal(found.body.result.resultType, 'complete');
  assert.equal(found.body.result._meta['io.modelcontextprotocol/serverInfo'].name, 'cinder-docs');
  const all = await now('tools/list');
  assert.equal(all.body.result.tools.length, 6);
  assert.ok(all.body.result.ttlMs > 0 && all.body.result.cacheScope === 'public');
  const wave = await now('tools/call', { name: 'get_plugin', arguments: { name: 'Wave' } });
  assert.match(wave.body.result.content[0].text, /Waves hello/);
  assert.equal(wave.body.result.isError, false);
  const coded = await now('tools/call', { name: 'start_here' }, { 'Mcp-Name': `=?base64?${btoa('start_here')}?=` });
  assert.match(coded.body.result.content[0].text, /^# Write a plugin/);
  // What doesn't fit together.
  assert.deepEqual(code(await now('tools/list', {}, { 'Mcp-Method': 'tools/call' })), [400, -32020]);
  assert.deepEqual(code(await now('tools/list', {}, { 'MCP-Protocol-Version': '2025-11-25' })), [400, -32020]);
  assert.deepEqual(code(await now('tools/call', { name: 'start_here' }, { 'Mcp-Name': 'get_api' })), [400, -32020]);
  assert.deepEqual(code(await now('tools/list', {}, {}, { 'io.modelcontextprotocol/clientCapabilities': undefined })), [400, -32602]);
  const old = await now('tools/list', {}, { 'MCP-Protocol-Version': '1900-01-01' }, { 'io.modelcontextprotocol/protocolVersion': '1900-01-01' });
  assert.deepEqual([...code(old), old.body.error.data.requested], [400, -32022, '1900-01-01']);
  assert.deepEqual(code(await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'MCP-Protocol-Version': '2026-07-28' })), [400, -32602]);
  assert.deepEqual(code(await now('resources/list')), [404, -32601]);
  assert.deepEqual(code(await now('initialize')), [404, -32601]);
  assert.deepEqual(code(await now('tools/call', { name: 'nothing' })), [400, -32602]);
});

test('the older protocols', async (t) => {
  const { post } = await started(t);
  const hello = (protocolVersion) => post({ jsonrpc: '2.0', id: 'a', method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'x', version: '1' } } });
  for (const version of ['2025-11-25', '2025-06-18', '2025-03-26']) {
    const { status, headers, body } = await hello(version);
    assert.deepEqual([status, body.id, body.result.protocolVersion, body.result.instructions], [200, 'a', version, instructions]);
    assert.equal(headers.get('mcp-session-id'), null);
    const as = { 'MCP-Protocol-Version': version };
    const ready = await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, as);
    assert.deepEqual([ready.status, ready.body], [202, undefined]);
    assert.deepEqual((await post({ jsonrpc: '2.0', id: 2, method: 'ping' }, as)).body, { jsonrpc: '2.0', id: 2, result: {} });
    assert.equal((await post({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, as)).body.result.resultType, undefined);
    const wrong = await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_plugin', arguments: { name: 'Nope' } } }, as);
    assert.deepEqual([wrong.status, wrong.body.result.isError], [200, true]);
    assert.deepEqual(code(await post({ jsonrpc: '2.0', id: 5, method: 'prompts/list' }, as)), [200, -32601]);
  }
  assert.equal((await hello('2024-11-05')).body.result.protocolVersion, '2025-11-25');
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 200);
  assert.deepEqual(code(await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'MCP-Protocol-Version': 'x' })), [400, -32022]);
  // Only the oldest one may send several at once.
  const two = [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, 5];
  const many = await post(two);
  assert.deepEqual([many.status, many.body.length, many.body[1].error.code], [200, 2, -32600]);
  assert.equal((await post([two[1]])).status, 202);
  assert.equal((await post(two, { 'MCP-Protocol-Version': '2025-11-25' })).status, 400);
  assert.equal((await post(Array(11).fill(two[0]))).status, 400);
  assert.equal((await post([])).status, 400);
});

test('broken requests', async (t) => {
  const { port, post } = await started(t);
  assert.deepEqual(code(await post('{')), [400, -32700]);
  for (const body of ['5', 'null', '"x"', {}, { jsonrpc: '1.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: null, method: 'ping' }, { jsonrpc: '2.0', id: {}, method: 'ping' }, { jsonrpc: '2.0', id: 1, result: {} }])
    assert.deepEqual(code(await post(body)), [400, -32600], JSON.stringify(body));
  assert.deepEqual(code(await post({ jsonrpc: '2.0', id: 1, method: 'ping', params: [1] })), [400, -32602]);
  const call = async (name, args) => (await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).body;
  for (const [name, args, said] of [
    ['get_plugin', undefined, /needs name/], ['get_plugin', { name: ' ' }, /needs name/], ['get_plugin', { name: 5 }, /must be text/],
    ['get_plugin', { name: 'a'.repeat(201) }, /at most 200/], ['get_plugin', { path: '/etc' }, /takes name/], ['get_plugin', [1], /must be an object/],
    ['start_here', { a: 'b' }, /takes nothing/],
  ]) {
    const { result } = await call(name, args);
    assert.ok(result.isError);
    assert.match(result.content[0].text, said);
  }
  for (const name of ['__proto__', 'constructor', undefined, 5]) assert.equal((await call(name)).error.code, -32602);
  assert.equal((await fetch(`http://127.0.0.1:${port}/mcp`)).status, 405);
  assert.equal((await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'DELETE' })).headers.get('allow'), 'POST');
  const page = await fetch(`http://127.0.0.1:${port}/mcp`, { headers: { Accept: 'text/html,*/*;q=0.8' }, redirect: 'manual' });
  assert.deepEqual([page.status, page.headers.get('location')], [303, 'https://cinder.inimi.dev/developers#ai']);
  assert.equal((await fetch(`http://127.0.0.1:${port}/mcp`, { headers: { Accept: 'text/event-stream' } })).status, 405);
  assert.equal((await fetch(`http://127.0.0.1:${port}/etc`, { method: 'POST' })).status, 404);
  assert.equal((await post('{}', { 'Content-Type': 'text/plain' })).status, 415);
  // A browser sends an Origin.
  const from = (origin) =>
    new Promise((resolve) => request({ port, host: '127.0.0.1', path: '/mcp', method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' } }, (res) => (res.resume(), resolve(res.statusCode))).end('{"jsonrpc":"2.0","id":1,"method":"ping"}'));
  assert.deepEqual([await from('https://example.org'), await from('null'), await from('https://cinder.inimi.dev')], [403, 403, 200]);
});

test('too much', async (t) => {
  let time = 0;
  const { port, post } = await started(t, { rate: 1, burst: 4, now: () => time });
  assert.equal((await post(JSON.stringify({ a: 'x'.repeat(70000) }))).status, 413);
  // The same without saying the size first.
  const status = await new Promise((resolve, reject) => {
    const req = request({ port, host: '127.0.0.1', path: '/mcp', method: 'POST', headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' } }, (res) => (res.resume(), resolve(res.statusCode)));
    req.on('error', reject);
    for (let i = 0; i < 9; i++) req.write('x'.repeat(8000));
    req.end();
  });
  assert.equal(status, 413);
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  assert.deepEqual([(await post(ping)).status, (await post(ping)).status], [200, 200]);
  const stop = await post(ping);
  assert.deepEqual([stop.status, stop.headers.get('retry-after')], [429, '5']);
  time = 1000;
  assert.equal((await post(ping)).status, 200);
});

test('a mistake in the program says nothing about it', async (t) => {
  const broken = { ...able, start_here: () => { throw new Error('C:/secret/place'); } };
  const { post } = await started(t, { data: () => ({ cinder: '1', able: broken }) });
  const { status, body } = await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'start_here' } });
  assert.deepEqual([status, body.error], [500, { code: -32603, message: 'Internal error' }]);
});

test('a visitor who doesn’t finish is sent away', async (t) => {
  const http = server({ data: () => ({ cinder: '1', able }) });
  assert.ok(http.requestTimeout <= 10000 && http.headersTimeout <= 5000 && http.maxConnections === 100 && http.timeout <= 15000);
  http.requestTimeout = http.headersTimeout = 200;
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => (http.closeAllConnections(), http.close()));
  const socket = connect(http.address().port, '127.0.0.1');
  socket.write('POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{');
  const [said] = await once(socket, 'data');
  assert.match(String(said), /^HTTP\/1\.1 408/);
  socket.destroy();
});

test('new data and the owner’s settings', async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'cinder-mcp-'));
  const file = path.join(folder, 'mcp.txt');
  t.after(() => (unlinkSync(file), rmdirSync(folder)));
  const said = [];
  assert.equal(dataFrom(file, (text) => said.push(text)).data(), undefined);
  assert.doesNotMatch(said.join(), /cinder-mcp-/);
  writeFileSync(file, JSON.stringify(data));
  const held = dataFrom(file);
  assert.equal(held.data().cinder, '1.0.0');
  writeFileSync(file, JSON.stringify({ ...data, cinder: '1.0.10' }));
  held.look();
  assert.equal(held.data().cinder, '1.0.10');
  writeFileSync(file, '{');
  held.look();
  assert.equal(held.data().cinder, '1.0.10');

  let answer = [200, { settings: { hiddenPages: ['docs', 5], hiddenPlugins: ['Wave'], pluginNotes: { ReadAloud: 'Mine', Other: 7 } } }];
  const asked = [];
  const site = createServer((req, res) => {
    asked.push([req.method, req.url, req.headers.host]);
    res.writeHead(answer[0], { Location: '/elsewhere' }).end(typeof answer[1] === 'string' ? answer[1] : JSON.stringify(answer[1]));
  });
  site.listen(0, '127.0.0.1');
  await once(site, 'listening');
  t.after(() => site.close());
  const none = [];
  const settings = siteFrom(site.address().port, (text) => none.push(text));
  await settings.look();
  const good = { pages: new Set(['docs']), plugins: new Set(['Wave']), notes: { ReadAloud: 'Mine' }, planned: undefined };
  assert.deepEqual(settings.site(), good);
  const points = [{ start: 'A', text: 'b' }, { start: 'C', text: ', d' }];
  for (const [planned, expected] of [
    [{ show: 'own', version: '1.0.2', points }, { version: '1.0.2', items: ['**A** b', '**C**, d'] }],
    [{ show: 'none', version: '', points: [] }, null],
    ...[{ show: 'built' }, { show: 'own', version: 'x', points }, { show: 'own', version: '1.0.2', points: [5] }, 'own'].map((one) => [one, undefined]),
  ]) {
    answer = [200, { settings: { hiddenPages: [], planned } }];
    await settings.look();
    assert.deepEqual(settings.site().planned, expected, JSON.stringify(planned));
  }
  answer = [200, { settings: { hiddenPages: ['docs', 5], hiddenPlugins: ['Wave'], pluginNotes: { ReadAloud: 'Mine', Other: 7 } } }];
  await settings.look();
  for (answer of [[500, ''], [303, ''], [200, '{'], [200, { settings: 5 }], [200, 'x'.repeat(1100000)]]) {
    await settings.look();
    assert.deepEqual(settings.site(), good); // the last good answer stays
  }
  assert.deepEqual(none, []);
  assert.deepEqual(new Set(asked.map(String)), new Set(['GET,/api/site,cinder.inimi.dev']));
  const never = siteFrom(site.address().port, (text) => none.push(text));
  await never.look();
  assert.equal(never.site(), undefined);
  assert.match(none[0], /nothing is hidden/);
});
