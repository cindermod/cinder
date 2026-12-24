// The client, the keyboard, the mouse and the screen of the Linux sandbox. The client's window fills the
// screen, so a place in a picture is a place to click.
import { execFile, execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { promisify } from "node:util";
import { assertSealed } from "../../seal.mjs";
import { wait } from "../../check.mjs";

const exec = promisify(execFile), sh = (command, args, options) => exec(command, args, { timeout: 30000, ...options });
const HERE = import.meta.dirname, PHOENIX = "/opt/phoenix/bin/discord-phoenix";
const KEYS = { enter: "Return", escape: "Escape", esc: "Escape", up: "Up", down: "Down", left: "Left", right: "Right", backspace: "BackSpace", delete: "Delete", tab: "Tab", space: "space", home: "Home", end: "End",
    pageup: "Prior", pagedown: "Next", all: "ctrl+a", paste: "ctrl+v", copy: "ctrl+c" };
const MARKS = /[\u{E0100}-\u{E01EF}]/u, ALL_MARKS = /[\u{E0100}-\u{E01EF}\u200B-\u200D\u2060\uFEFF]/gu;
const fits = (want, have) => want instanceof RegExp ? want.test(have) : have === want;

export class Desk {
    // env: of the client; out: where pictures go; start: the command that starts the client
    constructor({ env, cinder, out, discord, log, width, height, command }) {
        assertSealed();
        Object.assign(this, { env, cinder, out, discord, log, width, height, command });
        this.running = null;     // the client's process, or Cinder's launcher as its parent; .leaves: it may end now
        this.pictures = [];
        this.gone = null;        // why the client isn't there any more
        this.onGone = () => { };
        this.again = null;       // a crash before the login: told to this function, and the client is started once more
        this.starts = false;
    }

    // ---- the desktop

    async open() {
        this.x = spawn("Xvfb", [this.env.DISPLAY, "-screen", "0", `${this.width}x${this.height}x24`, "-nolisten", "tcp", "-noreset", "-dpi", "96"], { stdio: ["ignore", "ignore", "ignore"] });
        if (!await this.until(async () => this.xdo("getmouselocation").then(() => true, () => false), 30000)) throw new Error("Xvfb didn't start");
        const errors = fs.openSync(path.join(this.out, "helper.txt"), "a");
        this.helper = spawn("python3", ["-I", path.join(HERE, "helper.py")], { env: this.env, stdio: ["pipe", "pipe", errors] });
        this.answers = readline.createInterface({ input: this.helper.stdout })[Symbol.asyncIterator]();
        await this.answer();
    }
    async answer() {
        const { value } = await this.answers.next();
        if (!value?.startsWith("ok ")) throw new Error(`the desktop helper: ${value ?? "it has ended (helper.txt)"}`);
        return JSON.parse(value.slice(3));
    }
    order(what, more = {}) {
        return this.turn = (this.turn ?? Promise.resolve()).catch(() => { }).then(() => { this.helper.stdin.write(JSON.stringify({ ...more, do: what }) + "\n"); return this.answer(); });
    }
    async xdo(...args) { return (await sh("xdotool", args.map(String), { env: this.env })).stdout.trim(); }
    async until(look, ms, every = 100) {
        for (const end = Date.now() + ms; ; await wait(every)) {
            const v = await look();
            if (v || Date.now() > end) return v;
        }
    }

    // ---- mouse and keyboard

    alive() { if (this.gone) throw new Error(this.gone); }
    async move(x, y) {   // in two steps, so the client sees it come
        this.alive();
        await this.xdo("mousemove", Math.max(0, Math.round(x) - 3), Math.round(y), "mousemove", Math.round(x), Math.round(y));
        await wait(60);
    }
    async click(x, y, { button = 1, count = 1, keys = [] } = {}) {
        await this.move(x, y);
        for (const k of keys) await this.xdo("keydown", k);
        await this.xdo("click", "--repeat", count, "--delay", 60, button);
        for (const k of keys) await this.xdo("keyup", k);
        await wait(60);
    }
    rightClick(x, y) { return this.click(x, y, { button: 3 }); }
    doubleClick(x, y) { return this.click(x, y, { count: 2 }); }
    async drag(from, to) {
        await this.move(...from);
        await this.xdo("mousedown", 1);
        for (let i = 1; i <= 8; i++) { await this.xdo("mousemove", ...from.map((v, k) => Math.round(v + (to[k] - v) * i / 8))); await wait(30); }
        await this.xdo("mouseup", 1);
    }
    // steps: notches of the wheel, down when positive
    async scroll(x, y, steps) { await this.move(x, y); await this.xdo("click", "--repeat", Math.abs(steps), "--delay", 30, steps > 0 ? 5 : 4); await wait(150); }
    // One of KEYS or what xdotool knows: "ctrl+shift+m", "F1"
    async key(name) { this.alive(); await this.xdo("key", "--clearmodifiers", KEYS[name] ?? name); await wait(60); }
    async keyDown(name) { this.alive(); await this.xdo("keydown", KEYS[name] ?? name); }
    async keyUp(name) { await this.xdo("keyup", KEYS[name] ?? name); }
    async type(text) {
        this.alive();
        for (const [i, line] of text.split("\n").entries()) { if (i) await this.key("shift+Return"); if (line) await this.xdo("type", "--delay", "15", "--", line); }
        await wait(100);
    }
    async clear() { await this.key("all"); await this.key("backspace"); }
    // The clipboard: a text, or the bytes of another kind ("image/png", "text/uri-list")
    async copy(data, type = "UTF8_STRING") {
        const x = spawn("xclip", ["-selection", "clipboard", "-t", type, "-i"], { env: this.env, stdio: ["pipe", "ignore", "ignore"] });
        x.stdin.end(data);
        await new Promise(done => x.on("exit", done));
    }
    async clipboard() { try { return (await sh("xclip", ["-selection", "clipboard", "-o"], { env: this.env })).stdout; } catch { return ""; } }
    file(name, data) {
        const file = path.join(this.out, "files", name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, data);
        return file;
    }
    // Puts a file on the clipboard, as a file manager's Copy does, and pastes it into the client.
    async paste(name, data) { await this.copy(`file://${this.file(name, data)}\r\n`, "text/uri-list"); await this.key("paste"); }
    // The files the next file dialog gives back. Without this it is closed at once.
    pick(...files) { return this.order("files", { files }); }
    notificationAction(id, action) { return this.order("notification-action", { id, action }); }
    dark(on) { return this.order("dark", { on }); }
    // What the client did on the desktop: notifications, links it opened, dialogs
    desktop(kind) {
        let text = "";
        try { text = fs.readFileSync(path.join(this.out, "desktop.jsonl"), "utf8"); } catch { /* nothing yet */ }
        return text.split("\n").filter(Boolean).map(l => JSON.parse(l)).filter(x => !kind || x.kind === kind);
    }

    // ---- looking

    grab() { return execFileSync("import", ["-silent", "-window", "root", "-depth", "8", "rgb:-"], { env: this.env, maxBuffer: 1 << 28 }); }
    // A picture of the screen or of a part of it ({ x, y, w, h }), enlarged `scale` times. Returns its hash.
    async shot(name, { part, x, y, w, h, scale = 1 } = {}) {
        if (part === "channels") [x, y, w, h] = [72, 0, 240, this.height];
        const file = path.join(this.out, `${name}.png`), crop = w && h ? ["-crop", `${Math.round(w)}x${Math.round(h)}+${Math.max(0, Math.round(x))}+${Math.max(0, Math.round(y))}`, "+repage"] : [];
        await sh("import", ["-silent", "-window", "root", ...crop, ...(scale === 1 ? [] : ["-filter", "point", "-resize", `${scale * 100}%`]), file], { env: this.env });
        if (!this.pictures.includes(name)) this.pictures.push(name);
        const { stdout } = await sh("identify", ["-format", "%#", file]);
        return crypto.createHash("sha256").update(stdout).digest("hex");
    }
    screen(name) { return this.shot(name); }
    // Waits until the screen stands still: `still` ms without a change in more than `few` pixels (a caret, typing dots).
    async settled({ ms = 15000, still = 500, few = 400 } = {}) {
        let last = this.grab(), since = Date.now();
        for (const end = Date.now() + ms; Date.now() < end;) {
            await wait(150);
            this.alive();
            const now = this.grab();
            let changed = 0;
            if (!now.equals(last)) for (let i = 0; i < now.length; i += 3) if (now[i] !== last[i] || now[i + 1] !== last[i + 1] || now[i + 2] !== last[i + 2]) changed++;
            if (changed > few) since = Date.now();
            last = now;
            if (Date.now() - since >= still) return true;
        }
        return false;
    }
    // The screen as it is now, taken once, for many points: pixel(x, y) = "#rrggbb", and where(part, test) = the first point
    // of a part, row by row, whose ([r, g, b]) passes
    still() {
        const data = this.grab(), at = (x, y) => (Math.round(y) * this.width + Math.round(x)) * 3;
        return {
            pixel: (x, y) => `#${data.subarray(at(x, y), at(x, y) + 3).toString("hex")}`,
            where: ({ x = 0, y = 0, w = this.width, h = this.height }, test) => {
                const [x0, y0, x1, y1] = [Math.max(0, x), Math.max(0, y), Math.min(this.width, x + w), Math.min(this.height, y + h)].map(Math.round);
                for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) if (test([...data.subarray(at(u, v), at(u, v) + 3)])) return { x: u, y: v };
            },
        };
    }
    // The colour of one point, "#rrggbb". Each call takes a picture: many points go with still()
    pixel(x, y) { return this.still().pixel(x, y); }
    // The colours of a part of the screen: how much of it is grey (no colour at all) and how much is red (0 to 1), its mean
    // colour, and a hash to compare it with itself later.
    colours({ x, y, w, h }) {
        const data = this.grab(), part = [], sum = [0, 0, 0];
        let grey = 0, red = 0;
        const [x0, y0, x1, y1] = [Math.max(0, x), Math.max(0, y), Math.min(this.width, x + w), Math.min(this.height, y + h)].map(Math.round);
        for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) {
            const at = (v * this.width + u) * 3, c = data.subarray(at, at + 3), [r, g, b] = c;
            part.push(c); sum[0] += r; sum[1] += g; sum[2] += b;
            if (Math.max(r, g, b) - Math.min(r, g, b) <= 12) grey++;
            if (r > g + 60 && r > b + 60) red++;
        }
        const n = part.length || 1, share = v => Math.round(v / n * 1000) / 1000;
        return { grey: share(grey), red: share(red), mean: `#${Buffer.from(sum.map(v => Math.round(v / n))).toString("hex")}`, hash: crypto.createHash("sha256").update(Buffer.concat(part)).digest("hex").slice(0, 16) };
    }
    // The words on the screen (or in a part of it), read off the picture: [{ text, x, y, w, h }]. Slow, and worst with pictures in it
    async read({ x = 0, y = 0, w = this.width, h = this.height } = {}) {
        const file = "/tmp/read.png";
        await sh("import", ["-silent", "-window", "root", "-crop", `${Math.round(w)}x${Math.round(h)}+${Math.round(x)}+${Math.round(y)}`, "+repage", "-colorspace", "Gray", "-resize", "200%", "-negate", file], { env: this.env });
        const { stdout } = await sh("tesseract", [file, "-", "--psm", "11", "tsv"], { env: { ...this.env, OMP_THREAD_LIMIT: "1" }, maxBuffer: 1 << 26 });
        return stdout.split("\n").slice(1).map(l => l.split("\t")).filter(c => c[11]?.trim() && Number(c[10]) > 30)
            .map(c => ({ text: c[11], x: x + c[6] / 2, y: y + c[7] / 2, w: c[8] / 2, h: c[9] / 2 }));
    }

    // ---- the client's elements, as a screen reader gets them

    // [{ role, name, x, y, w, h, states, depth, text?, description?, raw? }] in the order of the tree. Cinder marks words with
    // characters nobody sees (deleted messages, its icons): they are taken out of the name, and raw is the name with them.
    async tree() {
        this.alive();
        const list = await this.order("tree");
        for (const e of list) for (const k of ["name", "text"]) if (MARKS.test(e[k] ?? "")) { if (k === "name") e.raw = e.name; e[k] = e[k].replaceAll(ALL_MARKS, "").trim(); }
        return list;
    }
    // Elements by name (a text or a RegExp), role and place. on: only what is on the screen (what only a screen
    // reader gets, a tooltip's text for example, is 1x1 in size).
    async all(name, { role, within, on = true, states = [] } = {}) {
        return (await this.tree()).filter(e => (name === undefined || fits(name, e.name) || e.text !== undefined && fits(name, e.text)) && (!role || fits(role, e.role)) && states.every(s => e.states.includes(s))
            && (!on || e.w > 1 && e.h > 1 && e.x < this.width && e.y < this.height && e.x + e.w > 0 && e.y + e.h > 0)
            && (!within || e.x >= within.x && e.y >= within.y && e.x + e.w <= within.x + within.w && e.y + e.h <= within.y + within.h));
    }
    // The nth of them; waits up to `ms` for it. Throws when there is none.
    async find(name, { nth = 0, ms = 8000, ...more } = {}) {
        const hit = await this.until(async () => (await this.all(name, more)).at(nth), ms, 250);
        if (!hit) throw new Error(`no element ${name}${more.role ? ` (${more.role})` : ""} on the screen`);
        return { ...hit, cx: hit.x + hit.w / 2, cy: hit.y + hit.h / 2 };
    }
    async press(name, { button, count, keys, ...more } = {}) { const e = await this.find(name, more); await this.click(e.cx, e.cy, { button, count, keys }); return e; }

    // ---- the client

    // The running clients: [{ pid, cinder }]. Helper processes are not counted.
    async discords() {
        const out = [];
        for (const pid of fs.readdirSync("/proc").filter(d => /^\d+$/.test(d))) {
            try {
                if (fs.readlinkSync(`/proc/${pid}/exe`) !== PHOENIX) continue;
                if (fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").some(a => /crash-handler|--type=/.test(a))) continue;
                out.push({ pid: Number(pid), cinder: /libcinder\.so/.test(fs.readFileSync(`/proc/${pid}/maps`, "utf8")) });
            } catch { /* it ended meanwhile */ }
        }
        return out;
    }
    launch(args = []) {
        assertSealed();
        const file = fs.openSync(path.join(this.out, "client.txt"), "a");
        const p = spawn(this.command[0], [...this.command.slice(1), ...args], { env: this.env, stdio: ["ignore", file, file] });
        p.on("exit", (code, signal) => this.ended(p, code, signal));
        this.running = p;
        return p;
    }
    ended(p, code, signal) {
        if (this.running === p) this.running = null;
        if (p.leaves) return;
        this.gone = `the client ended by itself: ${signal ?? (code > 128 ? `signal ${code - 128}` : `exit code ${code}`)} (client.txt, ${path.basename(this.log.file)})`;
        if (!this.starts) this.onGone(this.gone);
    }
    signedIn(before = 0, ms = 180000) { return this.discord.waitUntil(() => this.gone || this.discord.sessions.size > 0 && this.discord.sent.slice(before).some(s => s.op === 2), ms); }
    // Starts the client and waits until it is signed in. Returns where the log stood before.
    async start(options) {
        this.starts = !!this.again;
        try { return await this.startOnce(options); }
        catch (e) {
            if (!this.starts || !this.gone) throw e;
            this.again(this.gone);
            await this.kill();
            await wait(1000);
            this.starts = false;
            return await this.startOnce(options);
        } finally { this.starts = false; }
    }
    async startOnce({ ms = 180000, args = [] } = {}) {
        const from = this.log.size, before = this.discord.sent.length;
        this.gone = null;
        this.launch(args);
        const window = await this.until(async () => this.gone || (await this.xdo("search", "--onlyvisible", "--class", "discord").catch(() => "")).split("\n").filter(Boolean)[0], ms);
        this.alive();
        if (!window) throw new Error("the client showed no window");
        this.window = window;
        await this.xdo("windowmove", window, 0, 0, "windowsize", window, this.width, this.height, "windowfocus", window);
        if (!await this.signedIn(before, ms)) throw new Error("the client didn't sign in to the pretend Discord");
        this.alive();
        return from;
    }
    // Ends the client as a logout of the desktop does. True when it ended by itself.
    async stop() {
        await this.signal("SIGTERM");
        const ended = await this.until(async () => !this.running && !(await this.discords()).length, 10000);
        if (!ended) { await this.kill(); await wait(500); }
        await this.discord.waitUntil(() => this.discord.sessions.size === 0, 5000);
        return !!ended;
    }
    kill() { return this.signal("SIGKILL"); }
    // Cinder's launcher first: while it still scans it would start the client after everything else has ended. (It becomes the client, so it
    // may be in the list too.)
    async signal(name) {
        const first = this.running?.pid;
        if (this.running) this.running.leaves = true;
        const send = pid => { try { process.kill(pid, name); } catch { /* gone */ } };
        if (first) send(first);
        for (const { pid } of await this.discords()) if (pid !== first) send(pid);
    }
    // Makes the client crash, to see that a run tells. Discord's own handler takes the first signal and waits for the fault to come again.
    async crash(signal = "SIGSEGV") { const [{ pid }] = await this.discords(); for (let i = 0; i < 5 && !this.gone; i++) { try { process.kill(pid, signal); } catch { /* gone */ } await wait(1000); } }
    async restart(options) { await this.stop(); return this.start(options); }

    // { Plugin: { key: value } } on top of Cinder's settings file, which Cinder reads again by itself.
    async settings(change) {
        const file = path.join(this.cinder, "settings.json");
        const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
        all.plugins ??= {};
        for (const [plugin, keys] of Object.entries(change)) all.plugins[plugin] = { ...all.plugins[plugin], ...keys };
        fs.writeFileSync(`${file}.replay`, JSON.stringify(all, null, 2) + "\n");
        fs.renameSync(`${file}.replay`, file);
    }
    readSettings() { try { return JSON.parse(fs.readFileSync(path.join(this.cinder, "settings.json"), "utf8")); } catch { return {}; } }
}
