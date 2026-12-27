// Private tools for the signed-in website owner. Only the planned list crosses this boundary.
import { isOut, pointsOf } from './planned.mjs';
import { plannedLimits, settings } from './settings.mjs';

const object = properties => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});
const revision = { type: 'integer', minimum: 0 };
const word = { type: 'string', maxLength: plannedLimits.text };
const tools = [
  {
    name: 'read_plans',
    description: 'Read the planned list, its visibility and the available revisions.',
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'save_plans',
    description: 'Replace the planned list immediately. Read it first and pass its current revision.',
    inputSchema: object({ revision, planned: object({
      show: { type: 'string', enum: ['built', 'own', 'none'] },
      version: { type: 'string' },
      points: { type: 'array', maxItems: plannedLimits.points, items: object({ start: word, text: word }) },
    }) }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'restore_plans',
    description: 'Restore only the planned list from a saved revision. The change goes live immediately.',
    inputSchema: object({ revision, restore: revision }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
];
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const result = (value, failed = false) => ({
  content: [{ type: 'text', text: failed ? value : JSON.stringify(value) }], isError: failed,
});

export function planRequest(message, history, save, site) {
  const { id, method, params } = message ?? {};
  const error = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (message?.jsonrpc !== '2.0' || typeof method !== 'string') return error(-32600, 'Invalid request');
  if (id === undefined) return null; // notifications never write
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(-32600, 'Invalid id');
  const ok = result => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return ok({
    protocolVersion: '2025-11-25', capabilities: { tools: {} },
    serverInfo: { name: 'cinder-plans', version: '1' },
  });
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools });
  if (method !== 'tools/call') return error(-32601, 'Unknown method');
  const tool = tools.find(t => t.name === params?.name);
  if (!tool) return error(-32602, 'Unknown tool');
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!exact(args, tool.inputSchema.required)) return error(-32602, 'Invalid arguments');
  const current = history[0];
  const snapshot = ({ revision, at, settings }) => ({ revision, at, planned: settings.planned });
  const describe = row => {
    const { planned } = row.settings;
    const { release, built } = site;
    const base = built && !isOut(built.version, release)
      ? { version: built.version, points: pointsOf(built.items) } : null;
    const released = planned.show === 'own' && isOut(planned.version, release);
    const visible = planned.show === 'built' ? base : planned.show === 'none' || released ? null
      : { version: planned.version, points: planned.points };
    return { ...snapshot(row), built: base, visible, hiddenByRelease: released };
  };
  if (tool.name === 'read_plans') return ok(result({
    ...describe(current), history: history.slice(1).map(snapshot),
  }));
  if (args.revision !== current.revision) return ok(result('The site changed. Read the plans again.', true));
  const planned = tool.name === 'save_plans' ? args.planned
    : history.find(h => h.revision === args.restore)?.settings.planned;
  if (!exact(planned, ['show', 'version', 'points'])) return ok(result('Missing or invalid plans.', true));
  let next;
  try {
    next = settings({ ...current.settings, planned });
  } catch {
    return ok(result('Check visibility, version, point lengths and links.', true));
  }
  const response = describe({ ...current, settings: next });
  const saved = save(next);
  return ok(result({ ...response, revision: saved.revision, at: saved.at }));
}
