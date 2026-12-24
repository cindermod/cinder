// One run inside the Linux sandbox:  dbus-run-session --config-file=... -- node run.mjs
// What to do is in /out/run.json: { script, hold, plugins, settings, stock, size, env, start }. Before the first
// line that changes anything, the lock (seal.mjs) ends it everywhere but in that sandbox.
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import util from "node:util";
import { pathToFileURL } from "node:url";
import { assertFresh, assertSealed, watchSeal } from "../../seal.mjs";
import { PretendDiscord } from "../../discord.mjs";
import { Checks, cinderLog, wait } from "../../check.mjs";
import { makeWorld } from "../../world.mjs";
import { Desk } from "./desk.mjs";
import { tools } from "./tools.mjs";
import { allowAll } from "../userplugins.mjs";

assertSealed();
assertFresh();

const HERE = import.meta.dirname, OUT = "/out", HOME = process.env.HOME, cinder = path.join(HOME, ".local/share/cinder"), began = Date.now();
const add = (file, text) => fs.appendFileSync(path.join(OUT, file), text + "\n");
const print = text => { console.log(text); add("run.txt", text); };
const seconds = (from = began) => ((Date.now() - from) / 1000).toFixed(1);
// A script that can't be read (a typo, a file it wants to import) ends the run before anything starts.
const script = fs.existsSync(path.join(OUT, "script.mjs")) ? await import(pathToFileURL(path.join(OUT, "script.mjs"))).catch(e => {
    const { stdout, stderr } = spawnSync(process.execPath, ["--check", path.join(OUT, "script.mjs")], { encoding: "utf8" });
    print(`the script can't be loaded:\n${(stdout + stderr).trim() || e.stack}`); add("done.txt", "1"); process.exit(1);
}) : {};
const config = { size: [1400, 900], plugins: [], settings: {}, ...script.config, ...JSON.parse(fs.readFileSync(path.join(OUT, "run.json"), "utf8")) };

let desk, checks, ending = false;
const end = async (code, why) => {
    if (ending) return;
    ending = true;
    if (checks) fs.writeFileSync(path.join(OUT, "result.json"), JSON.stringify({ why, ...checks.summary() }, null, 2));
    await (code === 3 ? desk?.kill() : desk?.stop())?.catch(() => { });   // 3: a network or a login that isn't made up, so at once
    for (const from of [cinderLog(cinder).file, path.join(cinder, "launcher.log"), path.join(cinder, "runtime/vp-symbols.json"), ...glob(path.join(HOME, ".local/state/discord-phoenix/logs")), path.join(cinder, "settings.json")])
        if (fs.existsSync(from) && fs.statSync(from).isFile()) fs.copyFileSync(from, path.join(OUT, path.basename(from)));
    print(why);
    add("done.txt", String(code));
    process.exit(code);
};
const glob = dir => fs.existsSync(dir) ? fs.readdirSync(dir).map(f => path.join(dir, f)) : [];
process.on("uncaughtException", e => end(1, `stopped: ${e.stack}`));
process.on("unhandledRejection", e => end(1, `stopped: ${e?.stack ?? e}`));
for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => end(4, "ended from outside"));

// ---- the pretend Discord, and how the client gets to it

const world = makeWorld(config.world);
await script.world?.(world);
const discord = new PretendDiscord({ world, log: print, onAlarm: why => end(3, `stopped: ${why}`), onRecord: (kind, record) => add(`${kind}.jsonl`, JSON.stringify(record)) });
watchSeal(why => end(3, `stopped: ${why}`));
const port = await discord.listen(), proxy = `http://127.0.0.1:${port}`;
// Discord (rustls with the system's roots, by way of SSL_CERT_FILE), the curl program (CURL_CA_BUNDLE) and libcurl, with which Cinder
// loads pictures in the client (the system's list, in the sandbox a file of the run: enter.sh), trust this CA
// and no other: it was made a moment ago in this process and its key is never written.
const ca = "/run/ca.pem";
fs.writeFileSync(ca, discord.authority.ca);

// ---- the desktop

fs.mkdirSync("/tmp/services");
fs.writeFileSync("/tmp/services/org.a11y.Bus.service", "[D-BUS Service]\nName=org.a11y.Bus\nExec=/usr/libexec/at-spi-bus-launcher\n");
// What a desktop does with links: discord:// goes to the client (its handler is Cinder's launcher), the rest
// to a "browser", which only writes it down.
const PHOENIX = "/opt/phoenix/bin/discord-phoenix", launcher = path.join(HOME, ".local/bin/cinder"), runtime = path.join(cinder, "runtime/libcinder.so");
const command = config.stock ? [PHOENIX] : [launcher];
fs.mkdirSync(path.join(HOME, ".local/bin"), { recursive: true });
for (const name of ["xdg-open", "gio"]) fs.writeFileSync(path.join(HOME, ".local/bin", name), `#!/bin/sh
[ "$1" = open ] && shift
case $1 in discord:*) exec ${command[0]} "$1" >> /out/links.txt 2>&1 ;; esac
printf '{"at":%s000,"kind":"open","uri":"%s"}\\n' "$(date +%s)" "$1" >> /out/desktop.jsonl
`, { mode: 0o755 });
fs.mkdirSync("/cache/mesa", { recursive: true });
const env = { ...process.env, DISPLAY: ":7", SSL_CERT_FILE: ca, CURL_CA_BUNDLE: ca, HTTPS_PROXY: proxy, https_proxy: proxy, HTTP_PROXY: proxy, http_proxy: proxy, NO_PROXY: "", MESA_SHADER_CACHE_DIR: "/cache/mesa",
    RUST_BACKTRACE: "1", ...config.env };
// The client keeps its login in the desktop's keyring, so a restart is signed in again.
spawnSync("gnome-keyring-daemon", ["--unlock", "--components=secrets", "--daemonize"], { input: "replay", env, stdio: ["pipe", "ignore", "ignore"] });

// ---- Cinder, installed as a user would from a checkout

fs.mkdirSync(path.join(cinder, "userplugins"), { recursive: true });
fs.chmodSync(cinder, 0o700);
if (config.stock) print("without Cinder");
else {
    fs.writeFileSync(path.join(cinder, "log-ids.txt"), "");   // all ids here are made up: the log may show them
    fs.copyFileSync(path.join(HERE, "../../probe.js"), path.join(cinder, "userplugins/ReplayProbe.js"));
    for (const f of glob(path.join(OUT, "userplugins"))) fs.cpSync(f, path.join(cinder, "userplugins", path.basename(f)), { recursive: true });
    fs.writeFileSync(path.join(cinder, "user-plugins.json"), allowAll(path.join(cinder, "userplugins")));
    // The scan of this Discord by this checkout, from the run before (linux.py looks whether it still fits).
    // Kept per scanner, as two checkouts take turns here.
    const from = Date.now(), scans = `/cache/${crypto.createHash("sha256").update(fs.readFileSync(process.env.CINDER_SCAN)).digest("hex").slice(0, 16)}`, kept = ["symbols-cache.json", "phoenix-hash.json"];
    fs.mkdirSync(scans, { recursive: true });
    for (const f of kept) if (fs.existsSync(`${scans}/${f}`)) fs.copyFileSync(`${scans}/${f}`, path.join(cinder, f));
    const p = spawnSync("python3", ["/opt/cinder/patcher/linux.py", "--install", "--dev", "--phoenix", "/opt/phoenix"], { env, encoding: "utf8" });
    fs.writeFileSync(path.join(OUT, "install.txt"), p.stdout + p.stderr);
    if (p.status !== 0) await end(1, `Cinder didn't install:\n${(p.stdout + p.stderr).trim().split("\n").slice(-8).join("\n")}`);
    for (const f of kept) try { fs.copyFileSync(path.join(cinder, f), `${scans}/${f}.${began}`); fs.renameSync(`${scans}/${f}.${began}`, `${scans}/${f}`); } catch { /* the scan failed: install.txt */ }
    print(`Cinder is installed (${seconds(from)} s)`);
}

const log = cinderLog(cinder);
// In gdb: started as the launcher does it, so that a crash leaves its stack in gdb.txt.
if (config.gdb) command.splice(0, 9, "gdb", "-q", "-batch", ...["set pagination off", "set debuginfod enabled off", "set print thread-events off", "handle SIGPIPE SIGUSR1 SIGUSR2 nostop noprint", "set logging file /out/gdb.txt", "set logging enabled on",
    ...(config.stock ? [] : [`set exec-wrapper env LD_PRELOAD=${runtime} CINDER_TARGET=${PHOENIX} CINDER_DATA_DIR=${cinder} CINDER_LAUNCHER=${launcher}`]), "run", "bt 40", "info registers", "x/12i $pc-20", "thread apply all bt 12", "kill"].flatMap(x => ["-ex", x]), PHOENIX);
desk = new Desk({ env, cinder, out: OUT, discord, log, width: config.size[0], height: config.size[1], command });
await desk.open();
await desk.settings({ Cinder: { welcomeSeen: true }, ReplayProbe: { enabled: true }, ...config.settings });
await desk.settings(Object.fromEntries(config.plugins.map(p => [p, { enabled: true }])));
checks = new Checks({ discord, log, desk, print, more: tools({ discord, world, desk, log, print, env, cinder, stock: config.stock, ask: (...a) => checks.ask(...a) }) });
await script.before?.({ desk, world, discord, log, cinder });

// ---- the client

const tail = file => { try { return fs.readFileSync(file, "utf8").trim().split("\n").slice(-25).map(l => l.slice(0, 400)).join("\n"); } catch { return ""; } };
const logs = () => `--- ${path.basename(log.file)}\n${tail(log.file)}\n--- client.txt\n${tail(path.join(OUT, "client.txt"))}`;
desk.onGone = why => { print(`CRASH: ${why}\n${logs()}`); end(5, `stopped: ${why}`); };
// A crash before the login, at a restart too, is told and kept, but it doesn't cost the run: the client is started once more. Never in gdb.
let crashes = 0;
if (!config.gdb && config.retry !== false) desk.again = why => {
    print(`WARNING: the client crashed at its start and is started once more (${why})`);
    const n = crashes++ ? `-${crashes}` : "";
    for (const [from, to] of [[path.join(OUT, "client.txt"), `crash${n}-client.txt`], [log.file, `crash${n}-${path.basename(log.file)}`]]) try { fs.copyFileSync(from, path.join(OUT, to)); } catch { /* it wrote none */ }
};
if (config.start === false) print("the client isn't started: desk.start() does it");
else {
    const from = Date.now();
    try { await desk.start(); } catch (e) { if (!desk.gone && !ending) print(`the client is there, but it didn't get to its login:\n${logs()}`); throw e; }
    print(`signed in ${seconds(from)} s after the start`);
    if (!config.stock) {
        if (!await log.waitLine(/js: plugins started/, { ms: 60000 })) print("WARNING: Cinder's plugins didn't start (Cinder's log)");
        if (config.probe !== false) { await checks.ask("channel", {}, 60000); }
    }
    await desk.settled({ ms: 30000 });
    // Newer builds let only accounts in that Discord has chosen, by an experiment whose shape this server doesn't know.
    const gate = /access gate shown blocked reason=(\w+)/.exec(fs.readFileSync(path.join(OUT, "client.txt"), "utf8"));
    if (gate) print(`WARNING: this Phoenix build shows "No Access" (${gate[1]}): only the start, the scan and Cinder's log can be checked with it, no page`);
    print(`ready ${seconds(from)} s after the start of the client, ${seconds()} s after the start of the run`);
    await desk.shot("ready");
}

// ---- orders from outside: JavaScript with everything of `t` in reach, over a socket in /out (talk.mjs)

// Cinder's log as it is now, for who looks while the run is held
const save = () => { if (fs.existsSync(log.file)) fs.copyFileSync(log.file, path.join(OUT, path.basename(log.file))); };
const ctl = path.join(OUT, "ctl.sock"), kit = checks.kit("live");
let last = Date.now(), order = 0;   // order: when the one that runs now came
net.createServer({ allowHalfOpen: true }, socket => {
    let text = "";
    socket.on("data", d => { text += d; });
    socket.on("error", () => { });
    socket.on("end", async () => {
        last = Infinity; order = Date.now();
        const { code, stop } = JSON.parse(text);
        // What t.ok and t.step decided in this order is told with its answer
        const said = [], notes = kit.notes.length, steps = checks.results.length;
        const reply = o => {
            const verdicts = [...kit.notes.slice(notes), ...checks.results.slice(steps).flatMap(s => [`${s.verdict} ${s.title}`, ...s.notes.map(n => `  ${n}`)])];
            socket.end(JSON.stringify({ said: [...said, ...verdicts], failed: verdicts.some(v => /^\s*FAIL /.test(v)), ...o }));
        };
        if (stop) { reply({ value: "ends" }); return end(0, "ended by an order"); }
        try {
            const names = [...Object.keys(kit), "fs"], show = (...a) => { said.push(util.format(...a)); };
            const values = [...Object.entries(kit).map(([k, v]) => k === "print" ? show : k === "say" ? (...a) => a.length > 1 ? v(...a) : show(...a) : v), fs];
            const run = body => new (Object.getPrototypeOf(async () => { }).constructor)("t", ...names, body)(kit, ...values);
            let value;
            try { new (Object.getPrototypeOf(async () => { }).constructor)(`return (${code}\n)`); value = await run(`return (${code}\n)`); } catch (e) { if (!(e instanceof SyntaxError)) throw e; value = await run(code); }
            save(); reply({ value: typeof value === "string" ? value : util.inspect(value, { depth: 6, maxArrayLength: 400, maxStringLength: 20000, breakLength: 160 }) });
        } catch (e) { save(); reply({ error: e.stack }); }
        last = Date.now(); order = 0;
    });
}).listen(ctl);
save();
add("state.txt", "ready");

if (script.default) {
    const limit = config.limit ?? 30;
    setTimeout(() => end(1, `stopped: the script took longer than ${limit} minutes`), limit * 60e3).unref();
    await checks.step("script", config.script ?? "script", async t => { await script.default(t); if (!t.notes.length) t.ok("ran to its end", true); });
    if (!config.hold) { fs.rmSync(ctl, { force: true }); await end(checks.results.some(r => r.verdict === "FAIL") ? 1 : 0, checks.results.some(r => r.verdict === "FAIL") ? "FAILED" : "done"); }
}
// Held for orders, but not for ever: others wait for the place.
const idle = (config.hold || 10) * 60e3;
while (Date.now() - last < idle || last === Infinity) {
    if (order && Date.now() - order > (config.limit ?? 30) * 60e3) await end(1, `stopped: an order took longer than ${config.limit ?? 30} minutes`);
    await wait(1000);
}
await end(0, `ended: no order for ${config.hold || 10} minutes`);
