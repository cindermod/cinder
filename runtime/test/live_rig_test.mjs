// The live rig's made-up Discord (live/server.mjs), without a client: a small one of our own goes through its
// proxy, logs in, reads and writes. Needs openssl for a certificate.
import "./keep_in_folder.mjs";
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { decode, encode } from "./live/etf.mjs";
import { murmur3 } from "./live/gateway.mjs";
import { fields, merge, message } from "./live/proto.mjs";
import { isOurs, start } from "./live/server.mjs";
import { Socket, frame } from "./live/ws.mjs";

if (!zlib.createZstdDecompress || spawnSync("openssl", ["version"]).status !== 0) {
    process.stdout.write("live_rig_test: skipped, needs openssl and node 22.15\n");
    process.exit(0);
}

let checks = 0;
const same = (a, b, what) => { assert.deepStrictEqual(a, b, what); checks++; };
const ok = (v, what) => { assert.ok(v, what); checks++; };

// ---- helpers of the server
const value = { a: [1, -5, 300, 1.5, null, true, false, "häh"], big: "123456789012345678", none: {}, empty: [] };
same(decode(encode(value)), value, "etf there and back");
same(murmur3("hello"), 613153351, "murmur3");
const proto = message([[1, 5], [2, "text"], [3, [[1, true]]]]);
same(fields(proto).length, 3, "protobuf fields");
same(fields(merge(proto, message([[1, 7]]))).length, 3, "a merged field takes the old one's place");
for (const [host, ours] of [["discord.com", true], ["cdn.discordapp.com", true], ["notdiscord.com", false], ["discord.com.example.org", false], ["example.com", false]]) same(isOurs(host), ours, host);

// ---- the server
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "rig-"));
const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=discord.com", "-addext", "subjectAltName=DNS:discord.com,DNS:*.discord.com,DNS:*.discord.gg,DNS:*.discordapp.com,DNS:*.discord.media,DNS:api.tenor.com",
    "-keyout", path.join(folder, "key.pem"), "-out", path.join(folder, "cert.pem")]);
same(made.status, 0, `openssl: ${made.stderr}`);
const rig = await start({ folder, quiet: true });
const ca = fs.readFileSync(path.join(folder, "cert.pem"));

async function tunnel(host) {
    const req = http.request({ host: "127.0.0.1", port: rig.port, method: "CONNECT", path: `${host}:443`, agent: false }).end();
    const [res, socket] = await once(req, "connect");
    if (res.statusCode !== 200) {
        socket.destroy();
        return res.statusCode;
    }
    const s = tls.connect({ socket, servername: host, ca });
    await once(s, "secureConnect");
    return s;
}

async function get(host, where, { method = "GET", body, type = "application/json" } = {}) {
    const socket = await tunnel(host);
    const data = body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body);
    const req = http.request({ createConnection: () => socket, method, path: where, headers: { host, ...data ? { "content-type": type, "content-length": Buffer.byteLength(data) } : {} } }).end(data ?? undefined);
    const [res] = await once(req, "response");
    const parts = await res.toArray();
    socket.destroy();
    const raw = Buffer.concat(parts);
    return { status: res.statusCode, type: res.headers["content-type"], raw, json: /json/.test(res.headers["content-type"] ?? "") ? JSON.parse(raw) : undefined };
}
const api = (method, where, body) => get("discord.com", `/api/v9${where}`, { method, body });

async function control(where, body, headers = {}) {
    const req = http.request({ host: "127.0.0.1", port: rig.control, path: where, method: body ? "POST" : "GET", headers, agent: false }).end(body && JSON.stringify(body));
    const [res] = await once(req, "response");
    const raw = Buffer.concat(await res.toArray());
    return { status: res.statusCode, json: raw.length ? JSON.parse(raw) : null };
}

/** A gateway connection that keeps what comes in. */
async function gateway({ encoding = "json", compress = "zstd-stream", host = "gateway.discord.gg" } = {}) {
    const socket = await tunnel(host);
    socket.write(`GET /?v=9&encoding=${encoding}${compress ? `&compress=${compress}` : ""} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
    let head = Buffer.alloc(0);
    while (!head.includes("\r\n\r\n")) head = Buffer.concat([head, (await once(socket, "data"))[0]]);
    const cut = head.indexOf("\r\n\r\n") + 4;
    ok(head.subarray(0, cut).toString().includes("s3pPLMBiTxaQ9kYGzzhZRbK+xOo="), "the websocket answer of RFC 6455");
    const all = [], waiting = [], ws = new Socket(socket);
    const take = data => {
        const p = encoding === "etf" ? decode(data) : JSON.parse(data);
        all.push(p);
        for (const w of [...waiting]) w();
    };
    const inflate = compress === "zstd-stream" ? zlib.createZstdDecompress() : compress ? zlib.createInflate({ flush: zlib.constants.Z_SYNC_FLUSH }) : null;
    // one frame is one message, also inside the stream
    let queue = Promise.resolve();
    ws.on("message", data => {
        if (!inflate) return take(data);
        queue = queue.then(() => new Promise(done => {
            const parts = [], more = d => parts.push(d);
            inflate.on("data", more);
            inflate.write(data, () => setImmediate(() => {
                inflate.off("data", more);
                take(Buffer.concat(parts));
                done();
            }));
        }));
    });
    if (head.length > cut) ws.read(head.subarray(cut));
    const wait = (test, what) => new Promise((yes, no) => {
        const look = () => {
            const i = all.findIndex(test);
            if (i < 0) return;
            clearTimeout(timer);
            waiting.splice(waiting.indexOf(look), 1);
            yes(all.splice(i, 1)[0]);
        };
        const timer = setTimeout(() => no(new Error(`${what} never came; there are ${all.map(p => p.t ?? `op ${p.op}`)}`)), 10000);
        waiting.push(look);
        look();
    });
    return {
        send: (op, d) => socket.write(frame(encoding === "etf" ? 2 : 1, encoding === "etf" ? encode({ op, d }) : Buffer.from(JSON.stringify({ op, d })), Buffer.from([1, 2, 3, 4]))),
        op: n => wait(p => p.op === n, `op ${n}`),
        event: (t, test = () => true) => wait(p => p.t === t && test(p.d), t).then(p => p.d),
        left: () => all,
        ended: once(socket, "close"),
        close: () => { socket.destroy(); inflate?.destroy(); },
    };
}

try {
    // nothing leaves the machine
    same(await tunnel("example.com"), 403, "a foreign name is refused");
    const plain = http.request({ host: "127.0.0.1", port: rig.port, path: "http://discord.com/", agent: false }).end();
    const [refused] = await once(plain, "response");
    refused.resume();
    same(refused.statusCode, 403, "so is plain http");

    // an answer for another site, made up here
    same(await tunnel("api.tenor.com"), 403, "a site without an answer is refused");
    same((await control("/web", { url: "http://api.tenor.com" })).json.error, "only https", "only https");
    await control("/web", { url: "https://api.tenor.com/v1/", body: { results: [] } });
    await control("/web", { url: "https://api.tenor.com/v1/word", status: 418, body: "tea", type: "text/plain" });
    same((await get("api.tenor.com", "/v1/search?q=a")).json, { results: [] }, "a made-up answer");
    same((await get("api.tenor.com", "/v1/word?q=a")).status, 418, "the longest start of the address wins");
    await control("/web", { url: "https://api.tenor.com/v1/gif", base64: "R0lG", type: "image/gif" });
    same([(await get("api.tenor.com", "/v1/gif")).raw.toString(), (await get("api.tenor.com", "/v1/gif")).type], ["GIF", "image/gif"], "a file");
    same((await get("api.tenor.com", "/other")).status, 404, "nothing for other addresses of the site");
    same(await tunnel("example.com"), 403, "other sites stay refused");

    // logging in
    const login = await api("POST", "/auth/login", { login: "rig.tester@example.invalid", password: "x" });
    same([login.status, typeof login.json.token], [200, "string"], "any password will do");
    const me = await api("GET", "/users/@me");
    same(me.json.username, "rig.tester");

    let first;
    for (const how of [{}, { encoding: "etf", compress: null }, { encoding: "etf", compress: "zlib-stream" }, { compress: null }]) {
        const g = await gateway(how), what = JSON.stringify(how);
        ok((await g.op(10)).d.heartbeat_interval > 1000, `hello ${what}`);
        g.send(2, { token: login.json.token, capabilities: 1767421, properties: {} });
        const ready = await g.event("READY");
        same([ready.user.id, ready.guilds.length], [me.json.id, 3], `READY ${what}`);
        await g.event("READY_SUPPLEMENTAL");
        g.send(1, 2);
        await g.op(11);
        if (how.encoding || how.compress === null) g.close();
        else first = { g, ready };
    }
    const { g, ready } = first;
    const world = (await control("/world")).json, home = world.guilds.find(x => x.channels.general), general = home.channels.general;

    // members
    g.send(37, { subscriptions: { [home.id]: { typing: true, channels: { [general]: [[0, 99]] } } } });
    const list = await g.event("GUILD_MEMBER_LIST_UPDATE");
    same(list.guild_id, home.id);
    const rows = list.ops.find(o => o.op === "SYNC").items;
    ok(rows.some(r => r.group) && rows.filter(r => r.member).length > 20, "groups and members");
    same(rows.filter(r => r.group).reduce((n, r) => n + r.group.count, 0), rows.filter(r => r.member).length, "the groups' numbers are right");
    g.send(8, { guild_id: [home.id], query: "pixel", limit: 5 });
    same((await g.event("GUILD_MEMBERS_CHUNK")).members[0].user.global_name, "Pixel Pancake");

    // a message's life
    const sent = await api("POST", `/channels/${general}/messages`, { content: "hello rig", nonce: "42" });
    const mine = await g.event("MESSAGE_CREATE", d => d.id === sent.json.id);
    same([mine.content, mine.nonce, mine.author.id], ["hello rig", "42", me.json.id]);
    await api("PATCH", `/channels/${general}/messages/${mine.id}`, { content: "changed" });
    same((await g.event("MESSAGE_UPDATE", d => d.id === mine.id)).content, "changed");
    await api("PUT", `/channels/${general}/messages/${mine.id}/reactions/${encodeURIComponent("👍")}/@me`);
    same((await g.event("MESSAGE_REACTION_ADD", d => d.message_id === mine.id)).emoji.name, "👍");
    const page = await api("GET", `/channels/${general}/messages?limit=10`);
    same([page.json.length, page.json[0].id, page.json[0].content, page.json[0].reactions[0].me], [10, mine.id, "changed", true]);
    const before = await api("GET", `/channels/${general}/messages?limit=5&before=${page.json[9].id}`);
    ok(before.json.every(m => BigInt(m.id) < BigInt(page.json[9].id)), "older messages");
    await api("DELETE", `/channels/${general}/messages/${mine.id}`);
    await g.event("MESSAGE_DELETE", d => d.id === mine.id);
    const form = "--X\r\nContent-Disposition: form-data; name=\"payload_json\"\r\n\r\n{\"content\":\"with a file\"}\r\n--X\r\nContent-Disposition: form-data; name=\"files[0]\"; filename=\"a.txt\"\r\n\r\nabc\r\n--X--\r\n";
    const upload = await get("discord.com", `/api/v9/channels/${general}/messages`, { method: "POST", body: form, type: "multipart/form-data; boundary=X" });
    same(upload.json.content, "with a file");
    const search = await api("GET", `/guilds/${home.id}/messages/search?content=duck`);
    ok(search.json.total_results > 0 && search.json.messages.flat().every(m => /duck/i.test(m.content)), "search");

    // every channel the account sees has messages, a profile for everybody, and pictures
    for (const c of ready.private_channels) same((await api("GET", `/channels/${c.id}/messages?limit=50`)).status, 200, `channel ${c.id}`);
    for (const id of Object.values(world.users).slice(0, 5)) same((await api("GET", `/users/${id}/profile?guild_id=${home.id}`)).json.user.id, id);
    const picture = await get("cdn.discordapp.com", `/avatars/${me.json.id}/abc.webp?size=64`);
    same([picture.status, picture.type, picture.raw.readUInt32BE(16)], [200, "image/png", 64], "a picture of the wanted size");
    same((await get("cdn.discordapp.com", "/attachments/1/2/a.gif")).raw.subarray(0, 6).toString(), "GIF89a");
    same((await api("GET", "/no/such/thing")).status, 404);
    ok((await control("/missing")).json.some(m => m.text === "GET /no/such/thing"), "what is missing is noted");

    // the control port
    same((await control("/state", null, { origin: "https://example.com" })).status, 403, "not for web pages");
    same((await control("/state", null, { host: "example.com" })).status, 403, "not under another name");
    same((await control("/nothing")).status, 404);
    same((await control("/message", { channel: "no such" })).status, 400);
    const had = (await control("/messages?channel=general&limit=100000")).json;
    same((await control("/history", { channel: "general", count: 120 })).json, { messages: had.length + 120 });
    const has = (await control("/messages?channel=general&limit=100000")).json;
    ok(has.every((m, i) => !i || BigInt(has[i - 1].id) < BigInt(m.id)), "older messages, in order");
    same(has.at(-1).id, had.at(-1).id, "after them the ones it had");
    await control("/event", { t: "RIG_TEST", d: { x: 1 } });
    same(await g.event("RIG_TEST"), { x: 1 });
    await control("/message", { channel: "general", author: "Pixel Pancake", content: "hi" });
    same((await g.event("MESSAGE_CREATE", d => d.content === "hi")).author.global_name, "Pixel Pancake");
    await control("/typing", { channel: "general", author: "Pixel Pancake" });
    same((await g.event("TYPING_START")).channel_id, general);
    await control("/reaction", { channel: "general", author: "Pixel Pancake", emoji: "🦆" });
    same((await g.event("MESSAGE_REACTION_ADD")).emoji.name, "🦆");
    await control("/presence", { user: "Pixel Pancake", status: "idle" });
    same((await g.event("PRESENCE_UPDATE")).status, "idle");
    // pinning, and what the server's settings pages need to open
    await api("PUT", `/channels/${general}/messages/pins/${page.json[1].id}`);
    ok((await g.event("MESSAGE_UPDATE", d => d.id === page.json[1].id)).pinned, "pinned");
    same((await g.event("MESSAGE_CREATE", d => d.type === 6)).message_reference.message_id, page.json[1].id, "and the channel says so");
    same((await api("GET", `/guilds/${home.id}/profile`)).json.name, home.name);
    for (const what of ["onboarding", "welcome-screen", "member-verification"]) same((await api("GET", `/guilds/${home.id}/${what}`)).json.guild_id, home.id, what);

    const lounge = home.channels["Voice Lounge"];
    await control("/voice", { user: "Pixel Pancake", channel: "Gaming" });
    same((await g.event("VOICE_STATE_UPDATE")).channel_id, home.channels.Gaming);
    await control("/voice", { user: "Pixel Pancake" });
    same((await g.event("VOICE_STATE_UPDATE")).channel_id, null);
    await control("/call", { channel: "Pixel Pancake" });
    same((await g.event("CALL_CREATE")).ringing, [me.json.id]);
    g.send(4, { guild_id: home.id, channel_id: lounge, self_mute: true, self_deaf: false });
    same([(await g.event("VOICE_STATE_UPDATE")).self_mute, (await control("/state")).json.voice], [true, lounge]);
    ok((await control("/sent?op=4")).json.length === 1, "what the client sent");
    const call = await g.event("VOICE_SERVER_UPDATE"), v = await gateway({ compress: null, host: call.endpoint.replace(/:\d+$/, "") });
    ok((await v.op(8)).d.heartbeat_interval > 1000, "the voice server's hello");
    v.send(0, { user_id: me.json.id, token: call.token, streams: [] });
    const spot = (await v.op(2)).d;
    same([spot.ip, spot.modes.length > 0], ["127.0.0.1", true], "a voice server on this machine");
    v.send(1, { protocol: "udp", data: { mode: spot.modes[0] } });
    const agreed = (await v.op(4)).d;
    same([agreed.mode, agreed.secret_key.length], [spot.modes[0], 32], "a call is agreed on");
    v.send(3, { t: 7 });
    same((await v.op(6)).d.t, 7, "a heartbeat");
    v.close();
    ok(!JSON.stringify((await control("/sent")).json).includes(login.json.token), "the token isn't shown");

    // logging in again on the same connection: everything comes once
    await control("/reconnect", { fresh: true });
    await g.op(9);
    g.send(2, { token: login.json.token, properties: {} });
    ready.session_id = (await g.event("READY")).session_id;
    await control("/event", { t: "RIG_ONCE", d: {} });
    await g.event("RIG_ONCE");
    await control("/event", { t: "RIG_THEN", d: {} });
    await g.event("RIG_THEN");
    ok(!g.left().some(p => p.t === "RIG_ONCE"), "an event comes once after a second login");
    g.send(4, null);
    await control("/event", { t: "RIG_ALIVE", d: {} });
    await g.event("RIG_ALIVE");
    ok(true, "a frame the server can't use doesn't end it");

    // coming back
    await control("/reconnect", {});
    await g.op(7);
    const seen = (await control("/event", { t: "RIG_LAST", d: {} })) && await g.event("RIG_LAST");
    same(seen, {});
    g.close();
    await new Promise(r => setTimeout(r, 50));
    await control("/event", { t: "RIG_MISSED", d: { y: 2 } });
    const back = await gateway();
    await back.op(10);
    const session = [...rig.gateway.sessions.values()].find(s => s.id === ready.session_id);
    back.send(6, { token: "x", session_id: ready.session_id, seq: session.seq - 1 });
    same(await back.event("RIG_MISSED"), { y: 2 }, "a resumed session gets what it missed");
    await back.event("RESUMED");
    same((await control("/sent?op=6")).json[0].d.token, "(hidden)");
    back.close();
    const stranger = await gateway();
    await stranger.op(10);
    stranger.send(6, { token: "x", session_id: "unknown", seq: 3 });
    same((await stranger.op(9)).d, false, "an unknown session has to log in");
    stranger.close();

    // gone for a moment
    const gone = await gateway();
    await gone.op(10);
    ok((await control("/down", { seconds: 0.5, forget: true })).json.connections > 0, "it has connections to break");
    await gone.ended;
    await assert.rejects(gateway(), "no new connection while it is gone");
    await new Promise(r => setTimeout(r, 600));
    const after = await gateway();
    await after.op(10);
    after.send(6, { token: "x", session_id: ready.session_id, seq: session.seq });
    same((await after.op(9)).d, false, "it forgot the session");
    after.close();
} finally {
    rig.close();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(folder, { recursive: true, force: true });
}

// ---- run.py's half: the client's side has no way out of the machine
const run = path.join(path.dirname(fileURLToPath(import.meta.url)), "live", "run.py");
const inside = `
import importlib.util, os, socket, struct, subprocess, sys
spec = importlib.util.spec_from_file_location("run", sys.argv[1]); run = importlib.util.module_from_spec(spec); spec.loader.exec_module(run)
if sys.argv[2:] == ["inside"]:
    print("cards", [n for _, n in socket.if_nameindex() if n != "lo" and not n.startswith(("tunl", "sit", "gre", "erspan", "ip"))])
    for kind in (socket.SOCK_STREAM, socket.SOCK_DGRAM):
        try:
            socket.socket(socket.AF_INET, kind).connect(("192.0.2.1", 53)); print("a way out")
        except OSError as e: print("unreachable", e.errno == 101)
    print("services", [p for p in run.SERVICES if os.path.isdir(p) and os.listdir(p)])
    u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); u.settimeout(5); u.bind(("127.0.0.1", 0))
    u.sendto(struct.pack(">HHI", 1, 70, 9) + bytes(66), ("127.0.0.1", run.VOICE_PORT)); a = u.recv(100)
    print("voice", a[:8] == struct.pack(">HHI", 2, 70, 9), a[8:17] == b"127.0.0.1", struct.unpack(">H", a[72:])[0] == u.getsockname()[1])
    caps = [l.split()[1] for l in open("/proc/self/status") if l.startswith("CapEff")]
    asked = []; run.urllib.request.build_opener = lambda *a: type("o", (), {"open": lambda s, r, timeout: asked.append(r.selector) or open(os.devnull)})()
    try: run.ask({"control": 1}, "/messages?channel=Pixel Pancake&limit=3")
    except ValueError: pass
    print("asked", asked)
    print("powers", os.getuid() != 0 and int(caps[0], 16) != 0)
else:
    try: words = run.namespace_command()
    except SystemExit as e: print("none here:", e); sys.exit(0)
    sys.exit(subprocess.run([*words, sys.executable, sys.argv[1], "--inside", "", "--", sys.executable, "-c", os.environ["RIG_CODE"], sys.argv[1], "inside"]).returncode)`;
const alone = process.platform === "linux" ? spawnSync("python3", ["-B", "-c", inside, run], { env: { ...process.env, RIG_CODE: inside }, encoding: "utf8" }) : { error: true };
if (alone.error) process.stdout.write("live_rig_test: no python3 on linux here, run.py's half is skipped\n");
else if (alone.stdout.startsWith("none here")) process.stdout.write(`live_rig_test: run.py's half is skipped, ${alone.stdout}`);
else same(alone.stdout.trim().split("\n"), ["cards []", "unreachable True", "unreachable True", "services []", "voice True True True", "asked ['/messages?channel=Pixel%20Pancake&limit=3']", "powers False"], alone.stderr);
process.stdout.write(`live_rig_test: ${checks} checks passed\n`);
