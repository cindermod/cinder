// The client, the keyboard and the screen of the test machine.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { assertSealed } from "../seal.mjs";
import { wait } from "../check.mjs";

const VK = { enter: [13], escape: [27], up: [38], backspace: [8], all: [17, 65], paste: [17, 86] };

export class Desk {
    // exe: the patched Discord.exe of the kit; launcher: the installed Cinder.exe (then the client is started with it)
    constructor({ exe, launcher, cinder, out, discord, log }) {
        assertSealed();
        Object.assign(this, { exe, launcher, cinder, out, discord, log });
        const ps = this.ps = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(path.dirname(fileURLToPath(import.meta.url)), "desk.ps1")], { stdio: ["pipe", "pipe", "inherit"] });
        this.answers = readline.createInterface({ input: ps.stdout })[Symbol.asyncIterator]();
    }
    async order(what, more = {}) {
        this.ps.stdin.write(JSON.stringify({ ...more, do: what }) + "\n");
        const { value } = await this.answers.next();
        if (!value?.startsWith("ok ")) throw new Error(value ?? "the keyboard helper has ended");
        return JSON.parse(value.slice(3));
    }
    key(name) { return this.order("keys", { vks: VK[name] }); }
    type(text) { return this.order("type", { text }); }
    async clear() { await this.key("all"); await this.key("backspace"); }
    // Puts a file on the clipboard, as Explorer's Copy does, and pastes it into the client.
    async paste(name, data) {
        const file = path.join(this.out, "files", name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, data);
        await this.order("files", { file });
        await this.key("paste");
    }
    // Returns the picture's hash, so equal pictures can be told without looking.
    async shot(name, { part } = {}) { return this.picture("shot", name, { part }); }
    screen(name) { return this.picture("screen", name); }
    async picture(what, name, more) {
        const file = path.join(this.out, `${name}.png`);
        await this.order(what, { file, ...more });
        return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    }
    // The running Discords: [{ pid, path, window, cinder }]
    discords() { return this.order("discords"); }
    async until(look, ms) {
        for (const end = Date.now() + ms; ; await wait(250)) {
            const v = await look();
            if (v || Date.now() > end) return v;
        }
    }

    // A start of Cinder.exe with these arguments, without waiting for anything.
    launch(...args) {
        assertSealed();
        if (!this.launcher) throw new Error("Cinder isn't installed on this machine");
        return spawn(this.launcher, args, { stdio: "ignore" });
    }
    // Starts the client and waits until it is signed in. Returns where the log stood before.
    // tray: as a user has it; else closing the window ends the client.
    async start({ ms = 90000, tray = false } = {}) {
        assertSealed();
        const from = this.log.size, before = this.discord.sent.length, args = tray ? [] : ["--no-tray"];
        if (this.launcher) this.launch("--", ...args);
        else spawn(this.exe, args, { stdio: "ignore" });
        if (!await this.signedIn(before, ms)) throw new Error("the client didn't sign in to the pretend Discord");
        return from;
    }
    signedIn(before, ms = 90000) { return this.discord.waitUntil(() => this.discord.sessions.size > 0 && this.discord.sent.slice(before).some(s => s.op === 2), ms); }
    // Closes the client's window. True when it ended by itself.
    async stop() {
        if (!(await this.discords()).length) return true;
        await this.order("close").catch(() => { });
        const ended = await this.until(async () => !(await this.discords()).length, 10000);
        if (!ended) { this.discord.log("the client didn't close by itself within 10 s: ended"); await this.kill(); await wait(500); }
        await this.discord.waitUntil(() => this.discord.sessions.size === 0, 5000);
        return ended;
    }
    kill() { return this.order("kill"); }
    async restart() { await this.stop(); return this.start(); }

    // { Plugin: { key: value } } on top of Cinder's settings file, which Cinder reads again by itself.
    async settings(change) {
        const file = path.join(this.cinder, "settings.json");
        const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
        all.plugins ??= {};
        for (const [plugin, keys] of Object.entries(change)) all.plugins[plugin] = { ...all.plugins[plugin], ...keys };
        fs.writeFileSync(file, JSON.stringify(all, null, 2) + "\n");
    }
}
