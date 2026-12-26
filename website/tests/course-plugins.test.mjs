// The plugins that somebody ends up with also work outside of the course: in Cinder's own check and in its test harness.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, unlinkSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BOOT_IMPORTS, bootCinder, bundle } from '../../runtime/test/harness.mjs';
import { levels, shownCode, startCode } from '../course/course.mjs';
import { setText } from '../course/edit.mjs';

const tool = fileURLToPath(new URL('../../runtime/tools/check-plugin.mjs', import.meta.url));
const made = Object.entries(levels).flatMap(([level, { steps }]) => [
  [`${level}: the finished one`, startCode(level, steps.length - 1)],
  ...steps.flatMap((step, i) => (step.aside && step.show?.code ? [[`${level}: ${step.id}`, shownCode(level, i, startCode(level, i))]] : [])),
]);

for (const [name, code] of made)
  test(`${name} passes check-plugin`, { timeout: 120000 }, () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'cinder-course-'));
    const file = path.join(folder, 'plugin.js');
    writeFileSync(file, code);
    try {
      const { profiles } = JSON.parse(execFileSync(process.execPath, [tool, '--json', file], { encoding: 'utf8' }));
      // Phones have less: there it may start with a part of it, or not be looked at yet.
      const computer = profiles.filter(({ label }) => /Windows|macOS|Linux/.test(label));
      assert.ok(computer.length >= 3);
      for (const { label, status, reason } of computer) assert.equal(status, 'starts', `${label}: ${reason}`);
      for (const { label, status, reason } of profiles) assert.match(status, /^(starts|limited|skipped)$/, `${label}: ${reason}`);
    } finally {
      unlinkSync(file);
      rmdirSync(folder);
    }
  });

test('the finished plugins run in the harness', async () => {
  const on = new Set();
  const toasts = [];
  const C = bootCinder({
    now: () => 1000,
    pluginEnabled: (name) => on.has(name),
    settingGet: () => undefined,
    toast: (text) => toasts.push(text),
    hostInfo: () =>
      JSON.stringify({ contract: 1, platform: 'ios', client: 'react-native', features: { 'message.send': 'yes', 'gateway.events': 'yes', 'menu.message': 'yes', clipboard: 'yes', toast: 'yes' } }),
  });
  const plugins = [];
  for (const level of Object.keys(levels)) {
    const { default: plugin } = await bundle({ ts: setText(startCode(level, levels[level].steps.length - 1), 'name', `Plugin-${level}`) }, { imports: BOOT_IMPORTS });
    plugins.push(plugin);
    on.add(plugin.name);
  }
  C.sync();
  const send = (content) => {
    const result = C.http('req:POST /channels/:id/messages', '/channels/1/messages', 0, JSON.stringify({ content }));
    return result === 'CANCEL' ? null : result ? JSON.parse(result).content : content;
  };
  assert.equal(send('hi o/ a -> b  '), 'hi 👋 a → b');
  assert.equal(send('TODO'), null);
  for (const { name } of plugins) assert.ok(JSON.parse(C.messageMenu(name, JSON.stringify({ id: '5', channel_id: '1', content: 'hi', author: { id: '2' } }))).add.length, name);
});
