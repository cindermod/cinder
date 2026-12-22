// A pretend Discord for the real client: its REST calls, gateway and QR login, answered from a made-up
// world (world.mjs) on 127.0.0.1. The client reaches it because Windows' proxy setting names this
// server: it asks the proxy for discord.com:443 and gets this server instead, so no name is ever looked up.
//
// This file has no way out: it only listens, and never opens a connection. runtime/test/replay_test.mjs
// checks that. A login other than the made-up one ends the run (onAlarm) and is never kept or printed.
import crypto from "node:crypto";
import http from "node:http";
import tls from "node:tls";
import zlib from "node:zlib";
import { makeAuthority } from "./cert.mjs";
import { Socket } from "./ws.mjs";
import { makeWorld, newId, readyData, supplementalData } from "./world.mjs";

const API = "discord.com", GATEWAY = "gateway.discord.gg", LOGIN = "remote-auth-gateway.discord.gg";
const UPLOADS = "discord-attachments-uploads-prd.storage.googleapis.com";
const PICTURES = ["cdn.discordapp.com", "media.discordapp.net", "images-ext-1.discordapp.net", "images-ext-2.discordapp.net"];

const error = (status, code, message) => ({ status, body: { code, message } });
const NOT_FOUND = error(404, 0, "404: Not Found");

// A plain square, so that every picture the client asks for is one.
export function png(size = 64, rgb = [0x58, 0x65, 0xf2]) {
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
        out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4);
        return out;
    };
    const head = Buffer.from([0, 0, size >> 8, size & 255, 0, 0, size >> 8, size & 255, 8, 2, 0, 0, 0]);
    const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(size).fill(Buffer.from(rgb)))]);
    return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(Buffer.concat(Array(size).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}

const UNPACK = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync, zstd: zlib.zstdDecompressSync };

// Text fields and files of a multipart body.
function multipart(body, type) {
    const mark = /boundary="?([^";]+)/.exec(type)?.[1];
    if (!mark) return {};
    const out = {}, text = body.toString("latin1");
    for (const part of text.split(`--${mark}`).slice(1, -1)) {
        const at = part.indexOf("\r\n\r\n"), head = part.slice(0, at), data = part.slice(at + 4, -2);
        const name = /name="([^"]*)"/.exec(head)?.[1], file = /filename="([^"]*)"/.exec(head)?.[1];
        const bytes = Buffer.from(data, "latin1");
        out[name] = file === undefined ? bytes.toString() : { filename: Buffer.from(file, "latin1").toString(), size: bytes.length };
    }
    return out;
}

export class PretendDiscord {
    // onRecord(kind, record): each request and gateway message of the client, as soon as it is there
    constructor({ world = makeWorld(), log = () => { }, onAlarm = () => { }, onRecord = () => { } } = {}) {
        this.world = world;
        this.log = log;
        this.onAlarm = onAlarm;
        this.onRecord = onRecord;
        this.authority = makeAuthority();
        // Shaped like a login (the client may read the user's id out of it), and no login anywhere.
        this.token = [Buffer.from(world.me.id).toString("base64url"), "madeup", crypto.randomBytes(24).toString("base64url")].join(".");
        this.requests = [];        // { n, at, host, method, path, query, headers, body, status, unknown }
        this.sent = [];            // what the client sent on the gateway: { at, op, d }
        this.refusedHosts = new Map();   // host -> how often: asked for, not answered
        this.extraHosts = new Map();     // host -> (request) => { status, body }
        this.rules = [];           // answers for the next requests (answerNext)
        this.waiting = new Set();
        this.sessions = new Set();
        this.beforeReady = null;   // async () => {}: runs after IDENTIFY, before INITIAL_GUILD (a slow server)
        this.initialGuild = world.guilds[0].id;
        this.http = http.createServer((q, r) => this.serve(q, r));
        this.http.on("upgrade", (q, s, head) => this.upgrade(q, s, head));
        this.proxy = http.createServer((q, r) => { r.writeHead(403); r.end(); });   // nothing over plain http
        this.proxy.on("connect", (q, s, head) => this.tunnel(q, s, head));
        this.sockets = new Set();
        this.proxy.on("connection", s => { this.sockets.add(s); s.on("close", () => this.sockets.delete(s)); s.on("error", () => { }); });
    }

    // Always on loopback; there is no option for another address.
    async listen(port = 0) {
        await new Promise((done, fail) => this.proxy.once("error", fail).listen(port, "127.0.0.1", done));
        return this.port = this.proxy.address().port;
    }
    async close() {
        for (const s of this.sockets) s.destroy();
        await new Promise(done => this.proxy.close(done));
    }

    hosts() { return [API, GATEWAY, LOGIN, UPLOADS, ...PICTURES, ...this.extraHosts.keys()]; }

    tunnel(req, socket, head) {
        const host = req.url.replace(/:\d+$/, "").toLowerCase();
        if (!this.hosts().includes(host)) {
            this.refusedHosts.set(host, (this.refusedHosts.get(host) ?? 0) + 1);
            return socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        }
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) socket.unshift(head);
        const { key, cert } = this.authority.forHost(host);
        const secure = new tls.TLSSocket(socket, { isServer: true, key, cert, ALPNProtocols: ["http/1.1"] });
        secure.on("error", e => this.log(`tls with ${host}: ${e.code ?? e.message}`));   // the client doesn't trust the certificate: seen here
        secure.replayHost = host;
        this.http.emit("connection", secure);
    }

    // ---- what a check uses

    // Sends the client a gateway event.
    async emit(t, d) { await Promise.all([...this.sessions].map(s => s.dispatch(t, d))); }
    // A message by somebody else, as the client gets it.
    async say(channelId, content, more) {
        const m = this.world.addMessage(channelId, content, more);
        await this.emit("MESSAGE_CREATE", { ...m, guild_id: this.world.guildOf(channelId)?.id });
        return m;
    }
    async remove(m) {
        this.world.messages.set(m.channel_id, this.world.messages.get(m.channel_id).filter(x => x.id !== m.id));
        await this.emit("MESSAGE_DELETE", { id: m.id, channel_id: m.channel_id, guild_id: this.world.guildOf(m.channel_id)?.id });
    }
    // The next request that `match` (a function) says yes to gets this answer: { status, body }.
    answerNext(match, answer) { this.rules.push({ match, answer }); }
    // Requests so far, from the `from`-th on.
    find(match, from = 0) { return this.requests.slice(from).filter(match); }
    // What reached this server with one of these words anywhere in it: address, headers, body, or a gateway
    // message. A body that can't be read counts as well: nobody can say what is in it.
    mentions(words, from = 0, fromSent = 0) {
        const has = text => words.some(w => text.toLowerCase().includes(w.toLowerCase()));
        return [...this.requests.slice(from).filter(q => q.packed || has(q.text)).map(q => `${q.method} ${q.path.replace(/\d{15,}/g, ":id")}${q.packed ? " (unreadable)" : ""}`),
            ...this.sent.slice(fromSent).filter(m => has(JSON.stringify(m.d))).map(m => `gateway op ${m.op}`)];
    }
    // The first request (from the `from`-th on) that fits, or undefined after `ms`.
    waitFor(match, { ms = 10000, from = 0 } = {}) { return this.waitUntil(() => this.find(match, from)[0], ms); }
    waitUntil(look, ms = 10000) {
        const now = look();
        if (now) return Promise.resolve(now);
        return new Promise(done => {
            const w = { look, end: v => { clearTimeout(timer); this.waiting.delete(w); done(v); } };
            const timer = setTimeout(() => w.end(undefined), ms);
            this.waiting.add(w);
        });
    }
    changed() { for (const w of [...this.waiting]) { const v = w.look(); if (v) w.end(v); } }

    // ---- REST

    alarm(why) { this.log(`ALARM: ${why}`); this.onAlarm(why); }

    async serve(req, res) {
        const chunks = [];
        try { for await (const c of req) chunks.push(c); } catch { return; }
        let raw = Buffer.concat(chunks), packed = false;
        const host = req.socket.replayHost, type = req.headers["content-type"] ?? "", coding = req.headers["content-encoding"];
        if (coding && raw.length) try { raw = UNPACK[coding](raw); } catch { packed = true; }
        const url = new URL(req.url, `https://${host}`);
        let body = null;
        if (host === UPLOADS) body = { bytes: raw.length };
        else if (type.startsWith("multipart/")) { body = multipart(raw, type); if (body.payload_json) body = { ...JSON.parse(body.payload_json), files: Object.values(body).filter(v => v.filename) }; }
        else if (raw.length) try { body = JSON.parse(raw); } catch { body = { unreadable: raw.length }; }
        const entry = { n: this.requests.length, at: Date.now(), host, method: req.method, path: decodeURIComponent(url.pathname).replace(/^\/api\/v\d+/, ""), query: Object.fromEntries(url.searchParams), body };
        const { authorization: login, cookie: _, ...headers } = req.headers;
        entry.headers = headers;
        // Everything of the request as text, for mentions(); not written to the files of a run.
        Object.defineProperty(entry, "text", { writable: true, value: `${req.url}\n${decodeURIComponent(url.pathname)}\n${JSON.stringify(entry.query)}\n${JSON.stringify(headers)}\n${raw.toString()}\n${body && host !== UPLOADS ? JSON.stringify(body) : ""}` });
        Object.defineProperty(entry, "packed", { value: packed });
        let answer;
        if (entry.path.startsWith("/auth/")) { entry.body = null; entry.text = ""; }   // a typed password is never kept
        if (host === API && login && login !== this.token) {
            entry.body = null;
            entry.text = "";
            this.alarm("a request came with a login that isn't the made-up one");
            answer = error(401, 0, "401: Unauthorized");
        } else {
            const i = this.rules.findIndex(r => r.match(entry));
            if (i >= 0) answer = this.rules.splice(i, 1)[0].answer;
            else if (this.extraHosts.has(host)) answer = this.extraHosts.get(host)(entry);
            else if (PICTURES.includes(host)) answer = { status: 200, body: png() };
            else if (host === UPLOADS) answer = { status: 200 };
            else answer = this.answer(entry, !!login);
        }
        if (!answer) { entry.unknown = true; answer = NOT_FOUND; }
        entry.status = answer.status;
        const { body: out } = answer;
        const data = out === undefined ? Buffer.alloc(0) : Buffer.isBuffer(out) ? out : Buffer.from(JSON.stringify(out));
        res.writeHead(answer.status, { "Content-Type": Buffer.isBuffer(out) ? "image/png" : "application/json", "Content-Length": data.length, Date: new Date().toUTCString() });
        res.end(data);
        this.requests.push(entry);   // after the answer: a check that waits for it sees a finished request
        this.onRecord("request", entry);
        this.changed();
        await answer.after?.();
    }

    // undefined: not known here. It is answered with 404 and listed at the end of a run.
    answer({ method, path, query, body }, signedIn) {
        const { world } = this, ok = b => ({ status: 200, body: b }), done = { status: 204 };
        const key = `${method} ${path}`;
        let m;
        if (key === "POST /users/@me/remote-auth/login") return ok({ encrypted_token: this.encryptedToken });
        if (key === "POST /science" || key === "POST /track") return done;
        if (key === "GET /experiments") return ok({ fingerprint: "made-up", assignments: [], guild_experiments: [] });
        if (key === "GET /gateway") return ok({ url: `wss://${GATEWAY}` });
        if (!signedIn) return undefined;
        if (key === "GET /users/@me") return ok(world.me);
        if (m = /^\/users\/@me\/settings-proto\/\d$/.exec(path)) return ok({ settings: body?.settings ?? "" });
        if (m = /^GET \/users\/(\d+)\/profile$/.exec(key)) {
            const user = [world.me, ...world.friends, ...world.crowd].find(u => u.id === m[1]);
            return user && ok({ user, user_profile: { bio: "", accent_color: null, pronouns: "" }, badges: [], connected_accounts: [], mutual_guilds: [], mutual_friends_count: 0, premium_type: 0, premium_since: null });
        }
        if (method === "GET" && /application-command-index$/.test(path)) return ok({ applications: world.commands.map(c => c.application), application_commands: world.commands.flatMap(c => c.commands), version: "1" });
        if (m = /^GET \/guilds\/(\d+)\/messages\/search$/.exec(key)) return ok({ analytics_id: "made-up", doing_deep_historical_index: false, total_results: 0, messages: [] });
        if (m = /^\/channels\/(\d+)(\/.*)$/.exec(path)) return world.findChannel(m[1]) ? this.channel(method, m[1], m[2], query, body) : error(404, 10003, "Unknown Channel");
        return undefined;
    }

    channel(method, id, rest, query, body) {
        const { world } = this, ok = b => ({ status: 200, body: b }), done = { status: 204 };
        const list = world.messages.get(id) ?? [], guild_id = world.guildOf(id)?.id;
        let m;
        if (method === "GET" && rest === "/messages") {
            const n = Math.min(Number(query.limit ?? 50), 100), older = (a, b) => BigInt(a) < BigInt(b);
            let page = list;
            if (query.before) page = page.filter(x => older(x.id, query.before));
            if (query.after) page = page.filter(x => older(query.after, x.id)).slice(0, n);
            if (query.around) { const i = Math.max(0, page.findIndex(x => !older(x.id, query.around)) - (n >> 1)); page = page.slice(i, i + n); }
            return ok(page.slice(-n).reverse());
        }
        if (method === "POST" && rest === "/messages") {
            // As Discord does with a body without anything to send: a cancelled message comes like this.
            if (!body?.content && !body?.attachments?.length && !body?.files?.length && !body?.sticker_ids?.length) return error(400, 50006, "Cannot send an empty message");
            const files = body.attachments?.length ? body.attachments : body.files ?? [];
            const msg = world.addMessage(id, body.content ?? "", { author: world.me, flags: body.flags ?? 0,
                attachments: files.map(f => ({ id: newId(), filename: f.filename, size: f.size ?? 1, url: `https://cdn.discordapp.com/attachments/${id}/${newId()}/${f.filename}`,
                    proxy_url: `https://media.discordapp.net/attachments/${id}/${newId()}/${f.filename}`, width: 64, height: 64, content_type: "image/png" })),
                ...(body.message_reference ? { type: 19, message_reference: body.message_reference, referenced_message: list.find(x => x.id === body.message_reference.message_id) ?? null } : {}) });
            const full = { ...msg, nonce: body.nonce };
            return { ...ok(full), after: () => this.emit("MESSAGE_CREATE", { ...full, guild_id }) };
        }
        if (m = /^\/messages\/(\d+)$/.exec(rest)) {
            const msg = list.find(x => x.id === m[1]);
            if (!msg) return error(404, 10008, "Unknown Message");
            if (method === "PATCH") {
                if (!body || !Object.keys(body).length || body.content === "") return error(400, 50006, "Cannot send an empty message");
                Object.assign(msg, "content" in body ? { content: body.content } : {}, "flags" in body ? { flags: body.flags } : {}, { edited_timestamp: new Date().toISOString() });
                return { ...ok(msg), after: () => this.emit("MESSAGE_UPDATE", { ...msg, guild_id }) };
            }
            if (method === "DELETE") return { ...done, after: () => this.remove(msg) };
        }
        if (method === "POST" && rest === "/attachments") return ok({ attachments: (body?.files ?? []).map(f => {
            const name = `made-up/${newId()}/${f.filename}`;
            return { id: f.id, upload_filename: name, upload_url: `https://${UPLOADS}/${encodeURI(name)}?upload_id=made-up` };
        }) });
        if (method === "POST" && rest === "/typing") return done;
        if (method === "POST" && /\/ack$/.test(rest)) return ok({ token: null });
        if (/^\/messages\/\d+\/reactions\//.test(rest)) return method === "GET" ? ok([]) : done;
        return undefined;
    }

    // ---- gateway and QR login

    upgrade(req, socket, head) {
        const host = socket.replayHost, url = new URL(req.url, `https://${host}`);
        if (host === LOGIN) return this.login(req, socket, head);
        if (host !== GATEWAY) return socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
        if (url.searchParams.get("encoding") !== "json") { this.log("the client asks for a gateway encoding this server doesn't have"); return socket.end(); }
        const session = { seq: 0, id: crypto.randomBytes(16).toString("hex") };
        const raw = (t, s, op, d) => ws.send(JSON.stringify({ t, s, op, d }));   // Discord's order of keys: Cinder looks for "t" at the front
        session.dispatch = (t, d) => raw(t, ++session.seq, 0, d);
        const ws = new Socket(req, socket, head, {
            compress: url.searchParams.get("compress"),
            onClose: () => this.sessions.delete(session),
            onText: text => {
                const { op, d } = JSON.parse(text);
                if (op === 1) { raw(null, null, 11, null); return; }
                if (op === 2 || op === 6) {
                    if (d?.token !== this.token) { this.alarm("the gateway got a login that isn't the made-up one"); return ws.close(4004); }
                    d.token = "<the made-up login>";
                }
                const record = { at: Date.now(), op, d };
                this.sent.push(record);
                this.onRecord("gateway", record);
                this.changed();
                if (op === 2) this.identify(session, d);
                if (op === 6) raw(null, null, 9, false);   // no resuming: the client asks for everything again
                if (op === 8) this.members(session, d);
            },
        });
        raw(null, null, 10, { heartbeat_interval: 41250, _trace: ["[\"made-up\"]"] });
    }

    async identify(session, d) {
        await this.beforeReady?.();
        const asked = d?.client_state?.initial_guild_id;
        const initial = this.world.guilds.find(g => g.id === asked) ?? this.world.guilds.find(g => g.id === this.initialGuild);
        if (initial) await session.dispatch("INITIAL_GUILD", initial);
        await session.dispatch("READY", readyData(this.world, { initial: initial?.id, sessionId: session.id, resumeUrl: `wss://${GATEWAY}` }));
        await session.dispatch("READY_SUPPLEMENTAL", supplementalData(this.world));
        this.sessions.add(session);
        this.changed();
    }

    members(session, d) {
        for (const gid of [d.guild_id].flat()) {
            const g = this.world.guilds.find(x => x.id === gid);
            if (g) session.dispatch("GUILD_MEMBERS_CHUNK", { guild_id: gid, chunk_index: 0, chunk_count: 1, nonce: d.nonce, not_found: [],
                members: g.members.filter(m => d.user_ids ? [d.user_ids].flat().includes(m.user_id) : m.user.username.startsWith(d.query ?? "")).slice(0, d.limit || 100) });
        }
    }

    // The login screen's QR code. Here somebody "scans" it at once, so the client signs itself in and no
    // one has to type anything.
    login(req, socket, head) {
        let key, nonce;
        const say = o => ws.send(JSON.stringify(o));
        const lock = data => crypto.publicEncrypt({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, data).toString("base64");
        const ws = new Socket(req, socket, head, { onText: text => {
            const msg = JSON.parse(text);
            if (msg.op === "heartbeat") say({ op: "heartbeat_ack" });
            if (msg.op === "init") {
                key = crypto.createPublicKey({ key: Buffer.from(msg.encoded_public_key, "base64"), format: "der", type: "spki" });
                nonce = crypto.randomBytes(32);
                say({ op: "nonce_proof", encrypted_nonce: lock(nonce) });
            }
            if (msg.op === "nonce_proof") {
                const good = [nonce.toString("base64url"), crypto.createHash("sha256").update(nonce).digest("base64url")];
                if (!good.includes(msg.nonce ?? msg.proof)) { this.log("QR login: the client's proof is another one than expected"); return ws.close(4003); }
                const { me } = this.world;
                this.encryptedToken = lock(Buffer.from(this.token));
                say({ op: "pending_remote_init", fingerprint: crypto.createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("base64url") });
                say({ op: "pending_ticket", encrypted_user_payload: lock(Buffer.from(`${me.id}:0:0:${me.username}`)) });
                say({ op: "pending_login", ticket: "made-up" });
            }
        } });
        say({ op: "hello", timeout_ms: 120000, heartbeat_interval: 41250 });
    }
}
