import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRequest } from '../admin/plan-tools.mjs';
import { defaults } from '../admin/settings.mjs';

const planned = { show: 'own', version: '1.1.0', points: [{ start: 'Windows', text: 'Startup choices' }] };
const built = { version: '1.2.0', items: [[{ kind: 'bold', text: 'Linux' }, { kind: 'text', text: ' Support' }]] };
const site = { release: { released: true, version: '1.0.1' }, built };
function fixture(context = site) {
  const history = [{ revision: 3, at: null, settings: { ...defaults, homeTitle: 'Keep this title' } }];
  const save = settings => {
    history.unshift({ revision: history[0].revision + 1, at: null, settings });
    return history[0];
  };
  const request = message => planRequest({ jsonrpc: '2.0', id: 1, ...message }, history, save, context);
  const call = (name, args) => request({ method: 'tools/call', params: { name, arguments: args } });
  return { history, call, request };
}

test('discovery and reads expose only plan fields', () => {
  const { request, call } = fixture();
  assert.ok(request({ method: 'initialize' }).result.capabilities.tools);
  assert.deepEqual(request({ method: 'tools/list' }).result.tools.map(t => t.name),
    ['read_plans', 'save_plans', 'restore_plans']);
  const data = JSON.parse(call('read_plans').result.content[0].text);
  const effective = { version: '1.2.0', points: [{ start: 'Linux', text: 'Support' }] };
  assert.deepEqual(data, { revision: 3, at: null, planned: defaults.planned, history: [],
    built: effective, visible: effective, hiddenByRelease: false });
});

test('save and restore preserve unrelated changes and reject stale edits', () => {
  const { call, history } = fixture();
  assert.equal(call('save_plans', { revision: 3, planned }).result.isError, false);
  assert.deepEqual(history[0].settings.planned, planned);
  assert.equal(call('save_plans', { revision: 3, planned }).result.isError, true);
  history[0].settings.homeTitle = 'Later title';
  assert.equal(call('restore_plans', { revision: 4, restore: 3 }).result.isError, false);
  assert.deepEqual(history[0].settings.planned, defaults.planned);
  assert.equal(history[0].settings.homeTitle, 'Later title');
  assert.equal(history[0].revision, 5);
});

test('no write from notifications, invalid settings or unknown fields', () => {
  const { call, history, request } = fixture();
  assert.equal(request({ id: undefined, method: 'tools/call',
    params: { name: 'save_plans', arguments: { revision: 3, planned } } }), null);
  assert.ok(call('save_plans', { revision: 3, planned, homeTitle: 'Ignore' }).error);
  assert.ok(call('save_plans', { revision: 3, planned: { ...planned, points: [] } }).result.isError);
  assert.ok(call('restore_plans', { revision: 3, restore: 19 }).result.isError);
  assert.ok(call('edit_site', {}).error);
  assert.equal(history.length, 1);
});

test('saved plans remain editable after the changelog hides a released version', () => {
  const { call } = fixture({ release: { released: true, version: '1.1.0' }, built });
  const answer = JSON.parse(call('save_plans', { revision: 3, planned }).result.content[0].text);
  assert.deepEqual(answer.planned, planned);
  assert.equal(answer.hiddenByRelease, true);
  assert.equal(answer.visible, null);
  assert.equal(answer.built.points[0].start, 'Linux');
});
