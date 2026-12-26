// What we tell people and AIs about the MCP server: the same tools and the same address everywhere.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { address, aiTools } from '../mcp/clients.mjs';
import { instructions, tools } from '../mcp/answers.mjs';
import { server } from '../mcp/server.mjs';

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').replaceAll('\r', '');
const { tools: list } = JSON.parse(read('website/mcp/tools.json'));
const lines = (text) => [...text.matchAll(/^- `([a-z_]+)`: (.+)$/gm)].map(([, name, short]) => [name, short]);
const names = list.map(({ name }) => name);

test('the docs page, AGENTS.md and llms.txt have the tools of the server', () => {
  const all = list.map(({ name, short }) => [name, short]);
  assert.deepEqual(tools.map(({ name }) => name), names);
  assert.deepEqual(lines(read('docs/mcp.md')), all);
  const agents = read('AGENTS.md').split('## Look things up\n')[1].split('\n## ')[0];
  assert.deepEqual([...agents.matchAll(/`([a-z]+_[a-z]+)`/g)].map(([, name]) => name).sort(), [...names].sort());
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const code = 'import sys, tempfile, pathlib, build\nwith tempfile.TemporaryDirectory() as d:\n build.for_agents(pathlib.Path(d))\n sys.stdout.buffer.write((pathlib.Path(d) / "llms.txt").read_bytes())';
  const llms = execFileSync(python, ['-B', '-c', code], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' }).replaceAll('\r', '');
  assert.deepEqual(lines(llms.split('## MCP server\n')[1].split('\n## ')[0]), all);
  for (const text of [read('docs/mcp.md'), agents, llms, ...aiTools.map(({ copy }) => copy)]) assert.ok(text.includes(address));
  assert.equal(new URL(address).pathname, '/mcp');
});

test('the steps for each AI tool are complete, and say nothing about the ones we didn’t try', () => {
  assert.equal(new Set(aiTools.map(({ id }) => id)).size, aiTools.length);
  for (const { id, name, steps, copy, what } of aiTools) {
    assert.ok(id && name && steps.length && copy && what, id);
    if (copy.startsWith('{')) assert.equal(JSON.parse(copy).mcpServers.cinder.url, address);
  }
  assert.doesNotMatch(read('docs/mcp.md') + read('website/components/AiTools.tsx') + JSON.stringify(aiTools), /works with/i);
  assert.ok(instructions.includes(names[0]) && server);
});
