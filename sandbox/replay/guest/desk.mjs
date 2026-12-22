// The client, the keyboard and the screen inside the sandbox.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { assertSealed } from "../seal.mjs";
import { wait } from "../check.mjs";

const VK = { enter: [13], escape: [27], up: [38], backspace: [8], all: [17, 65] };

export class Desk {
    constructor({ exe, cinder, out, discord, log }) {
        assertSealed();
        Object.assign(this, { exe, cinder, out, discord, log });
        const ps = this.ps = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(path.dirname(fileURLToPath(import.meta.url)), "desk.ps1")], { stdio: ["pipe", "pipe", "inherit"] });
        this.answers = readline.createInterface({ input: ps.stdout })[Symbol.asyncIterator]();
    }
    async order(o) {
        this.ps.stdin.write(JSON.stringify({ ...o, pid: this.client.pid }) + "\n");
        const { value } = await this.answers.next();
        if (value !== "ok") throw new Error(value ?? "the keyboard helper has ended");
    }
    key(name) { return this.order({ do: "keys", vks: VK[name] }); }
    type(text) { return this.order({ do: "type", text }); }
    async clear() { await this.key("all"); await this.key("backspace"); }
    // Returns the picture's hash, so equal pictures can be told without looking.
    async shot(name, { part } = {}) {
        const file = path.join(this.out, `${name}.png`);
        await this.order({ do: "shot", file, part });
        return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    }

    // Starts the client and waits until it is signed in. Returns where the log stood before.
    async start({ ms = 90000 } = {}) {
        assertSealed();
        const from = this.log.size, before = this.discord.sent.length;
        this.client = spawn(this.exe, ["--no-tray"], { stdio: "ignore" });   // without the tray, closing the window ends it
        this.client.on("exit", () => { this.client.ended = true; });
        const up = () => this.discord.sessions.size > 0 && this.discord.sent.slice(before).some(s => s.op === 2);
        if (!await this.discord.waitUntil(up, ms)) throw new Error("the client didn't sign in to the pretend Discord");
        return from;
    }
    async stop() {
        const c = this.client;
        if (!c || c.ended) return;
        await this.order({ do: "close" }).catch(() => { });
        for (let i = 0; i < 100 && !c.ended; i++) await wait(100);
        if (!c.ended) { this.discord.log("the client didn't close by itself within 10 s: ended"); this.kill(); await wait(500); }
        await this.discord.waitUntil(() => this.discord.sessions.size === 0, 5000);
    }
    kill() { if (this.client && !this.client.ended) this.client.kill(); }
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
