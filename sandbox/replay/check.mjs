// What a check script gets: the log, Cinder's own state, the keyboard, and a verdict per step.
//   PASS / FAIL  decided by the script    LOOK  somebody has to look at a picture or a line
//   SKIP  this machine can't do it (the step says why); it has not been checked
import fs from "node:fs";
import path from "node:path";

// The helper plugin's lines in the log (probe.js)
export const ANSWER = /replay (\d+) (?:\d+\/\d+ )?([\da-z.]+)$/;
export const wait = ms => new Promise(done => setTimeout(done, ms));

// A log file that is written while we read it. It may not be there yet.
export const cinderLog = dir => new LogTail(path.join(dir, "cindercore.log"), path.join(dir, "vpcore.log"));
export class LogTail {
    // Several files: the first that is there. Cinder's log is cindercore.log, and was vpcore.log until 1.0.0: cinderLog(its folder)
    constructor(...files) { this.files = files; }
    get file() { return this.files.find(f => fs.existsSync(f)) ?? this.files[0]; }
    get size() { try { return fs.statSync(this.file).size; } catch { return 0; } }
    // The text from byte `from` on, whole lines only.
    read(from = 0) {
        let data;
        try { data = fs.readFileSync(this.file); } catch { return ""; }
        const text = data.subarray(from > data.length ? 0 : from).toString();
        return text.slice(0, text.lastIndexOf("\n") + 1);
    }
    lines(match, from = 0) { return this.read(from).split(/\r?\n/).filter(l => match.test(l)); }
    async waitLine(match, { ms = 10000, from = 0 } = {}) {
        for (const end = Date.now() + ms; ;) {
            const hit = this.lines(match, from)[0];
            if (hit || Date.now() > end) return hit;
            await wait(50);
        }
    }
}

export class Checks {
    // discord: a PretendDiscord; log: a LogTail; desk: the keyboard, screen and client (guest/desk.mjs)
    // more: what the steps' `t` gets besides (guest/linux/tools.mjs)
    constructor({ discord, log, desk, print = () => { }, more = {} }) {
        Object.assign(this, { discord, log, desk, print, more });
        this.results = [];
        this.asked = 0;
    }

    // What a step gets, and what it has said so far (s).
    kit(id, title = id, s = { id, title, verdict: "PASS", notes: [], from: this.log.size, request: this.discord.requests.length, sent: this.discord.sent.length }) {
        const say = (verdict, text) => {
            s.notes.push(`${verdict} ${text}`);
            const worse = ["PASS", "LOOK", "SKIP", "FAIL"];
            if (worse.indexOf(verdict) > worse.indexOf(s.verdict)) s.verdict = verdict;
        };
        const t = {
            ...this.more, step: (...a) => this.step(...a), notes: s.notes,
            discord: this.discord, world: this.discord.world, log: this.log, desk: this.desk, ask: (what, more) => this.ask(what, more), from: s.from, request: s.request,
            ok(text, pass, extra = "") { say(pass ? "PASS" : "FAIL", text + (pass || !extra ? "" : `: ${extra}`)); return !!pass; },
            look(text) { say("LOOK", text); },
            skip(text) { say("SKIP", text); },
            // None of these words may have reached the server in this step, in whatever request
            kept: (text, words) => { const out = this.discord.mentions(words, s.request, s.sent); return t.ok(text, !out.length, out.join(", ")); },
            // Requests of this step
            requests: match => this.discord.find(match, s.request),
            waitFor: (match, ms) => this.discord.waitFor(match, { ms, from: s.request }),
        };
        t.state = s;
        return t;
    }

    async step(id, title, run) {
        const t = this.kit(id, title), s = t.state, say = (verdict, text) => { s.notes.push(`${verdict} ${text}`); s.verdict = verdict; };
        const started = Date.now();
        try { await run(t); } catch (e) { say("FAIL", `the check itself stopped: ${e.message}`); }
        if (!s.notes.length) say("FAIL", "the check looked at nothing");
        s.seconds = Math.round((Date.now() - started) / 100) / 10;
        this.results.push(s);
        this.print(`${s.verdict}  ${id}. ${title} (${s.seconds} s)\n${s.notes.map(n => `      ${n}\n`).join("")}`);
        return s.verdict;
    }

    // Asks the helper plugin in Cinder (probe.js). The question travels as a gateway event, the answer
    // comes back in Cinder's log.
    async ask(what, more = {}, ms = 5000) {
        const n = ++this.asked, from = this.log.size;
        await this.discord.emit("CINDER_REPLAY", { n, what, ...more });
        const line = await this.log.waitLine(new RegExp(`replay ${n} `), { from, ms });
        if (!line) throw new Error(`Cinder's helper plugin didn't answer "${what}"`);
        // A long answer comes in several lines: the first one says how many ("n/3 ").
        const parts = Number(/replay \d+ 1\/(\d+) /.exec(line)?.[1] ?? 1), all = parts === 1 ? [line] : [];
        for (let i = 1; parts > 1 && i <= parts; i++) all.push(await this.log.waitLine(new RegExp(`replay ${n} ${i}/${parts} `), { from, ms: 5000 }) ?? "");
        const answer = JSON.parse(all.map(l => ANSWER.exec(l)?.[2] ?? "").join(".").split(".").map(c => String.fromCharCode(parseInt(c, 36))).join(""));
        if (answer.error) throw new Error(`the helper plugin on "${what}": ${answer.error}`);
        return answer.value;
    }

    // The end of a run: what the client asked for that this server doesn't know.
    summary() {
        const unknown = {};
        for (const r of this.discord.requests) if (r.unknown) { const k = `${r.method} ${r.host}${r.path.replace(/\d{15,}/g, ":id")}`; unknown[k] = (unknown[k] ?? 0) + 1; }
        return { steps: this.results.map(({ from, request, sent, ...s }) => s), unknown, refusedHosts: Object.fromEntries(this.discord.refusedHosts) };
    }
}
