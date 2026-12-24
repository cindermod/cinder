// A made-up Discord on this machine, for testing Cinder in the real client without an account and without
// the network. It is an HTTPS proxy: for Discord's names (and what POST /web made up) it answers itself, everything else is refused.
// It never opens a connection to anywhere. See README.md; run.py starts it.
//   node server.mjs --folder DIR [--port N] [--socket PATH] [--control N] [--quiet]
// DIR needs cert.pem and key.pem (run.py makes them). Prints one line of JSON with the ports when ready.
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { World } from "./data.mjs";
import { Gateway } from "./gateway.mjs";
import { gif, png } from "./images.mjs";
import { Rest } from "./rest.mjs";
import { Voice } from "./voice.mjs";
import { accept } from "./ws.mjs";

export const NAMES = ["discord.com", "discord.gg", "discordapp.com", "discordapp.net", "discord.media", "discord-attachments-uploads-prd.storage.googleapis.com"];
export const isOurs = host => NAMES.some(n => host === n || host.endsWith(`.${n}`));
const KEEP = 5000;

export function start({ folder, port = 0, control = 0, socket = null, quiet = false, print = () => {} }) {
    const world = new World(), web = new Map();
    const log = { sent: [], missing: [], requests: [], next: 1 };
    const file = fs.createWriteStream(path.join(folder, "server.log"));
    const note = (kind, text, more) => {
        const entry = { n: log.next++, at: new Date().toISOString(), ...text === null || text === undefined ? {} : { text }, ...more };
        const list = log[kind];
        if (list) {
            list.push(entry);
            if (list.length > KEEP) list.shift();
        }
        file.write(`${entry.at} ${kind} ${text ?? JSON.stringify(more).slice(0, 4000)}\n`);
        if (kind === "missing" || kind === "gateway") print(`${kind}: ${text}`);
    };
    const gateway = new Gateway(world, note), rest = new Rest(world, gateway), voice = new Voice(world, note);

    // Discord's own names
    const pictures = new Map();
    const picture = url => {
        const q = url.searchParams, wanted = Number(q.get("size")) || 0;
        const w = Number(q.get("width")) || wanted || (/attachments|external/.test(url.pathname) ? 800 : 128), h = Number(q.get("height")) || wanted || (/attachments|external/.test(url.pathname) ? 500 : 128);
        const moves = /\.gif$/.test(url.pathname) && q.get("format") !== "png" && q.get("format") !== "webp" || q.get("animated") === "true";
        const name = url.pathname.replace(/\.\w+$/, ""), key = `${name} ${w} ${h} ${moves}`;
        let p = pictures.get(key);
        if (!p) {
            p = moves ? { type: "image/gif", data: gif(name, w, h) } : { type: "image/png", data: png(name, w, h) };
            pictures.set(key, p);
            if (pictures.size > 300) pictures.delete(pictures.keys().next().value);
        }
        return p;
    };
    const tls = https.createServer({ cert: fs.readFileSync(path.join(folder, "cert.pem")), key: fs.readFileSync(path.join(folder, "key.pem")), ALPNProtocols: ["http/1.1"] }, (req, res) => {
        const host = (req.headers.host ?? "").split(":")[0], url = new URL(req.url, `https://${host}`);
        const parts = [];
        req.on("data", d => parts.push(d));
        req.on("end", () => {
            const raw = Buffer.concat(parts);
            const reply = (status, data = null, type = "application/json", more = {}) => {
                note("requests", null, { method: req.method, host, path: url.pathname + url.search, status, ...raw.length && raw.length < 4000 && !/auth|science|metrics/.test(url.pathname) ? { body: raw.toString() } : {} });
                res.writeHead(status, { ...data ? { "content-type": type, "content-length": data.length } : status === 204 ? {} : { "content-length": 0 }, "access-control-allow-origin": "*", ...more });
                res.end(data ?? undefined);
            };
            const made = answerOf(web, url);
            if (made) return reply(made.status ?? 200, made.base64 ? Buffer.from(made.base64, "base64") : Buffer.from(typeof made.body === "string" ? made.body : JSON.stringify(made.body ?? null)), made.type);
            const api = /^\/api(?:\/v\d+)?(\/.*)$/.exec(url.pathname);
            if (api && /^(\w+\.)?discord(app)?\.com$/.test(host) && host !== "status.discord.com") {
                let body = null, answer;
                try {
                    body = readBody(raw, req.headers["content-type"] ?? "");
                    answer = rest.handle(req.method, api[1].replace(/\/$/, ""), url.searchParams, body);
                } catch (e) {
                    note("missing", `${req.method} ${api[1]} failed here: ${e.stack}`);
                    return reply(500, Buffer.from("{\"code\":0,\"message\":\"the rig's own fault\"}"));
                }
                if (!answer) {
                    note("missing", `${req.method} ${api[1]}${url.search}`);
                    return reply(404, Buffer.from("{\"code\":0,\"message\":\"404: Not Found\"}"));
                }
                return reply(answer.status, answer.body === undefined ? null : Buffer.from(JSON.stringify(answer.body)));
            }
            if (/^(cdn|media|images-ext-\d+)\.discordapp\.(com|net)$/.test(host) || host === "cdn.discord.com") {
                if (/\.(txt|pdf)$/.test(url.pathname)) return reply(200, Buffer.from(`This is ${path.basename(url.pathname)}.\nIt is made up.\n`), "text/plain; charset=utf-8");
                if (/\.(png|jpe?g|webp|gif|avif)$/.test(url.pathname) || /^\/(external|attachments)\//.test(url.pathname) && !/\.(mp4|webm|mov|mp3|ogg)$/.test(url.pathname)) {
                    const p = picture(url);
                    return reply(200, p.data, p.type, { etag: `"${createHash("sha1").update(p.data).digest("hex")}"`, "cache-control": "max-age=3600" });
                }
            }
            // lists the client downloads once: nothing is a game, nothing is a bad site, nothing is new
            if (host === "status.discord.com") return reply(200, Buffer.from('{"scheduled_maintenances":[]}'));
            if (/^\/detectables\//.test(url.pathname)) return reply(200, Buffer.from("[]"));
            if (/^\/changelogs\//.test(url.pathname)) return reply(200, Buffer.from("{}"));
            if (/\.svg$/.test(url.pathname)) return reply(200, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="12" fill="#5865f2"/></svg>'), "image/svg+xml");
            if (host === "latency.discord.media") return reply(200, Buffer.from("[]"));
            if (host.endsWith("googleapis.com") && req.method === "PUT") return reply(200);
            note("missing", `${req.method} https://${host}${url.pathname}${url.search}`);
            reply(404, Buffer.from("not here"), "text/plain");
        });
    });
    tls.on("upgrade", (req, socket, first) => {
        const host = (req.headers.host ?? "").split(":")[0];
        if (host === "rig.discord.media") return voice.connect(accept(req, socket, first));
        if (!/^gateway.*\.discord\.gg$/.test(host)) {
            note("missing", `websocket wss://${host}${req.url}`);
            return socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
        }
        gateway.connect(accept(req, socket, first), req.url);
    });
    tls.on("tlsClientError", (e, s) => note("gateway", `tls: ${e.message}`));

    // the proxy in front of it: it hands connections over, it makes none
    const open = new Set();
    let back = 0;
    const down = (seconds, forget) => {
        back = Date.now() + seconds * 1000;
        if (forget) gateway.sessions.clear();
        for (const s of open) s.destroy();
        return { connections: open.size };
    };
    const connect = (req, socket, first) => {
        const host = req.url.replace(/:\d+$/, "").toLowerCase();
        socket.on("error", () => {});
        if (Date.now() < back) return socket.destroy();
        open.add(socket.on("close", () => open.delete(socket)));
        if (!isOurs(host) && ![...web.keys()].some(u => new URL(u).hostname === host)) {
            note("missing", `refused ${host}`);
            return socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        }
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (first.length) socket.unshift(first);
        tls.emit("connection", socket);
    };
    const refuse = (req, res) => {
        note("missing", `refused ${req.method} ${req.url}`);
        res.writeHead(403).end();
    };
    const proxies = [http.createServer(refuse).on("connect", connect)];
    if (socket) proxies.push(http.createServer(refuse).on("connect", connect));

    const life = quiet ? null : setInterval(() => chatter(world, gateway, rest), 9000);
    const controls = http.createServer((req, res) => {
        // a page in a browser must not be able to drive this
        if (req.headers.origin || !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "")) return res.writeHead(403).end();
        const url = new URL(req.url, "http://127.0.0.1"), parts = [];
        req.on("data", d => parts.push(d));
        req.on("end", () => {
            let status = 200, out;
            try {
                out = steer(req.method, url, parts.length ? JSON.parse(Buffer.concat(parts)) : {}, { world, gateway, rest, log, down, web });
                if (out === undefined) [status, out] = [404, { error: "unknown", try: Object.keys(CONTROL) }];
            } catch (e) {
                [status, out] = [400, { error: e.message }];
            }
            res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(out, null, 1) + "\n");
        });
    });
    const listen = (server, ...where) => new Promise((ok, no) => server.once("error", no).listen(...where, () => ok(server.address())));
    return Promise.all([listen(proxies[0], port, "127.0.0.1"), listen(controls, control, "127.0.0.1"), socket && listen(proxies[1], socket)]).then(([p, c]) => ({
        port: p.port, control: c.port, world, gateway, rest, log,
        close() {
            clearInterval(life);
            for (const s of [...proxies, controls, tls]) {
                s.close();
                s.closeAllConnections();
            }
            for (const c of [...gateway.clients, ...voice.clients]) c.ws.socket.destroy();
            file.end();
        },
    }));
}

/** What POST /web gave the longest start of this address. */
const answerOf = (web, url) => web.get([...web.keys()].filter(u => url.href.startsWith(u)).sort((a, b) => b.length - a.length)[0]);

/** A JSON body, also the one inside a multipart form (a message with files). */
function readBody(raw, type) {
    if (!raw.length) return null;
    if (type.includes("json")) return JSON.parse(raw);
    const boundary = /boundary="?([^";]+)/.exec(type)?.[1];
    if (!boundary) return { raw: raw.toString("latin1") };
    let body = {};
    const files = [];
    for (const part of raw.toString("latin1").split(`--${boundary}`)) {
        const cut = part.indexOf("\r\n\r\n"), head = part.slice(0, cut), text = part.slice(cut + 4, -2);
        if (/name="payload_json"/.test(head)) body = JSON.parse(Buffer.from(text, "latin1"));
        else if (/filename="/.test(head)) files.push({ filename: /filename="([^"]*)"/.exec(head)[1] });
    }
    return { ...body, attachments: body.attachments?.length ? body.attachments : files };
}

const find = (world, who) => {
    const u = !who ? world.others[0] : world.users.get(String(who)) ?? [...world.users.values()].find(x => [x.username, x.global_name].some(n => n.toLowerCase() === String(who).toLowerCase()));
    if (!u) throw new Error(`no user ${who}`);
    return u;
};
const place = (world, where) => {
    const all = [...world.guilds.flatMap(g => [...g.channels, ...g.threads]), ...world.dms];
    const c = !where ? world.channels.general : all.find(x => x.id === String(where)) ?? all.find(x => x.name === where) ?? all.find(x => x.type === 1 && x.recipients[0].global_name === where);
    if (!c) throw new Error(`no channel ${where}`);
    return c;
};

const CONTROL = {
    "GET /state": (q, b, { world, gateway, log }) => ({ clients: gateway.clients.size, loggedIn: [...gateway.sessions.values()].filter(s => s.client).length, requests: log.requests.length, missing: [...new Set(log.missing.map(m => m.text))],
        me: world.me.id, voice: world.voice.find(v => v.user_id === world.me.id)?.channel_id ?? null }),
    "GET /world": (q, b, { world }) => ({ me: world.me.id, users: Object.fromEntries(world.others.map(u => [u.global_name, u.id])), guilds: world.guilds.map(g => ({ id: g.id, name: g.name, roles: Object.fromEntries(g.roles.map(r => [r.name, r.id])), channels: Object.fromEntries(g.channels.map(c => [c.name, c.id])) })), dms: world.dms.map(d => ({ id: d.id, with: d.recipients.map(r => r.global_name) })) }),
    "GET /messages": (q, b, { world }) => (world.messages.get(place(world, q.get("channel")).id) ?? []).slice(-(Number(q.get("limit")) || 20)),
    "GET /sent": (q, b, { log }) => log.sent.filter(e => e.n > Number(q.get("since") ?? 0) && (!q.has("op") || e.op === Number(q.get("op")))),
    "GET /requests": (q, b, { log }) => log.requests.filter(e => e.n > Number(q.get("since") ?? 0) && (!q.has("path") || e.path.includes(q.get("path")))),
    "GET /missing": (q, b, { log }) => log.missing,
    "POST /event": (q, b, { gateway }) => {
        if (typeof b.t !== "string") throw new Error("needs { t: \"EVENT_NAME\", d: {...} }");
        return { clients: gateway.dispatch(b.t, b.d ?? {}) };
    },
    "POST /message": (q, { channel, author, content = "", ...more }, { world, rest }) => rest.send(place(world, channel), find(world, author), content, more),
    // older messages, before all others of the channel: something to scroll through. The client isn't told
    "POST /history": (q, { channel, count = 1000 }, { world }) => {
        const c = place(world, channel), list = world.messages.get(c.id) ?? [], first = list[0] ? Date.parse(list[0].timestamp) : Date.now();
        const old = Array.from({ length: Math.min(count, 20000) }, (_, i) => world.message(c, world.others[(i >> 2) % 9], `${i + 1}: ${SMALL_TALK[i % SMALL_TALK.length]}. `.repeat(1 + i % 5).trim(), {}, first - (count - i) * 60000));
        world.messages.set(c.id, [...old, ...list]);
        if (!list.length) c.last_message_id = old.at(-1)?.id;
        return { messages: old.length + list.length };
    },
    "POST /typing": (q, { channel, author }, { world, gateway }) => typing(world, gateway, place(world, channel), find(world, author)),
    "POST /reaction": (q, { channel, message, author, emoji = "👍", remove = false }, { world, rest }) => rest.react({ id: place(world, channel).id, mid: message ?? world.messages.get(place(world, channel).id).at(-1).id, emoji }, find(world, author), !remove),
    "POST /presence": (q, { user, ...change }, { world, gateway }) => {
        const p = Object.assign(world.presences.get(find(world, user).id), change);
        if (change.status) p.client_status = change.status === "offline" ? {} : { desktop: change.status };
        for (const g of world.guilds.filter(g => g.members.some(m => m.user_id === p.user.id))) gateway.dispatch("PRESENCE_UPDATE", { ...p, guild_id: g.id });
        return p;
    },
    "POST /voice": (q, { user, channel = null, ...more }, { world, gateway }) => {
        const u = find(world, user), old = world.voice.find(v => v.user_id === u.id);
        const c = channel && place(world, channel), guild = c ? world.guildOf(c.id) : world.guild(old?.guild_id);
        const state = { ...world.voiceState(guild?.id ?? null, c?.id ?? null, u), ...more };
        world.voice = [...world.voice.filter(v => v !== old), ...c ? [state] : []];
        const m = guild?.members.find(x => x.user_id === u.id);
        gateway.dispatch("VOICE_STATE_UPDATE", { ...state, ...m ? { member: gateway.member(guild, m) } : {} });
        return state;
    },
    "POST /call": (q, { channel, end = false }, { world, gateway }) => {
        const c = channel ? place(world, channel) : world.dms[0], from = world.users.get(c.recipient_ids[0]);
        const state = world.voiceState(null, c.id, from);
        gateway.dispatch(end ? "CALL_DELETE" : "CALL_CREATE", end ? { channel_id: c.id } : { channel_id: c.id, message_id: world.messages.get(c.id).at(-1).id, region: "nowhere", ringing: [world.me.id], voice_states: [state] });
        return { channel: c.id };
    },
    // op 7: come back and resume; with { fresh: true } op 9: log in again, with a new READY
    "POST /reconnect": (q, { fresh = false }, { gateway }) => {
        for (const c of gateway.clients) c.send(fresh ? { op: 9, s: null, t: null, d: false } : { op: 7, s: null, t: null, d: null });
        return { clients: gateway.clients.size };
    },
    // Discord goes away: every connection breaks and new ones too, for so long. With forget it doesn't know the sessions afterwards
    "POST /down": (q, { seconds = 10, forget = false }, { down }) => down(seconds, forget),
    // an answer for another site, made up here: every address that starts with url gets it. Without one the site is refused
    "POST /web": (q, { url, ...answer }, { web }) => {
        if (new URL(url).protocol !== "https:") throw new Error("only https");
        web.set(new URL(url).href, answer);
        return { answers: [...web.keys()] };
    },
    "POST /ready": (q, b, { world }) => Object.assign(world.ready, b),
};

function steer(method, url, body, all) {
    return CONTROL[`${method} ${url.pathname}`]?.(url.searchParams, body, all);
}

function typing(world, gateway, channel, user) {
    const guild = world.guildOf(channel.id), m = guild?.members.find(x => x.user_id === user.id);
    const d = { channel_id: channel.id, user_id: user.id, timestamp: Math.floor(Date.now() / 1000), ...guild ? { guild_id: guild.id, member: m && gateway.member(guild, m) } : {} };
    gateway.dispatch("TYPING_START", d);
    return d;
}

const SMALL_TALK = ["nothing happens here", "still nothing", "did anybody hear that?", "it was the duck", "carry on", "I have opinions about tabs", "the build is green, suspicious"];
let turn = 0;
function chatter(world, gateway, rest) {
    if (![...gateway.sessions.values()].some(s => s.client)) return;
    const i = turn++, user = world.others[i % 9];
    const channel = [world.channels.general, world.lounge?.chat, world.channels.general, world.dms[1]][i % 4];
    const who = channel === world.dms[1] ? world.others[2] : user;
    if (!channel || !world.channel(channel.id)) return;
    typing(world, gateway, channel, who);
    setTimeout(() => rest.send(channel, who, SMALL_TALK[i % SMALL_TALK.length]), 4000).unref();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
    const args = process.argv.slice(2);
    const value = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
    if (!value("--folder")) {
        process.stderr.write("usage: node server.mjs --folder DIR [--port N] [--socket PATH] [--control N] [--quiet]\n");
        process.exit(2);
    }
    const s = await start({ folder: value("--folder"), port: Number(value("--port") ?? 0), control: Number(value("--control") ?? 0), socket: value("--socket"), quiet: args.includes("--quiet"), print: t => process.stderr.write(`${t}\n`) });
    process.stdout.write(`${JSON.stringify({ port: s.port, control: s.control })}\n`);
}
