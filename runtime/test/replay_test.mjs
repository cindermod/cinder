// Node test: the pretend Discord of the replay runs (sandbox/replay). A small made-up client talks to
// it the way Discord's does: through a proxy, with TLS, the QR login, REST and the compressed gateway. No Discord, no
// sandbox and nothing outside this process; the certificates stay in memory.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import tls from "node:tls";
import zlib from "node:zlib";
import { R, check, done, ok, tempDir } from "./harness.mjs";
import { PURPOSE, whyNotFresh, whyNotSealed, assertSealed, watchSeal } from "../../sandbox/replay/seal.mjs";
import { PretendDiscord } from "../../sandbox/replay/discord.mjs";
import { makeWorld } from "../../sandbox/replay/world.mjs";
import { Checks, LogTail, wait } from "../../sandbox/replay/check.mjs";
import { makeKit } from "../../sandbox/replay/make_kit.mjs";
import * as build5 from "../../sandbox/replay/build5.mjs";

const HERE = path.join(R, "..", "sandbox", "replay");

// ---- the made-up client
class Client {
    constructor(discord) { this.discord = discord; this.events = []; this.token = null; }
    // host:443 through the proxy, with the certificate checked against the run's CA
    dial(host, ca = this.discord.authority.ca) {
        return new Promise((good, bad) => {
            const q = http.request({ host: "127.0.0.1", port: this.discord.port, method: "CONNECT", path: `${host}:443` });
            q.on("connect", (r, socket) => {
                if (r.statusCode !== 200) { socket.destroy(); return bad(new Error(`proxy ${r.statusCode}`)); }
                const s = tls.connect({ socket, servername: host, ca }, () => good(s));
                s.on("error", bad);
            });
            q.on("error", bad);
            q.end();
        });
    }
    async rest(method, url, body, headers = {}) {
        const u = new URL(url, "https://discord.com"), socket = await this.dial(u.hostname);
        const data = body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body);
        return new Promise((good, bad) => {
            const q = https.request({ createConnection: () => socket, host: u.hostname, path: u.pathname + u.search, method,
                headers: { ...(this.token ? { authorization: this.token } : {}), ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}), ...headers } }, async r => {
                const parts = []; for await (const c of r) parts.push(c);
                socket.destroy();
                const text = Buffer.concat(parts);
                good({ status: r.statusCode, body: r.headers["content-type"] === "application/json" && text.length ? JSON.parse(text) : text });
            });
            q.on("error", bad);
            q.end(data);
        });
    }
    // A WebSocket: { say(object), close() }; on(object) for each message
    async ws(url, on, onClose = () => { }) {
        const u = new URL(url), socket = await this.dial(u.hostname), key = crypto.randomBytes(16).toString("base64"), kind = u.searchParams.get("compress");
        socket.write(`GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.hostname}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\n\r\n`);
        const open = kind === "zstd-stream" ? zlib.createZstdDecompress() : kind === "zlib-stream" ? zlib.createInflate() : null;
        let plain = "";
        open?.on("data", c => { plain += c; });
        let buf = Buffer.alloc(0), up = false, line = Promise.resolve();
        socket.on("close", onClose);
        socket.on("error", () => { });
        socket.on("data", d => {
            buf = Buffer.concat([buf, d]);
            if (!up) { const at = buf.indexOf("\r\n\r\n"); if (at < 0) return; up = true; buf = buf.subarray(at + 4); }
            while (buf.length >= 2) {
                let n = buf[1], at = 2;
                if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; } else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10; }
                if (buf.length < at + n) return;
                const op = buf[0] & 15, body = Buffer.from(buf.subarray(at, at + n));
                buf = buf.subarray(at + n);
                if (op === 8) { this.closeCode = body.readUInt16BE(0); continue; }
                line = line.then(async () => {
                    if (!open) return on(JSON.parse(body));
                    plain = "";
                    await new Promise(f => open.write(body, f));
                    await new Promise(setImmediate);
                    on(JSON.parse(plain));   // throws unless one frame holds exactly one whole message
                });
            }
        });
        return { close: () => socket.destroy(), say: o => {
            const body = Buffer.from(JSON.stringify(o)), mask = crypto.randomBytes(4), n = body.length;
            const head = n < 126 ? Buffer.from([0x81, 0x80 | n]) : Buffer.from([0x81, 0x80 | 126, n >> 8, n & 255]);
            for (let i = 0; i < n; i++) body[i] ^= mask[i & 3];
            socket.write(Buffer.concat([head, mask, body]));
        } };
    }
    login() {
        const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
        const unlock = text => crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(text, "base64"));
        const spki = publicKey.export({ type: "spki", format: "der" });
        return new Promise((good, bad) => {
            let ws;
            this.ws("wss://remote-auth-gateway.discord.gg/?v=2", async m => {
                if (m.op === "hello") setTimeout(() => ws.say({ op: "init", encoded_public_key: spki.toString("base64") }));
                if (m.op === "nonce_proof") ws.say({ op: "nonce_proof", nonce: unlock(m.encrypted_nonce).toString("base64url") });
                if (m.op === "pending_remote_init") this.fingerprint = m.fingerprint === crypto.createHash("sha256").update(spki).digest("base64url");
                if (m.op === "pending_ticket") this.scannedBy = unlock(m.encrypted_user_payload).toString();
                if (m.op === "pending_login") {
                    const r = await this.rest("POST", "/api/v9/users/@me/remote-auth/login", { ticket: m.ticket });
                    this.token = unlock(r.body.encrypted_token).toString();
                    ws.close(); good();
                }
            }).then(w => { ws = w; }, bad);
        });
    }
    async connect(compress, token = this.token) {
        const until = t => new Promise(f => { this.on = e => e.t === t && f(); });
        const ready = until("READY_SUPPLEMENTAL");
        const closed = new Promise(f => { this.closed = f; });
        this.gateway = await this.ws(`wss://gateway.discord.gg/?encoding=json&v=9${compress ? `&compress=${compress}` : ""}`, e => {
            this.events.push(e);
            if (e.op === 10) this.gateway ? this.gateway.say({ op: 2, d: { token, client_state: {} } }) : setTimeout(() => this.gateway.say({ op: 2, d: { token, client_state: {} } }));
            this.on?.(e);
            this.seen?.(e);
        }, () => this.closed());
        await Promise.race([ready, closed]);
    }
}

// ---- the lock
const loop = [{ address: "127.0.0.1", internal: true }], lan = [{ address: "192.168.1.5", internal: false }];
const box = { user: "WDAGUtilityAccount", platform: "win32", machine: "BOX", marker: null };
const vm = { ...box, user: "tester", machine: "cinder-test", marker: { purpose: PURPOSE, machine: "CINDER-TEST" } };
check("lock: a sandbox without a network is fine", whyNotSealed({ ...box, interfaces: { lo: loop } }), "");
ok("lock: a sandbox with a network is not", whyNotSealed({ ...box, interfaces: { lo: loop, Ethernet: lan } }).includes("Ethernet"));
ok("lock: a link-local or IPv6 address counts too", whyNotSealed({ ...box, interfaces: { e: [{ address: "fe80::1", internal: false }] } }));
check("lock: the test VM without a network is fine", whyNotSealed({ ...vm, interfaces: { lo: loop } }), "");
ok("lock: ... with its cable in it is not", whyNotSealed({ ...vm, interfaces: { lo: loop, Ethernet: lan } }).includes("Ethernet"));
check("lock: the VM's file on another machine, or another file, is worth nothing", [{ machine: "INIMI-PC" }, { marker: null }, { marker: {} }, { marker: { purpose: PURPOSE } }, { marker: { purpose: "x", machine: "cinder-test" } },
    { machine: "", marker: { purpose: PURPOSE, machine: "" } }, { platform: "linux" }].map(x => whyNotSealed({ ...vm, interfaces: { lo: loop }, ...x }) !== ""), Array(7).fill(true));
{
    const users = tempDir();
    fs.mkdirSync(path.join(users, "tester", "AppData", "Local", "Discord", "phoenix-1"), { recursive: true });
    check("lock: Discord installed but never used is fine", whyNotFresh(users), "");
    for (const d of ["Roaming/discord", "Local/DiscordPhoenix"]) {
        const dir = path.join(users, "other", "AppData", d);
        fs.mkdirSync(dir, { recursive: true });
        ok(`lock: any user's ${d} is not`, whyNotFresh(users).includes(d.split("/")[1]));
        fs.rmdirSync(dir);
    }
}
ok("lock: another account is not", whyNotSealed({ ...box, user: "somebody", interfaces: { lo: loop } }));
ok("lock: this machine is not", whyNotSealed());
let refused = ""; try { assertSealed(); } catch (e) { refused = e.message; }
ok("lock: assertSealed throws here", refused.startsWith("refused"));
{
    let net = "", told = [];
    const stop = watchSeal(w => told.push(w), { every: 5, look: () => net });
    await wait(30); net = "a network"; await wait(40); stop();
    check("lock: a network that comes up later is told once", told, ["a network"]);
}

// ---- the files keep their promises
const source = f => fs.readFileSync(path.join(HERE, f), "utf8");
const serverFiles = ["discord.mjs", "ws.mjs", "cert.mjs", "world.mjs", "check.mjs", "build5.mjs", "seal.mjs"];
const WAYS_OUT = /\bfetch\(|\b(?:https?|net|tls)\.(?:request|get|connect|createConnection)\(|new WebSocket|node:(?:net|https|dns|dgram|http2)|child_process/;
check("the server has no way to open a connection", serverFiles.filter(f => WAYS_OUT.test(source(f))), []);
check("it listens on loopback only", [...source("discord.mjs").matchAll(/\.listen\(([^)]*)\)/g)].map(m => m[1]), ["port, \"127.0.0.1\", done"]);
{
    const run = source("guest/run.mjs"), at = run.indexOf("\nassertSealed();\nassertFresh();\n"), acts = run.search(/execFileSync\("|mkdirSync\(|writeFileSync\(|new PretendDiscord|new Desk/);
    ok("run.mjs asks the lock before it does anything", at > 0 && at < acts, `${at} ${acts}`);
    ok("the sandbox file has no network", /<Networking>Disable<\/Networking>/.test(source("replay.wsb")));
}

// ---- the server
let alarms = [];
const logged = [];
const written = [];
const discord = new PretendDiscord({ world: makeWorld({ members: 3000 }), log: l => logged.push(l), onAlarm: w => alarms.push(w), onRecord: (kind, r) => written.push(JSON.stringify([kind, r])) });
await discord.listen();
const { world } = discord, hall = world.channel("lantern-hall"), forge = world.guilds[0];
check("listens on 127.0.0.1", discord.proxy.address().address, "127.0.0.1");

const a = new Client(discord);
let not = ""; try { await a.dial("example.org"); } catch (e) { not = e.message; }
check("a host it doesn't play: refused and noted", [not, [...discord.refusedHosts]], ["proxy 403", [["example.org", 1]]]);
not = ""; try { await a.dial("discord.com", "" + new PretendDiscord().authority.ca); } catch (e) { not = e.code; }
ok("another run's CA doesn't fit", /SIGNATURE|UNABLE|SELF_SIGNED/.test(not), not);

await a.login();
check("QR login: signed in by itself, as the made-up user", [a.token === discord.token, a.fingerprint, a.scannedBy.endsWith(world.me.username)], [true, true, true]);
for (const compress of ["zstd-stream", "zlib-stream", null]) {
    const c = new Client(discord);
    c.token = a.token;
    await c.connect(compress);
    check(`gateway (${compress ?? "plain"}): INITIAL_GUILD before READY, numbered`, c.events.filter(e => e.t).map(e => [e.t, e.s]), [["INITIAL_GUILD", 1], ["READY", 2], ["READY_SUPPLEMENTAL", 3]]);
    const [initial, ready] = [c.events[1].d, c.events[2].d];
    check("... READY leaves that guild's channels out, the other's not", [initial.members.length, ready.guilds[0].channels.length, ready.guilds[1].channels.length > 0], [3003, 0, true]);
    c.gateway.close();
}
await discord.waitUntil(() => discord.sessions.size === 0);
await a.connect("zstd-stream");
ok("the keys come as t, s, op, d (Cinder reads t at the front)", Object.keys(a.events[1]).join() === "t,s,op,d");
ok("the made-up login isn't kept with the requests", written.length > 3 && !JSON.stringify([discord.sent, discord.requests, discord.requests.map(q => q.text), written]).includes(a.token));

const next = t => new Promise(f => { a.seen = e => e.t === t && f(e.d); });
let coming = next("MESSAGE_CREATE");
const sent = await a.rest("POST", `/api/v9/channels/${hall.id}/messages`, { content: "a note", nonce: "5", flags: 4096 });
check("a message: answered, and back as an event", [sent.status, sent.body.content, (await coming).nonce], [200, "a note", "5"]);
check("... and in the list of requests", discord.requests.at(-1) && (({ method, path: p, body, status }) => [method, p, body.flags, status])(discord.requests.at(-1)), ["POST", `/channels/${hall.id}/messages`, 4096, 200]);
check("an empty body is turned down, as Discord does", (r => [r.status, r.body.code])(await a.rest("POST", `/api/v9/channels/${hall.id}/messages`, {})), [400, 50006]);
check("history: newest first", (await a.rest("GET", `/api/v9/channels/${hall.id}/messages?limit=2`)).body.map(m => m.content)[0], "a note");
coming = next("MESSAGE_UPDATE");
await a.rest("PATCH", `/api/v9/channels/${hall.id}/messages/${sent.body.id}`, { content: "a better note" });
check("an edit comes back", (await coming).content, "a better note");
coming = next("MESSAGE_DELETE");
await a.rest("DELETE", `/api/v9/channels/${hall.id}/messages/${sent.body.id}`);
check("a deletion too", (await coming).id, sent.body.id);
discord.answerNext(r => r.path.endsWith("/typing"), { status: 429, body: { retry_after: 1 } });
check("a script can choose the next answer, once", [(await a.rest("POST", `/api/v9/channels/${hall.id}/typing`)).status, (await a.rest("POST", `/api/v9/channels/${hall.id}/typing`)).status], [429, 204]);
{
    const up = (await a.rest("POST", `/api/v9/channels/${hall.id}/attachments`, { files: [{ id: "0", filename: "SPOILER_x.png", file_size: 3 }] })).body.attachments[0];
    check("an upload goes to the pretend storage", [(await a.rest("PUT", up.upload_url, Buffer.from("abc"))).status, discord.requests.at(-1).body], [200, { bytes: 3 }]);
    const form = Buffer.from('--x\r\nContent-Disposition: form-data; name="payload_json"\r\n\r\n{"content":"p"}\r\n--x\r\nContent-Disposition: form-data; name="files[0]"; filename="a.png"\r\n\r\nPNG\r\n--x--\r\n');
    await a.rest("POST", `/api/v9/channels/${hall.id}/messages`, form, { "content-type": "multipart/form-data; boundary=x", "content-length": form.length });
    check("a form with a file is read", discord.requests.at(-1).body, { content: "p", files: [{ filename: "a.png", size: 3 }] });
    check("pictures are pictures", (await a.rest("GET", "https://cdn.discordapp.com/embed/avatars/0.png")).body.subarray(1, 4).toString(), "PNG");
}
{
    const url = `/api/v9/channels/${hall.id}/typing`, from = discord.requests.length, find = () => discord.mentions(["Hidden"], from);
    check("mentions: nothing yet", find(), []);
    await a.rest("POST", url, { deep: [{ er: "a hidden word" }] });
    await a.rest("POST", `${url}?x=%68idden`);
    await a.rest("POST", url, {}, { "x-name": "HIDDEN" });
    await a.rest("POST", url, Buffer.from('{"er":"h\\u0069dden"}'));
    const packed = zlib.gzipSync('{"a":"hidden"}');
    await a.rest("POST", url, packed, { "content-encoding": "gzip" });
    check("mentions: in the body, the address, a header, escaped, packed", find().length, 5);
    await a.rest("POST", url, Buffer.from("not packed at all"), { "content-encoding": "gzip" });
    check("mentions: a body nobody can read counts", find().at(-1), "POST /channels/:id/typing (unreadable)");
    a.gateway.say({ op: 3, d: { activities: [{ name: "hidden" }] } });
    await discord.waitUntil(() => discord.sent.at(-1).op === 3);
    check("mentions: the gateway too", find().at(-1), "gateway op 3");
}
check("an unknown route: 404, and noted for the end of the run", [(await a.rest("GET", "/api/v9/users/@me/something-new")).status, discord.requests.at(-1).unknown], [404, true]);

// ---- a check script, against a client that does right and one that does wrong
{
    const dir = tempDir(), file = path.join(dir, "vpcore.log"), log = new LogTail(file);
    fs.writeFileSync(file, "js: plugins started in 5 ms\n");
    const write = l => fs.appendFileSync(file, l + "\n");
    const coded = s => s.split("").map(c => c.charCodeAt(0).toString(36)).join(".");
    ok("the helper plugin codes its answers the same way", source("probe.js").includes('.split("").map(c => c.charCodeAt(0).toString(36)).join(".")'));
    let draft = "", open = null, good = true, off = true;
    const post = body => a.rest("POST", `/api/v9/channels/${open}/messages`, body);
    // Stands in for Discord with Cinder: B5Plain, B5Guard and the helper plugin as they should behave (good) or not.
    a.seen = e => {
        if (e.t !== "CINDER_REPLAY") return;
        const { n, what, channel } = e.d;
        if (what === "open") open = channel;
        write(`12:00:00.000 js log: replay ${n} ${coded(JSON.stringify({ value: what === "channel" ? open : what === "draft" ? draft : true }))}`);
    };
    const desk = {
        clear: async () => { draft = ""; }, type: async s => { draft += s; }, shot: async () => "same", settings: async () => { },
        async key(k) {
            if (k !== "enter" || !draft) return;
            const text = draft;
            if (/^plaincancel/.test(text)) return good ? undefined : void await post({ content: text });
            if (text === "@silent guardslow") {
                if (off) { off = false; write(`B5: guard asked, number 1, @silent in the text: ${!good}, silent: ${good}`); setTimeout(() => { draft = good ? "guardslow (checked)" : "@silent guardslow"; }, 1500); return; }
            }
            draft = "";
            await post({ content: text.replace(/^@silent /, ""), flags: /\(checked\)$/.test(text) ? 4096 : 0 });
        },
    };
    // Only the two steps this stand-in plays; the others need the real thing.
    const judge = async () => { const c = new Checks({ discord, log, desk }); await build5.run(c, { only: ["25", "7"] }); return c.results; };
    const right = await judge();
    check("the right client: no step fails", right.map(r => [r.id, r.verdict === "FAIL" ? r.notes : "fine"]), [["25", "fine"], ["7", "fine"]]);
    good = false; off = true;
    const wrong = await judge();
    check("the wrong client: both steps fail", wrong.map(r => [r.id, r.verdict]), [["25", "FAIL"], ["7", "FAIL"]]);

    const c = new Checks({ discord, log, desk });
    check("a check that looks at nothing fails", await c.step("x", "nothing", async () => { }), "FAIL");
    check("a check that throws fails", await c.step("y", "throws", async () => { throw new Error("no"); }), "FAIL");
    check("a step that can't be done here is no pass", await c.step("z", "skipped", async t => { t.ok("a", true); t.skip("no launcher"); t.look("b"); }), "SKIP");
    a.seen = null;
    check("the summary names what the server didn't know", c.summary().unknown, { "GET discord.com/users/@me/something-new": 1 });
}

// ---- a login that isn't the made-up one
alarms = [];
const other = new Client(discord);
other.token = "somebody.elses.login";
check("REST with another login: refused, alarm", [(await other.rest("POST", `/api/v9/channels/${hall.id}/messages`, { content: "private" })).status, alarms.length], [401, 1]);
await other.connect(null);
check("gateway with another login: closed, alarm", [other.closeCode, alarms.length, other.events.some(e => e.t)], [4004, 2, false]);
ok("nothing of it is kept or logged", !JSON.stringify([discord.requests, discord.requests.map(q => q.text), discord.sent, logged, alarms, written]).match(/elses|private"/));

// ---- the kit
{
    const dir = tempDir(), app = path.join(dir, "app"), out = path.join(dir, "new");
    fs.mkdirSync(app);
    let why = ""; try { makeKit({ app, out }); } catch (e) { why = e.message; }
    ok("kit: only from a patched build", why.includes("no build patched with Cinder") && !fs.existsSync(out));
    for (const f of ["Discord.exe", "vpcore.dll", "vp-symbols.json"]) fs.writeFileSync(path.join(app, f), f);
    const node = path.join(dir, "node.exe"); fs.writeFileSync(node, "node");
    const kit = makeKit({ app, out, node, only: "4, cutoff" }), wsb = fs.readFileSync(path.join(out, "replay.wsb"), "utf8");
    ok("kit: the sandbox file names its folders and has no network", wsb.includes(kit) && !wsb.includes("@") && wsb.includes("<Networking>Disable</Networking>"));
    check("kit: all in one folder", ["start.cmd", "node.exe", "app/Discord.exe", "replay/guest/run.mjs", "userplugins/ReplayProbe.js", "userplugins/ReplaySlow.js"].filter(f => !fs.existsSync(path.join(kit, f))), []);
    check("kit: the chosen steps", JSON.parse(fs.readFileSync(path.join(kit, "run.json"), "utf8")).only, ["4", "cutoff"]);
    ok("kit: without a build for a machine that has Cinder", !fs.existsSync(path.join(makeKit({ out: path.join(dir, "bare"), node }), "app")));
    why = ""; try { makeKit({ app, out, node }); } catch (e) { why = e.message; }
    ok("kit: never into a folder that is there", why.includes("exists already"));
}
a.gateway.close();
await discord.close();
done();
