// The MCP server for Cinder's docs, https://cinder.inimi.dev/mcp. It only reads: no login, no sessions, nothing written, no log of
// what somebody asks. Plain Node without packages.
//   MCP_DATA=/path/to/static/mcp.txt MCP_PORT=... [MCP_SITE_PORT=...] node server.mjs
// It speaks the protocol of 2026-07-28 (https://modelcontextprotocol.io/specification/2026-07-28), where every request stands for itself,
// and the older ones that begin with "initialize".
import { createServer, get } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { answers, call, instructions, Problem, tools } from './answers.mjs';

const MODERN = '2026-07-28';
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26'];
const BATCHES = '2025-03-26'; // the only one of them that allows several messages in one request
const ORIGIN = 'https://cinder.inimi.dev';
const META = 'io.modelcontextprotocol/';
const BODY = 64 * 1024;
const FRESH = { ttlMs: 600000, cacheScope: 'public' };

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
class Refusal extends Error {
  constructor(status, code, message, data) {
    super(message);
    Object.assign(this, { status, error: { code, message, ...(data && { data }) } });
  }
}
const unsupported = (requested) =>
  new Refusal(400, -32022, 'Unsupported protocol version', { supported: [MODERN, ...LEGACY], requested: String(requested).slice(0, 40) });

// A header may carry a value that isn't plain ASCII as =?base64?...?=.
function headerValue(value) {
  const coded = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(value ?? '');
  return coded ? Buffer.from(coded[1], 'base64').toString('utf8') : value;
}

// Which version a request speaks. Throws when its headers and its body don't fit together.
function versionOf(message, headers) {
  const { method, params } = message;
  const header = headers['mcp-protocol-version'];
  const meta = isObject(params?._meta) ? params._meta : {};
  const version = meta[`${META}protocolVersion`];
  if (version === undefined) {
    if (method === 'initialize' || LEGACY.includes(header)) return LEGACY[0];
    if (header === undefined) return BATCHES; // as the specification says for requests without the header
    if (header === MODERN) throw new Refusal(400, -32602, `Missing _meta field ${META}protocolVersion`);
    throw unsupported(header);
  }
  if (header !== version) throw new Refusal(400, -32020, 'Header mismatch: MCP-Protocol-Version must be the same as in _meta');
  if (LEGACY.includes(version)) return version;
  if (version !== MODERN) throw unsupported(version);
  if (!isObject(meta[`${META}clientCapabilities`])) throw new Refusal(400, -32602, `Missing _meta field ${META}clientCapabilities`);
  if (headers['mcp-method'] !== method) throw new Refusal(400, -32020, 'Header mismatch: Mcp-Method must be the method');
  if (method === 'tools/call' && headerValue(headers['mcp-name']) !== params.name)
    throw new Refusal(400, -32020, 'Header mismatch: Mcp-Name must be the name of the tool');
  return MODERN;
}

export function server({ data, site = () => undefined, rate = 50, burst = 200, now = Date.now }) {
  const nothing = { pages: new Set(), plugins: new Set(), notes: {} };
  const info = () => ({ name: 'cinder-docs', title: 'Cinder docs', version: data().cinder, websiteUrl: `${ORIGIN}/developers` });

  function answer({ method, params }, modern) {
    if (method === 'server/discover' && modern) return { supportedVersions: [MODERN, ...LEGACY], capabilities: { tools: {} }, instructions, ...FRESH };
    if (method === 'initialize' && !modern) {
      const wanted = params?.protocolVersion;
      return { protocolVersion: LEGACY.includes(wanted) ? wanted : LEGACY[0], capabilities: { tools: {} }, serverInfo: info(), instructions };
    }
    if (method === 'ping' && !modern) return {};
    if (method === 'tools/list') return { tools, ...(modern && FRESH) };
    if (method !== 'tools/call') throw new Refusal(modern ? 404 : 200, -32601, 'Method not found');
    const tool = tools.find(({ name }) => name === params?.name);
    if (!tool) throw new Refusal(modern ? 400 : 200, -32602, 'Unknown tool');
    try {
      return { content: [{ type: 'text', text: call(tool, params.arguments, data().able, site() ?? nothing) }], isError: false };
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      return { content: [{ type: 'text', text: error.message }], isError: true };
    }
  }

  // The answer to one message: { status, body }, without a body for a notification.
  function handle(message, headers) {
    const id = isObject(message) && (typeof message.id === 'string' || Number.isSafeInteger(message.id)) ? message.id : undefined;
    const reply = (rest) => ({ jsonrpc: '2.0', ...(id !== undefined && { id }), ...rest });
    try {
      if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') throw new Refusal(400, -32600, 'Not a request');
      if (message.params !== undefined && !isObject(message.params)) throw new Refusal(400, -32602, 'params must be an object');
      if (!Object.hasOwn(message, 'id')) return { status: 202 };
      if (id === undefined) throw new Refusal(400, -32600, 'The id must be text or a whole number');
      const modern = versionOf(message, headers) === MODERN;
      const result = answer(message, modern);
      return { status: 200, body: reply({ result: modern ? { resultType: 'complete', ...result, _meta: { [`${META}serverInfo`]: info() } } : result }) };
    } catch (error) {
      if (error instanceof Refusal) return { status: error.status, body: reply({ error: error.error }) };
      return { status: 500, body: reply({ error: { code: -32603, message: 'Internal error' } }) };
    }
  }

  function handleAll(text, headers) {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return { status: 400, body: { jsonrpc: '2.0', error: { code: -32700, message: 'Not JSON' } } };
    }
    const version = headers['mcp-protocol-version'];
    if (!Array.isArray(message) || (version ?? BATCHES) !== BATCHES || !message.length || message.length > 10) return handle(message, headers);
    const all = message.map((one) => handle(one, headers).body).filter(Boolean);
    return all.length ? { status: 200, body: all } : { status: 202 };
  }

  // One brake for all together, so a flood can't keep the machine busy. The one for each visitor is in the web server: this
  // program doesn't look at addresses.
  let tokens = burst;
  let last = now();
  function free() {
    const time = now();
    tokens = Math.min(burst, tokens + (Math.max(0, time - last) / 1000) * rate);
    last = time;
    return tokens >= 1 && !!tokens--;
  }

  const http = createServer({ requestTimeout: 10000, headersTimeout: 5000, keepAliveTimeout: 5000, connectionsCheckingInterval: 2000, maxHeaderSize: 8192 }, (req, res) => {
    const send = (status, body, headers = {}) => {
      const text = body === undefined ? '' : JSON.stringify(body);
      res.writeHead(status, {
        ...(text && { 'Content-Type': 'application/json; charset=utf-8' }),
        'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers,
      });
      res.end(text);
    };
    const refuse = (status, message, headers) => {
      send(status, { jsonrpc: '2.0', error: { code: -32600, message } }, { Connection: 'close', ...headers });
      req.resume();
    };
    // A page in somebody's browser has no business here. AI tools send no Origin.
    if (req.headers.origin !== undefined && req.headers.origin !== ORIGIN) return refuse(403, 'This origin is not allowed');
    if (req.url !== '/mcp') return refuse(404, 'There is only /mcp');
    // Somebody opened the address in a browser: the page about it helps more than an error. MCP clients never ask for text/html.
    if (req.method === 'GET' && /\btext\/html\b/.test(req.headers.accept ?? '')) return refuse(303, 'This address is for AI tools', { Location: `${ORIGIN}/developers#ai` });
    if (req.method !== 'POST') return refuse(405, 'Use POST', { Allow: 'POST' });
    if (!free()) return refuse(429, 'Too many requests, try again in a moment', { 'Retry-After': '5' });
    if (!/^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] ?? '')) return refuse(415, 'Send application/json');
    if (Number(req.headers['content-length']) > BODY) return refuse(413, 'The request is too large');
    const parts = [];
    let size = 0;
    req.on('data', (part) => {
      size += part.length;
      if (size <= BODY) parts.push(part);
      else if (!res.headersSent) {
        parts.length = 0;
        refuse(413, 'The request is too large');
      }
    });
    req.on('end', () => {
      if (res.headersSent) return;
      const { status, body } = handleAll(Buffer.concat(parts).toString('utf8'), req.headers);
      send(status, body);
    });
    req.on('error', () => {});
  });
  http.maxConnections = 100;
  http.setTimeout(15000, (socket) => socket.destroy());
  return http;
}

// The data belongs to the website. When that is published again, the file changes, and this takes the new one.
export function dataFrom(file, say = () => {}) {
  let current;
  let seen;
  function look() {
    try {
      const { mtimeMs, size } = statSync(file);
      if (seen === `${mtimeMs} ${size}`) return;
      if (size > 16 * 1024 * 1024) throw Error();
      const data = JSON.parse(readFileSync(file, 'utf8'));
      if (data.format !== 1 || !data.docs.length || !data.plugins.length || !data.api.length || !data.start) throw Error();
      current = { cinder: String(data.cinder), able: answers(data) };
      seen = `${mtimeMs} ${size}`;
      say(`Data for Cinder ${current.cinder}`);
    } catch {
      say(current ? 'The new data can’t be used, the old stays' : 'There is no data that can be used');
    }
  }
  look();
  return { look, data: () => current };
}

// The owner's plans for the next version: { version, items }, null for none, or undefined for the list that was built.
function plansFrom(planned) {
  if (!isObject(planned) || !['own', 'none'].includes(planned.show)) return undefined;
  if (planned.show === 'none') return null;
  const { version, points } = planned;
  const good = ({ start, text }) => typeof start === 'string' && typeof text === 'string' && start.length + text.length <= 200;
  if (!/^\d{1,4}(\.\d{1,4}){2}$/.test(version) || !Array.isArray(points) || !points.length || points.length > 12) return undefined;
  if (!points.every((point) => isObject(point) && good(point))) return undefined;
  return { version, items: points.map(({ start, text }) => `**${start}**${text && !/^[,.:;!?]/.test(text) ? ' ' : ''}${text}`) };
}

// What the owner hides or describes in their own words on the admin page. The site gets it from the same address, for everybody.
export function siteFrom(port, say = () => {}) {
  let current;
  const strings = (list) => new Set((Array.isArray(list) ? list : []).filter((one) => typeof one === 'string'));
  const look = () =>
    new Promise((resolve) => {
      const failed = () => {
        if (!current) say('The settings of the site can’t be read, so nothing is hidden');
        resolve();
      };
      const req = get({ host: '127.0.0.1', port, path: '/api/site', headers: { Host: new URL(ORIGIN).host }, timeout: 3000, signal: AbortSignal.timeout(5000) }, (res) => {
        const parts = [];
        let size = 0;
        res.on('error', failed);
        res.on('data', (part) => {
          size += part.length;
          if (size > 1024 * 1024) req.destroy(Error());
          else parts.push(part);
        });
        res.on('end', () => {
          try {
            const { settings } = JSON.parse(Buffer.concat(parts).toString('utf8'));
            if (res.statusCode !== 200 || !isObject(settings) || !Array.isArray(settings.hiddenPages)) throw Error();
            const notes = Object.entries(isObject(settings.pluginNotes) ? settings.pluginNotes : {}).filter(([, text]) => typeof text === 'string');
            current = { pages: strings(settings.hiddenPages), plugins: strings(settings.hiddenPlugins), notes: Object.fromEntries(notes), planned: plansFrom(settings.planned) };
            resolve();
          } catch {
            failed();
          }
        });
      });
      req.on('timeout', () => req.destroy(Error()));
      req.on('error', failed);
    });
  return { look, site: () => current };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { MCP_DATA, MCP_PORT, MCP_SITE_PORT } = process.env;
  const port = Number(MCP_PORT);
  if (!MCP_DATA || !(port > 0 && port < 65536)) throw Error('Set MCP_DATA and MCP_PORT');
  let said;
  const say = (text) => text !== said && console.log((said = text)); // once, not every minute
  const { look, data } = dataFrom(MCP_DATA, say);
  if (!data()) process.exit(1);
  const settings = MCP_SITE_PORT ? siteFrom(Number(MCP_SITE_PORT), say) : undefined;
  if (settings) await settings.look();
  else say('No MCP_SITE_PORT, so nothing is hidden');
  setInterval(() => {
    look();
    settings?.look();
  }, 60000);
  server({ data, site: settings?.site }).listen(port, '127.0.0.1', () => say('Started'));
}
