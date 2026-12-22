// What a check script gets: the log, Cinder's own state, the keyboard, and a verdict per step.
//   PASS / FAIL  decided by the script    LOOK  somebody has to look at a picture or a line
import fs from "node:fs";

export const wait = ms => new Promise(done => setTimeout(done, ms));

// A log file that is written while we read it. It may not be there yet.
export class LogTail {
    constructor(file) { this.file = file; }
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
    constructor({ discord, log, desk, print = () => { } }) {
        Object.assign(this, { discord, log, desk, print });
        this.results = [];
        this.asked = 0;
    }

    async step(id, title, run) {
        const s = { id, title, verdict: "PASS", notes: [], from: this.log.size, request: this.discord.requests.length };
        const say = (verdict, text) => {
            s.notes.push(`${verdict} ${text}`);
            if (verdict === "FAIL" || verdict === "LOOK" && s.verdict === "PASS") s.verdict = verdict;
        };
        const t = {
            discord: this.discord, world: this.discord.world, log: this.log, desk: this.desk, ask: (what, more) => this.ask(what, more), from: s.from, request: s.request,
            ok(text, pass, extra = "") { say(pass ? "PASS" : "FAIL", text + (pass || !extra ? "" : `: ${extra}`)); return !!pass; },
            look(text) { say("LOOK", text); },
            // Requests of this step
            requests: match => this.discord.find(match, s.request),
            waitFor: (match, ms) => this.discord.waitFor(match, { ms, from: s.request }),
        };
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
    async ask(what, more = {}) {
        const n = ++this.asked, from = this.log.size;
        await this.discord.emit("CINDER_REPLAY", { n, what, ...more });
        const line = await this.log.waitLine(new RegExp(`replay ${n} \\{`), { from, ms: 5000 });
        if (!line) throw new Error(`Cinder's helper plugin didn't answer "${what}"`);
        const answer = JSON.parse(line.slice(line.indexOf(`replay ${n} `) + `replay ${n} `.length));
        if (answer.error) throw new Error(`the helper plugin on "${what}": ${answer.error}`);
        return answer.value;
    }

    // The end of a run: what the client asked for that this server doesn't know.
    summary() {
        const unknown = {};
        for (const r of this.discord.requests) if (r.unknown) { const k = `${r.method} ${r.host}${r.path.replace(/\d{15,}/g, ":id")}`; unknown[k] = (unknown[k] ?? 0) + 1; }
        return { steps: this.results.map(({ from, request, ...s }) => s), unknown, refusedHosts: Object.fromEntries(this.discord.refusedHosts) };
    }
}
