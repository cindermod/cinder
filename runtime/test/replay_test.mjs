// Node test: the pretend Discord of the replay runs (sandbox/replay). A small made-up client talks to
// it the way Discord's does: through a proxy, with TLS, the QR login, REST and the compressed gateway. No Discord, no
// sandbox and nothing outside this process; the certificates stay in memory.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import tls from "node:tls";
import zlib from "node:zlib";
import { R, check, done, ok, tempDir } from "./harness.mjs";
import { LINUX, PURPOSE, whyNotFresh, whyNotSealed, assertSealed, watchSeal } from "../../sandbox/replay/seal.mjs";
import { PretendDiscord } from "../../sandbox/replay/discord.mjs";
import { makeWorld } from "../../sandbox/replay/world.mjs";
import { Checks, LogTail, cinderLog, wait } from "../../sandbox/replay/check.mjs";
import { picture, sizeOf } from "../../sandbox/replay/pictures.mjs";
import { makeSettings, merge, split } from "../../sandbox/replay/proto.mjs";
import { makeKit } from "../../sandbox/replay/make_kit.mjs";
import { fillFolder } from "../../sandbox/replay/guest/linux/folder.mjs";
import { allowAll } from "../../sandbox/replay/guest/userplugins.mjs";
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
    async connect(compress, { token = this.token, initial } = {}) {
        const identify = () => this.gateway.say({ op: 2, d: { token, client_state: initial ? { initial_guild_id: initial } : {} } });
        const until = t => new Promise(f => { this.on = e => e.t === t && f(); });
        const ready = until("READY_SUPPLEMENTAL");
        const closed = new Promise(f => { this.closed = f; });
        this.gateway = await this.ws(`wss://gateway.discord.gg/?encoding=json&v=9${compress ? `&compress=${compress}` : ""}`, e => {
            this.events.push(e);
            if (e.op === 10) this.gateway ? identify() : setTimeout(identify);
            this.on?.(e);
            this.seen?.(e);
        }, () => this.closed());
        await Promise.race([ready, closed]);
    }
}

// ---- the lock
const loop = [{ address: "127.0.0.1", internal: true }], lan = [{ address: "203.0.113.5", internal: false }];
const box = { user: "WDAGUtilityAccount", platform: "win32", machine: "BOX", marker: null };
const vm = { ...box, user: "tester", machine: "cinder-test", marker: { purpose: PURPOSE, machine: "CINDER-TEST" } };
check("lock: a sandbox without a network is fine", whyNotSealed({ ...box, interfaces: { lo: loop } }), "");
ok("lock: a sandbox with a network is not", whyNotSealed({ ...box, interfaces: { lo: loop, Ethernet: lan } }).includes("Ethernet"));
ok("lock: a link-local or IPv6 address counts too", whyNotSealed({ ...box, interfaces: { e: [{ address: "fe80::1", internal: false }] } }));
check("lock: the test VM without a network is fine", whyNotSealed({ ...vm, interfaces: { lo: loop } }), "");
ok("lock: ... with its cable in it is not", whyNotSealed({ ...vm, interfaces: { lo: loop, Ethernet: lan } }).includes("Ethernet"));
check("lock: the VM's file on another machine, or another file, is worth nothing", [{ machine: "OTHER-PC" }, { marker: null }, { marker: {} }, { marker: { purpose: PURPOSE } }, { marker: { purpose: "x", machine: "cinder-test" } },
    { machine: "", marker: { purpose: PURPOSE, machine: "" } }, { platform: "linux", devices: ["lo"] }].map(x => whyNotSealed({ ...vm, interfaces: { lo: loop }, ...x }) !== ""), Array(7).fill(true));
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
{
    const linux = { platform: "linux", user: "tester", machine: LINUX.machine, marker: { purpose: PURPOSE, machine: LINUX.machine }, interfaces: { lo: loop }, devices: ["lo"] };
    check("lock: the Linux sandbox is fine", whyNotSealed(linux), "");
    check("lock: ... not with a network card, up or down, another name, or without its file",
        [{ devices: ["lo", "eth0"] }, { interfaces: { lo: loop, eth0: lan } }, { machine: "desk" }, { machine: "desk", marker: { purpose: PURPOSE, machine: "desk" } }, { marker: null }].map(x => whyNotSealed({ ...linux, ...x }) !== ""), Array(5).fill(true));
}
let refused = ""; try { assertSealed(); } catch (e) { refused = e.message; }
ok("lock: assertSealed throws here", refused.startsWith("refused"));
{
    let net = "", told = [];
    const stop = watchSeal(w => told.push(w), { every: 5, look: () => net });
    await wait(30); net = "a network"; await wait(40); stop();
    check("lock: a network that comes up later is told once", told, ["a network"]);
}

// ---- the files keep their promises
const source = f => fs.readFileSync(path.join(HERE, f), "utf8").replace(/\r\n/g, "\n");     // (git may check out CRLF on Windows)
const serverFiles = ["discord.mjs", "ws.mjs", "cert.mjs", "world.mjs", "check.mjs", "build5.mjs", "seal.mjs", "pictures.mjs", "proto.mjs"];
const WAYS_OUT = /\bfetch\(|\b(?:https?|net|tls)\.(?:request|get|connect|createConnection)\(|new WebSocket|node:(?:net|https|dns|dgram|http2)|child_process/;
check("the server has no way to open a connection", serverFiles.filter(f => WAYS_OUT.test(source(f))), []);
check("it listens on loopback only", [...source("discord.mjs").matchAll(/\.listen\(([^)]*)\)/g)].map(m => m[1]), ["port, \"127.0.0.1\", done"]);
{
    const run = source("guest/run.mjs"), at = run.indexOf("\nassertSealed();\nassertFresh();\n"), acts = run.search(/execFileSync\("|mkdirSync\(|writeFileSync\(|new PretendDiscord|new Desk/);
    ok("run.mjs asks the lock before it does anything", at > 0 && at < acts, `${at} ${acts}`);
    const linux = source("guest/linux/run.mjs"), asks = linux.indexOf("\nassertSealed();\nassertFresh();\n"), first = linux.search(/execFileSync\("|spawnSync\("|mkdirSync\(|writeFileSync\(|new PretendDiscord|new Desk/);
    ok("... on Linux too", asks > 0 && asks < first, `${asks} ${first}`);
    ok("the Linux sandbox gets a network of its own, without a card", /exec bwrap --unshare-all /.test(source("guest/linux/enter.sh")) && !/--share-net/.test(source("guest/linux/enter.sh")));
    // Inside the sandbox: only a socket file (the orders of a held run) is ever connected to.
    const inside = fs.readdirSync(path.join(HERE, "guest/linux")).map(f => `guest/linux/${f}`).concat("linux.mjs", "linux_tour.mjs");
    const lines = inside.flatMap(f => source(f).split("\n").filter(l => /\bfetch\(|\b(?:https?|net|tls)\.(?:request|get|connect|createConnection)\(|new WebSocket|node:(?:https?|dns|dgram|http2|tls)|\b(?:curl|wget|urllib|requests|socket)\b.*https?:/.test(l)).map(l => `${f}: ${l.trim()}`));
    check("the Linux files open no connection but to the run's own socket file", lines.filter(l => !/^guest\/linux\/talk\.mjs: .*net\.connect\((?:process\.argv\[2\]|file)/.test(l)), []);
    ok("a login that isn't the made-up one, or a network, ends a Linux run", /onAlarm: why => end\(/.test(linux) && /\nwatchSeal\(why => end\(/.test(linux));
    // What is built, installed or released takes nothing from here.
    const repo = path.join(R, ".."), makers = ["runtime/build.sh", "runtime/build.cmd", "tools/release.py", ...["install", "installer", "launcher", "patcher"].flatMap(d => fs.readdirSync(path.join(repo, d)).map(f => `${d}/${f}`))].filter(f => fs.statSync(path.join(repo, f)).isFile());
    check("no build, installer or release takes files from sandbox/", makers.filter(f => /\bsandbox[\\/]/.test(fs.readFileSync(path.join(repo, f), "utf8"))), []);
    ok("both runs allow their user plugins, after they are copied", [run, source("guest/linux/folder.mjs")].every(s => /cpSync\([^]*"user-plugins\.json"\), allowAll\(/.test(s)));
    ok("a run that ends stops Cinder's launcher before Discord, so that it starts none afterwards", /\["Cinder\.exe", "Discord\.exe"\]\) try \{ execFileSync\("taskkill/.test(run)
        && /if \(first\) send\(first\);\s*for \(const \{ pid \} of await this\.discords\(\)\)/.test(source("guest/linux/desk.mjs")));
    ok("desk.ps1 knows Cinder's DLL by its name and by the old one", /ModuleName -in 'cindercore\.dll', 'vpcore\.dll'/.test(source("guest/desk.ps1")));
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

ok("the login is made up anew for each run", discord.token && new PretendDiscord().token !== discord.token);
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
    await c.connect(compress, { initial: forge.id });
    check(`gateway (${compress ?? "plain"}): the guild the client asks for before READY, numbered`, c.events.filter(e => e.t).map(e => [e.t, e.s]), [["INITIAL_GUILD", 1], ["READY", 2], ["READY_SUPPLEMENTAL", 3]]);
    const [initial, ready] = [c.events[1].d, c.events[2].d];
    check("... READY leaves that guild's channels out, the other's not", [initial.members.length, ready.guilds[0].channels.length, ready.guilds[1].channels.length > 0], [forge.members.length, 0, true]);
    c.gateway.close();
}
await discord.waitUntil(() => discord.sessions.size === 0);
await a.connect("zstd-stream");
check("a client that asks for no guild gets none first", [a.events.filter(e => e.t).map(e => e.t)[0], a.events.find(e => e.t === "READY").d.guilds[0].channels.length > 0], ["READY", true]);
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

// ---- the synced settings: a change replaces its sections and leaves the others
{
    const guilds = world.guilds.map(g => g.id), before = makeSettings({ folders: [{ guilds }], theme: "dark" }), light = makeSettings({ folders: [], theme: "light" });
    const appearance = Buffer.concat(split(light).filter(([no]) => no === 13).map(([, b]) => b)), after = merge(before, appearance);
    check("settings: the same sections, in order", split(after).map(([no]) => no), split(before).map(([no]) => no));
    ok("settings: the theme is the new one, the folders the old ones", after.includes(appearance) && split(before).filter(([no]) => no === 14).every(([, b]) => after.includes(b)));
    check("settings: a piece cut off is an error", (() => { try { split(before.subarray(0, -1)); return ""; } catch (e) { return e.message; } })(), "cut off");
}
check("pictures: a PNG of the size asked for, the same for the same name", [sizeOf(picture("moth", 30, 20)), picture("moth", 9).equals(picture("moth", 9)), picture("moth", 9).equals(picture("lens", 9))], [{ width: 30, height: 20 }, true, false]);

// ---- a run's user plugins are allowed the way Cinder writes it down (core/user_plugins.h)
{
    const dir = tempDir(), sha = s => crypto.createHash("sha256").update(s).digest("hex");
    fs.mkdirSync(path.join(dir, "two/lib"), { recursive: true });
    const one = "export default 1;\n", two = 'import "./lib/b";\n', lib = "import '../gone.js';\n";
    fs.writeFileSync(path.join(dir, "one.js"), one); fs.writeFileSync(path.join(dir, "two/index.js"), two); fs.writeFileSync(path.join(dir, "two/lib/b.js"), lib); fs.writeFileSync(path.join(dir, "notes.txt"), "");
    const { format, plugins } = JSON.parse(allowAll(dir));
    check("user plugins: a file, and a folder with what it imports", [format, Object.fromEntries(Object.entries(plugins).map(([k, p]) => [k, p.allowed && p.sha256]))],
        [1, { "one.js": sha(`6:one.js${one.length}:${one}`), "two/index.js": sha(`12:two/index.js${two.length}:${two}12:two/lib/b.js${lib.length}:${lib}`) }]);
}

// ---- Cinder's installer takes the folder that a Linux run fills first, plugins and all
if (process.platform === "linux") {
    const dir = tempDir(), folder = path.join(dir, "cinder"), own = path.join(dir, "Mine.js");
    fs.writeFileSync(own, "export default 1;\n");
    fillFolder(folder, path.join(HERE, "probe.js"), [own]);
    const asks = () => { const p = spawnSync("python3", ["-c", "import sys; sys.path.insert(0, sys.argv[1]); import linux; linux.refuse_foreign(sys.argv[2])", path.join(R, "../patcher"), folder], { encoding: "utf8" }); return [p.status, /holds other files/.test(p.stderr)]; };
    check("the installer takes the folder of a Linux run", [asks(), fs.readdirSync(path.join(folder, "userplugins"))], [[0, false], ["Mine.js", "ReplayProbe.js"]]);
    fs.rmSync(path.join(folder, ".cinder-folder"));
    check("... and only because the run says whose it is", asks(), [1, true]);
}

// ---- a check script, against a client that does right and one that does wrong
{
    const dir = tempDir(), file = path.join(dir, "vpcore.log"), log = new LogTail(file);
    const both = cinderLog(dir), names = [path.basename(both.file)];
    fs.writeFileSync(file, ""); names.push(path.basename(both.file));
    fs.writeFileSync(path.join(dir, "cindercore.log"), ""); names.push(path.basename(both.file));
    check("log: Cinder's, by its name and by the old one", names, ["cindercore.log", "vpcore.log", "cindercore.log"]);
    fs.rmSync(path.join(dir, "cindercore.log")); fs.rmSync(file);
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
const elsewhere = [];
for (const url of ["https://cdn.discordapp.com/embed/avatars/0.png", "https://media.discordapp.net/x.png", "https://discord.com/anything", "https://gateway.discord.gg/"]) { const from = alarms.length; elsewhere.push([(await other.rest("GET", url)).status, alarms.length - from]); }
check("... and to every other host it plays", elsewhere, Array(4).fill([401, 1]));
alarms.length = 1;
await other.connect(null);
check("gateway with another login: closed, alarm", [other.closeCode, alarms.length, other.events.some(e => e.t)], [4004, 2, false]);
ok("nothing of it is kept or logged", !JSON.stringify([discord.requests, discord.requests.map(q => q.text), discord.sent, logged, alarms, written]).match(/elses|private"/));

// ---- the kit
{
    const dir = tempDir(), app = path.join(dir, "app"), out = path.join(dir, "new");
    fs.mkdirSync(app);
    let why = ""; try { makeKit({ app, out }); } catch (e) { why = e.message; }
    ok("kit: only from a patched build", why.includes("no build patched with Cinder") && !fs.existsSync(out));
    for (const f of ["Discord.exe", "cindercore.dll", "vp-symbols.json"]) fs.writeFileSync(path.join(app, f), f);
    const node = path.join(dir, "node.exe"); fs.writeFileSync(node, "node");
    const kit = makeKit({ app, out, node, only: "4, cutoff" }), wsb = fs.readFileSync(path.join(out, "replay.wsb"), "utf8");
    ok("kit: the sandbox file names its folders and has no network", wsb.includes(kit) && !wsb.includes("@") && wsb.includes("<Networking>Disable</Networking>"));
    check("kit: all in one folder", ["start.cmd", "node.exe", "app/Discord.exe", "replay/guest/run.mjs", "userplugins/ReplayProbe.js", "userplugins/ReplaySlow.js"].filter(f => !fs.existsSync(path.join(kit, f))), []);
    check("kit: the chosen steps", JSON.parse(fs.readFileSync(path.join(kit, "run.json"), "utf8")).only, ["4", "cutoff"]);
    ok("kit: without a build for a machine that has Cinder", !fs.existsSync(path.join(makeKit({ out: path.join(dir, "bare"), node }), "app")));
    why = ""; try { makeKit({ app, out, node }); } catch (e) { why = e.message; }
    ok("kit: never into a folder that is there", why.includes("exists already"));
}

// ---- the Linux sandbox itself (guest/linux/enter.sh), with a stand-in for Phoenix. Where bubblewrap can't run (some CI machines), only
// the checks above look at it.
if (process.platform === "linux" && spawnSync("bwrap", ["--unshare-all", "--ro-bind", "/", "/", "true"]).status === 0) {
    const root = tempDir(), home = path.join(root, "home"), phoenix = path.join(root, "phoenix"), secret = "somebodys-own-login";
    fs.mkdirSync(path.join(phoenix, "bin"), { recursive: true });
    fs.writeFileSync(path.join(phoenix, "bin/discord-phoenix"), "", { mode: 0o755 });
    // The person's own home, with a Discord that is signed in
    for (const d of [".config/discord", ".local/share/discord-phoenix", ".cache/discord-phoenix", ".local/share/keyrings"]) { fs.mkdirSync(path.join(home, d), { recursive: true }); fs.writeFileSync(path.join(home, d, secret), secret); }
    const enter = (rig, name, ...command) => {
        const run = path.join(root, name), p = spawnSync(path.join(rig, "guest/linux/enter.sh"), ["--phoenix", phoenix, "--tree", path.join(R, ".."), "--run", run, "--", ...command],
            { encoding: "utf8", timeout: 60000, env: { ...process.env, HOME: home, DISCORD_TOKEN: secret, DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" } });
        return { code: p.status, text: p.stdout + p.stderr, out: fs.readdirSync(path.join(run, "out")) };
    };
    const look = enter(HERE, "look", "sh", "-c", `tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d " "; ls -A /home; ls -A /home/tester; ls -A "$1" 2>&1 | grep -c .; env | grep -c -e "$2" -e DBUS_SESSION; hostname`, "sh", root, secret);
    // (ls says that the folder isn't there: one line)
    check("the Linux sandbox: only loopback, an empty home, nothing of the person's own home, variables or session", look.text.trim().split("\n"), ["lo", "tester", "1", "0", LINUX.machine]);
    const seal = `import { whyNotSealed, whyNotFresh } from "/opt/replay/seal.mjs"; import net from "node:net";
        const s = net.connect(443, "203.0.113.5"); s.on("error", e => console.log(JSON.stringify([whyNotSealed(), whyNotFresh(), e.code])));`;
    const node = enter(HERE, "seal", "node", "--input-type=module", "-e", seal);
    if (/not found|No such file/.test(node.text)) console.log("(no node in /usr/bin: the lock isn't tried inside the sandbox)");
    else {
        check("... the lock lets it run, and an address outside can't be reached", node.text.trim(), '["","","ENETUNREACH"]');
        // The same sandbox with this machine's network: the run refuses before it does anything
        const open = path.join(root, "open");
        fs.cpSync(HERE, open, { recursive: true });
        const file = path.join(open, "guest/linux/enter.sh");
        fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("--unshare-all ", "--unshare-all --share-net "));
        const { code, text, out } = enter(open, "net", "node", "/opt/replay/guest/linux/run.mjs");
        ok("... with a network the run refuses and leaves nothing", code !== 0 && /refused: (?:the sandbox|the machine) has a network .*Nothing was started or changed/.test(text) && !out.length, `${code} ${text} ${out}`);
    }
} else if (process.platform === "linux") console.log("(bubblewrap can't run here: the Linux sandbox itself isn't tried)");

// ---- runs on Linux that wait for a place (linux.mjs)
if (process.platform === "linux" && spawnSync("flock", ["--version"]).status === 0) {
    const root = tempDir(), phoenix = path.join(root, "phoenix");
    fs.mkdirSync(path.join(phoenix, "bin"), { recursive: true });
    fs.writeFileSync(path.join(phoenix, "bin/discord-phoenix"), "");
    const command = [path.join(HERE, "linux.mjs")], options = { env: { ...process.env, CINDER_REPLAY_DIR: root, CINDER_PHOENIX: phoenix }, encoding: "utf8", timeout: 40000 };
    const run = (...args) => { const p = spawnSync(process.execPath, [...command, ...args], options); return { code: p.status, text: p.stdout + p.stderr }; };
    // Somebody else has both places
    const others = [1, 2].map(i => spawn("flock", [path.join(root, `place.${i}`), "sleep", "60"], { stdio: "ignore", detached: true }));
    await wait(300);
    const follows = spawn(process.execPath, [...command, "start", "--stock", "--name", "waiting"], { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let said = ""; follows.stdout.on("data", d => { said += d; }); follows.stderr.on("data", d => { said += d; });
    const over = new Promise(good => follows.on("exit", good));
    for (let i = 0; i < 100 && !/waits: other runs/.test(said); i++) await wait(100);
    ok("a third run waits and says so", /waits: other runs have the places/.test(said), said);
    ok("the list says it as well", /^waiting\twaits for a place/m.test(run("list").text), run("list").text);
    check("an order to it is refused", run("do", "waiting", "1").code, 6);
    check("a name that means another folder: not started, and nothing is deleted", [...[".", "..", "../runs"].map(n => run("start", "--stock", "--name", n).code), fs.existsSync(path.join(root, "runs/waiting"))], [2, 2, 2, true]);
    {   // Folders that no run made: somebody's own, and a link to one that looks like a run's
        const own = path.join(root, "runs/photos"), far = path.join(root, "far");
        for (const [d, f] of [[own, "holiday.txt"], [far, "letter.txt"], [far, "made-by-cinder-replay"]]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, f), "mine"); }
        for (const [to, link] of [[far, "link"], [path.join(root, "nowhere"), "dangling"]]) spawnSync("ln", ["-s", to, path.join(root, "runs", link)]);   // (a test may not make links itself)
        const said = [];
        for (const n of ["photos", "link", "dangling"]) for (const c of [["start", "--stock", "--name", n], ["stop", n], ["hold-place", n]]) { const { code, text } = run(...c); said.push(code === 2 && text.includes(path.join(root, "runs", n)) && text.includes("left alone")); }
        check("a folder that no run made, or a link: refused by its name", said, Array(9).fill(true));
        check("... and nothing in it changes", [fs.readdirSync(own), fs.readdirSync(far).sort(), fs.readdirSync(path.join(root, "runs")).sort()], [["holiday.txt"], ["letter.txt", "made-by-cinder-replay"], ["dangling", "link", "photos", "waiting"]]);
        // Another folder with other things in it as CINDER_REPLAY_DIR
        const other = path.join(root, "other"); fs.mkdirSync(path.join(other, "runs/work"), { recursive: true }); fs.writeFileSync(path.join(other, "runs/work/paper.txt"), "mine");
        const p = spawnSync(process.execPath, [...command, "start", "--stock", "--name", "work"], { ...options, env: { ...options.env, CINDER_REPLAY_DIR: other } });
        check("... also with a CINDER_REPLAY_DIR that has other things in it", [p.status, fs.readdirSync(path.join(other, "runs/work"))], [2, ["paper.txt"]]);
        fs.rmSync(own, { recursive: true }); spawnSync("rm", ["link", "dangling"], { cwd: path.join(root, "runs") });
    }
    check("the same name twice: not started", run("start", "--stock", "--name", "waiting").code, 2);
    const pid = Number(fs.readFileSync(path.join(root, "runs/waiting/pid"), "utf8"));
    check("it can be stopped while it waits", run("stop", "waiting").code, 0);
    ok("nothing of it stays", !fs.existsSync(`/proc/${pid}`) && /^waiting\tdone 6/m.test(run("list").text), run("list").text);
    check("who follows it is told", await over, 6);
    for (const o of others) process.kill(-o.pid);   // with its sleep
    // The holder's state is empty for a moment while it is written: the run isn't over then
    const holder = spawn("sh", ["-c", "sleep 30; :", "hold-place", "moment"], { stdio: "ignore", detached: true }), moment = path.join(root, "runs/moment");
    fs.mkdirSync(path.join(moment, "out"), { recursive: true });
    fs.writeFileSync(path.join(moment, "pid"), String(holder.pid));
    fs.writeFileSync(path.join(moment, "made-by-cinder-replay"), "");
    fs.writeFileSync(path.join(moment, "state"), "");
    const listed = spawn(process.execPath, [...command, "list"], { ...options, stdio: ["ignore", "pipe", "ignore"] });
    let list = ""; listed.stdout.on("data", d => { list += d; });
    const told = new Promise(good => listed.on("close", good));
    await wait(400); fs.writeFileSync(path.join(moment, "state"), "runs"); await told;
    ok("a run whose state is being written isn't over", /^moment\tstarts/m.test(list), list);
    process.kill(-holder.pid);
}

a.gateway.close();
await discord.close();
done();
