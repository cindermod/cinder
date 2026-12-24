#!/usr/bin/env node
// Runs on Linux: the real Phoenix with this checkout's Cinder in a sandbox without a network, against the
// pretend Discord. This file starts, follows and ends runs; guest/linux/ is what happens inside.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const HELP = `usage: node sandbox/replay/linux.mjs COMMAND
  run [SCRIPT.mjs] [options] starts the client, runs the script in the sandbox (default: linux_tour.mjs), ends the client.
                             Exit code 0: nothing failed, 1: a check failed, 5: the client crashed
  start [options]            starts the client and holds it for orders; prints the run's name
  do NAME [CODE]             runs JavaScript in a held run (without CODE: from standard input), prints its value
  stop NAME                  ends a held run
  follow NAME                shows a run's messages until it is ready or done
  list                       the runs, newest last
options:
  --phoenix DIR     the folder with bin/discord-phoenix (default: $CINDER_PHOENIX)
  --tree DIR        a checkout with runtime/out/libcinder.so and a cinder-scan (default: this one)
  --scan FILE       the cinder-scan to use (default: TREE/cinder-scan, or where cargo puts it)
  --name NAME       (default: a number)
  --plugins A,B     plugins to turn on; "all" for every one
  --settings JSON   or a file with it: { "Plugin": { "key": value } }
  --userplugin FILE a plugin of your own, a file or a folder (may be repeated)
  --size 1400x900   of the window
  --stock           without Cinder
  --no-start        everything but the client: the script or an order starts it (desk.start())
  --no-retry        a crash before the login ends the run (else the client is started once more, with a WARNING)
  --gdb             the client runs in gdb; a crash leaves its stack in gdb.txt
  --env NAME=VALUE  for the client (may be repeated), e.g. CINDER_DIAG=1
  --hold MINUTES    how long a held run waits for an order before it ends itself (10)
  --limit MINUTES   how long a script may take (30)
  --keep            also keep the client's home folder
The results are in ROOT/runs/NAME/out; ROOT is $CINDER_REPLAY_DIR or ~/.cache/cinder-replay. Two runs at a time, the others wait.`;

const ROOT = process.env.CINDER_REPLAY_DIR || path.join(os.homedir(), ".cache/cinder-replay"), HERE = import.meta.dirname, PLACES = 2, KEPT = 30;
const runDir = name => { if (!/^\w[\w.-]{0,39}$/.test(name ?? "")) stop(`not a run's name: ${name}`); return path.join(ROOT, "runs", name); };
const read = (file, or = "") => { try { return fs.readFileSync(file, "utf8"); } catch { return or; } };
// Only a folder that this file made itself is ever emptied or cleared away: a real folder, no link, with this file in it.
const MARK = "made-by-cinder-replay", isMine = dir => { try { return fs.lstatSync(dir).isDirectory() && fs.lstatSync(path.join(dir, MARK)).isFile(); } catch { return false; } };
const there = dir => !!fs.lstatSync(dir, { throwIfNoEntry: false });
const mine = dir => isMine(dir) ? dir : stop(`${dir} was not made by a replay run (there is no ${MARK} in it, or it is a link): it is left alone. Take another name, or another CINDER_REPLAY_DIR.`);
const wait = ms => new Promise(done => setTimeout(done, ms));
function stop(why) { console.error(why); process.exit(2); }

const { values: o, positionals: [command, ...rest] } = (() => {
    try {
        return parseArgs({ allowPositionals: true, options: { phoenix: { type: "string" }, tree: { type: "string" }, scan: { type: "string" }, name: { type: "string" }, plugins: { type: "string" }, settings: { type: "string" }, userplugin: { type: "string", multiple: true },
            size: { type: "string" }, stock: { type: "boolean" }, "no-start": { type: "boolean" }, "no-retry": { type: "boolean" }, gdb: { type: "boolean" }, env: { type: "string", multiple: true }, hold: { type: "string" }, limit: { type: "string" }, keep: { type: "boolean" }, help: { type: "boolean" } } });
    } catch (e) { stop(`${e.message}\n\n${HELP}`); }
})();

function prepare(script) {
    const phoenix = o.phoenix ?? process.env.CINDER_PHOENIX, tree = path.resolve(o.tree ?? path.join(HERE, "../.."));
    if (!phoenix || !fs.existsSync(path.join(phoenix, "bin/discord-phoenix"))) stop("no bin/discord-phoenix there: give its folder with --phoenix");
    const built = { runtime: path.join(tree, "runtime/out/libcinder.so"), scan: o.scan ? path.resolve(o.scan) : [path.join(tree, "cinder-scan"), path.join(tree, "scanner/target/release/cinder-scan")].find(f => fs.existsSync(f)) };
    if (!o.stock) for (const [f, how] of [[built.runtime, "runtime/build.sh"], [built.scan, "in scanner/: cargo build --release"]]) if (!f || !fs.existsSync(f)) stop(`no ${f ? path.basename(f) : "cinder-scan"} in ${tree}: build it first (${how})`);
    if (script && !fs.existsSync(script)) stop(`no script ${script}`);
    if (o.size && !/^\d+x\d+$/.test(o.size)) stop("--size 1400x900");
    const name = o.name ?? String((fs.existsSync(path.join(ROOT, "runs")) ? fs.readdirSync(path.join(ROOT, "runs")) : []).reduce((n, d) => Math.max(n, Number(d) || 0), 0) + 1);
    const dir = runDir(name), out = path.join(dir, "out");
    if (there(dir)) {
        mine(dir);
        if (alive(name)) stop(`run ${name} is still there (linux.mjs stop ${name})`);
        fs.rmSync(dir, { recursive: true, force: true });
    }
    fs.mkdirSync(path.join(out, "userplugins"), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, MARK), "This folder is a run of sandbox/replay/linux.mjs, which deletes it when it is an old one.\n");
    const settings = o.settings && JSON.parse(o.settings.trim().startsWith("{") ? o.settings : fs.readFileSync(o.settings, "utf8"));
    const plugins = o.plugins === "all" ? fs.readdirSync(path.join(tree, "runtime/plugins")).map(d => ["index.tsx", "index.ts", "index.jsx", "index.js"].map(f => read(path.join(tree, "runtime/plugins", d, f))).find(Boolean)).map(s => /^\s*name:\s*"([^"]+)"/m.exec(s ?? "")?.[1]).filter(Boolean) : o.plugins?.split(",");
    fs.writeFileSync(path.join(out, "run.json"), JSON.stringify({ ...(plugins && { plugins }), ...(settings && { settings }), ...(o.size && { size: o.size.split("x").map(Number) }), ...(o.stock && { stock: true }), ...(o["no-start"] && { start: false }), ...(o["no-retry"] && { retry: false }), ...(o.gdb && { gdb: true }),
        ...(o.env && { env: Object.fromEntries(o.env.map(e => [e.split("=")[0], e.slice(e.indexOf("=") + 1)])) }), ...(o.limit && { limit: Number(o.limit) }), hold: script ? 0 : Number(o.hold ?? 10), ...(script && { script: path.basename(script) }) }));
    if (script) fs.copyFileSync(script, path.join(out, "script.mjs"));
    for (const f of o.userplugin ?? []) fs.cpSync(f, path.join(out, "userplugins", path.basename(f)), { recursive: true });
    // A copy of the rig, so that a change to it doesn't reach a run that goes on
    fs.cpSync(HERE, path.join(dir, "rig"), { recursive: true });
    // Links to what was built, so that a build during the run doesn't reach it either
    if (!o.stock) { fs.mkdirSync(path.join(dir, "built")); for (const f of Object.values(built)) try { fs.linkSync(f, path.join(dir, "built", path.basename(f))); } catch { fs.copyFileSync(f, path.join(dir, "built", path.basename(f))); } }
    fs.writeFileSync(path.join(dir, "host.json"), JSON.stringify({ phoenix: path.resolve(phoenix), tree, keep: !!o.keep }));
    return name;
}

// The process that holds one of the places and waits for the sandbox to end. It outlives this command.
function launch(name) {
    fs.writeFileSync(path.join(runDir(name), "state"), "waits for a place");
    const text = fs.openSync(path.join(runDir(name), "host.txt"), "a");
    const places = Array.from({ length: PLACES }, (_, i) => i + 1).join(" ");
    const p = spawn("bash", ["-c", `while :; do for i in ${places}; do exec 9>"$0/place.$i"; flock -n 9 && exec "$@"; done; sleep 2; done`, ROOT, process.execPath, process.argv[1], "hold-place", name],
        { detached: true, stdio: ["ignore", text, text], env: { ...process.env, CINDER_REPLAY_DIR: ROOT } });
    fs.writeFileSync(path.join(runDir(name), "pid"), String(p.pid));   // node takes the shell's place, so this stays right
    p.unref();
}
const say = (out, text) => fs.appendFileSync(path.join(out, "run.txt"), `${text}\n`);
async function holdPlace(name) {
    const dir = mine(runDir(name)), { phoenix, tree, keep } = JSON.parse(fs.readFileSync(path.join(dir, "host.json"), "utf8")), out = path.join(dir, "out");
    fs.writeFileSync(path.join(dir, "state"), "runs");
    const args = ["--phoenix", phoenix, "--tree", tree, "--run", dir, "--cache", path.join(ROOT, "cache"), "--", "dbus-run-session", "--config-file=/opt/replay/guest/linux/bus.conf", "--", "node", "/opt/replay/guest/linux/run.mjs"];
    const box = spawn(path.join(dir, "rig/guest/linux/enter.sh"), args, { stdio: "inherit" });
    // The sandbox dies with bwrap, and bwrap with this process. A stop ends the sandbox and tidies up below.
    const over = setTimeout(() => box.kill("SIGKILL"), 3 * 3600e3);
    for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => { say(out, "ended from outside"); box.kill("SIGKILL"); });
    await new Promise(done => box.on("exit", done));
    clearTimeout(over);
    fs.rmSync(path.join(dir, "built"), { recursive: true, force: true });
    if (!keep) fs.rmSync(path.join(dir, "home"), { recursive: true, force: true });
    if (!fs.existsSync(path.join(out, "done.txt"))) { say(out, `the sandbox ended without a verdict:\n${read(path.join(dir, "host.txt")).trim().split("\n").slice(-15).join("\n")}`); fs.writeFileSync(path.join(out, "done.txt"), "6\n"); }
    fs.writeFileSync(path.join(dir, "state"), "done");
    const old = fs.readdirSync(path.join(ROOT, "runs")).filter(d => isMine(path.join(ROOT, "runs", d))).map(d => [d, fs.statSync(path.join(ROOT, "runs", d)).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(KEPT);
    for (const [d] of old) if (!alive(d)) fs.rmSync(path.join(ROOT, "runs", d), { recursive: true, force: true });
}
const pidOf = name => Number(read(path.join(runDir(name), "pid"))) || 0;
function alive(name) {
    // While the holder writes its state or becomes node, one of the two is empty for a moment
    for (let i = 0; i < 20; i++) {
        const state = read(path.join(runDir(name), "state")), pid = pidOf(name), line = read(`/proc/${pid}/cmdline`), args = line.split("\0");
        if (state === "done" || !pid || !fs.existsSync(`/proc/${pid}`)) return false;
        if (state && line) return args.includes("hold-place") && args.includes(name);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    return false;
}
function what(name) {   // one word or two for the list
    const out = path.join(runDir(name), "out");
    if (!alive(name)) return `done ${read(path.join(out, "done.txt"), "? (it was cut off)").trim()}`;
    if (!read(path.join(out, "state.txt")).includes("ready")) return read(path.join(runDir(name), "state")).startsWith("waits") ? "waits for a place" : "starts";
    return JSON.parse(read(path.join(out, "run.json"), "{}")).script ? "runs its script" : "held, ready";
}

// Prints what the run says until it is ready for orders or done; the exit code of the run, or null when it is held.
async function follow(name, { from = 0 } = {}) {
    const dir = runDir(name), out = path.join(dir, "out");
    if (!fs.existsSync(dir)) stop(`no run ${name}`);
    let shown = from, said = false;
    for (;;) {
        const over = fs.existsSync(path.join(out, "done.txt")), ready = read(path.join(out, "state.txt")).includes("ready") && !JSON.parse(read(path.join(out, "run.json"))).script;
        const text = read(path.join(out, "run.txt"));
        if (text.length > shown) { process.stdout.write(text.slice(shown)); shown = text.length; }
        if (over) return Number(read(path.join(out, "done.txt")));
        if (ready) return null;
        if (!alive(name) && !fs.existsSync(path.join(out, "done.txt"))) { console.error(`the run is gone:\n${read(path.join(dir, "host.txt")).split("\n").slice(-20).join("\n")}`); return 6; }
        if (!said && read(path.join(dir, "state")).startsWith("waits")) { await wait(3000); if (read(path.join(dir, "state")).startsWith("waits")) console.log("waits: other runs have the places"); said = true; }
        await wait(300);
    }
}
const talk = (name, more, input, timeout) => spawnSync(process.execPath, [path.join(HERE, "guest/linux/talk.mjs"), "ctl.sock", ...more], { cwd: path.join(runDir(name), "out"), input, timeout, stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"] }).status ?? 1;

switch (o.help ? undefined : command) {
    case "run": case "start": {
        const name = prepare(command === "run" ? rest[0] ?? path.join(HERE, "linux_tour.mjs") : undefined);
        launch(name);
        console.log(`run ${name}: ${path.join(runDir(name), "out")}`);
        process.exitCode = await follow(name) ?? 0;
        break;
    }
    case "do":
        if (!fs.existsSync(path.join(runDir(rest[0]), "out/ctl.sock")) || !alive(rest[0])) { console.error(fs.existsSync(runDir(rest[0])) ? `run ${rest[0]} takes no orders: ${what(rest[0])}` : `no run ${rest[0]}`); process.exitCode = 6; break; }
        process.exitCode = talk(rest[0], [], rest.length > 1 ? rest.slice(1).join(" ") : undefined); break;
    case "stop":
        if (!there(runDir(rest[0]))) stop(`no run ${rest[0]}`);
        mine(runDir(rest[0]));
        if (!alive(rest[0])) { console.log(`run ${rest[0]} has ended already: ${what(rest[0])}`); break; }
        if (!fs.existsSync(path.join(runDir(rest[0]), "out/ctl.sock")) || talk(rest[0], ["--stop"], "", 20000)) try { process.kill(pidOf(rest[0]), "SIGTERM"); } catch { /* it ended */ }
        for (const end = Date.now() + 30000; alive(rest[0]);) {
            if (Date.now() > end) try { process.kill(pidOf(rest[0]), "SIGKILL"); } catch { /* it ended */ }
            await wait(200);
        }
        // It may have waited for a place, or was cut off: nobody else says that it is over
        if (!fs.existsSync(path.join(runDir(rest[0]), "out/done.txt"))) { say(path.join(runDir(rest[0]), "out"), "stopped before it ran"); fs.writeFileSync(path.join(runDir(rest[0]), "out/done.txt"), "6\n"); }
        fs.writeFileSync(path.join(runDir(rest[0]), "state"), "done");
        for (const d of ["built", "home"]) if (d !== "home" || !JSON.parse(read(path.join(runDir(rest[0]), "host.json"), "{}")).keep) fs.rmSync(path.join(runDir(rest[0]), d), { recursive: true, force: true });
        break;
    case "follow": process.exitCode = await follow(rest[0]) ?? 0; break;
    case "list": {
        const dir = path.join(ROOT, "runs");
        for (const d of (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter(d => isMine(path.join(dir, d))).sort((a, b) => fs.statSync(path.join(dir, a)).ctimeMs - fs.statSync(path.join(dir, b)).ctimeMs))
            console.log(`${d}\t${what(d)}\t${path.basename(JSON.parse(read(path.join(dir, d, "host.json"), "{}")).tree ?? "")}\t${JSON.parse(read(path.join(dir, d, "out/run.json"), "{}")).script ?? ""}`);
        break;
    }
    case "hold-place": await holdPlace(rest[0]); break;
    default: stop(HELP);
}
