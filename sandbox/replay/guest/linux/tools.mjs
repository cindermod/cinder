// The shorthands of a script's `t` on Linux, on top of check.mjs: open a channel, talk as somebody else, find
// and press things, ask Cinder.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import util from "node:util";
import { wait } from "../../check.mjs";
import * as pictures from "../../pictures.mjs";
import { PERMISSIONS, TYPE, allow } from "../../world.mjs";

export function tools({ discord, world, desk, log, print, env, cinder, stock, ask }) {
    // A channel by id or name ("lantern-hall"), a DM by its person or name, or a channel object.
    const place = where => {
        if (where?.id) return where;
        const c = world.findChannel(where) ?? world.channel(where) ?? world.dms.find(d => d.name === where || d.type === 1 && [d.recipients[0].username, d.recipients[0].global_name].includes(where));
        if (!c) throw new Error(`no channel ${where}`);
        return c;
    };
    // Somebody by id or name; "me" is the account that is signed in
    const user = who => who === "me" ? world.me : world.user(who);
    const js = code => ask("run", { code: String(code) }, 15000);
    const t = {
        place, print: (...a) => print(util.format(...a)), env, js, pictures, TYPE, PERMISSIONS, allow,
        user, channel: place,
        // Opens a channel in the client and waits until it stands still.
        async open(where) {
            const c = place(where), g = world.guildOf(c.id);
            if (stock) {   // no Cinder to ask: by a link, as a browser would
                spawnSync(desk.command[0], [`discord://discord.com/channels/${g?.id ?? "@me"}/${c.id}`], { env, timeout: 15000 });
                await desk.find(c.type === TYPE.forum ? /^New Post/ : /^Message /, { ms: 15000 });
                await desk.settled();
                return c;
            }
            await ask("open", { guild: g?.id ?? "@me", channel: c.id });
            // Cinder reads the open channel from the chat; a forum has none, but its box for a new post.
            if (c.type === TYPE.forum) await desk.find(/^Search or create a post|^New Post/, { ms: 15000 });
            else if (!await desk.until(() => ask("channel").then(x => x === c.id), 15000, 200)) throw new Error(`#${c.name ?? c.id} didn't open`);
            // The first frames of a chat take seconds here: its messages have to be there, not only the empty pane.
            if (world.messages.get(c.id)?.length && ![TYPE.voice, TYPE.forum].includes(c.type)) await desk.until(async () => (await desk.all(undefined, { role: "article" })).length, 15000, 200);
            await desk.settled();
            return c;
        },
        // By somebody else (as: a user or a name; default: a friend): t.say("lantern-hall", "hello", { as: "Marigold Pike" })
        say: (where, content, { as, ...more } = {}) => discord.say(place(where).id, content, { ...(as ? { author: user(as) } : {}), ...more }),
        edit: (m, content, more) => discord.edit(m, content, more), remove: m => discord.remove(m), removeAll: list => discord.removeAll(list),
        react: (m, emoji, by, more) => discord.react(m, emoji, by ? user(by) : undefined, more),
        typing: (where, who) => discord.typing(place(where).id, user(who)),
        presence: (who, status, activities) => discord.presence(user(who), status, activities),
        voice: (who, where, more) => discord.voice(user(who), where && place(where).id, more),
        member: (guild, who, change) => discord.member(world.guild(guild), user(who), change),
        attachment: (name, more) => world.attachment(name, more),
        // The message box: writes into it, and sends with Enter. Returns the request that arrived.
        async box() { const box = await desk.find(/^Message /, { role: /entry|text|edit/i, nth: -1 }); await desk.click(box.x + Math.min(60, box.w / 2), box.cy); return box; },
        async write(text) { await t.box(); await desk.clear(); await desk.type(text); },
        async send(text, { ms = 10000 } = {}) {
            const from = discord.requests.length;
            await t.write(text);
            await desk.key("enter");
            return discord.waitFor(r => r.method === "POST" && /^\/channels\/\d+\/messages$/.test(r.path), { from, ms });
        },
        // The plugins' buttons in the message box, from the left, in the order of the plugins' names: all that aren't
        // Discord's own. (A Cinder that gives them no name has labels of its marks only there.)
        async buttons() {
            const box = await desk.find(/^Message /, { role: "entry", nth: -1 });
            const own = /^(More message options|Send a gift|Open GIF picker|Open sticker picker|Add Emoji|Apps|Send Message)$/;
            return (await desk.all()).filter(e => e.x > box.x && e.y > box.y && e.y < box.y + box.h && (e.role === "button" ? !own.test(e.name) : e.role === "label" && e.raw && !e.name))
                .map(e => ({ ...e, cx: e.x + e.w / 2, cy: e.y + e.h / 2 }));
        },
        shot: (name, more) => desk.shot(name, more), tree: () => desk.tree(), all: (...a) => desk.all(...a), find: (...a) => desk.find(...a), press: (...a) => desk.press(...a),
        click: (...a) => desk.click(...a), rightClick: (...a) => desk.rightClick(...a), move: (...a) => desk.move(...a), scroll: (...a) => desk.scroll(...a), key: k => desk.key(k), type: s => desk.type(s),
        read: part => desk.read(part), colours: part => desk.colours(part), still: () => desk.still(), settled: more => desk.settled(more), wait,
        // Right click on an element; returns the entries of the menu that opened.
        async menu(name, more) {
            const e = typeof name === "object" && name.cx ? name : await desk.find(name, more);
            await desk.rightClick(e.cx, e.cy);
            await desk.settled({ ms: 5000 });
            return (await desk.all(undefined, { role: /menu item|check menu|radio menu/ })).map(({ name: n, x, y, w, h, states }) => ({ name: n, x, y, w, h, states }));
        },
        // cinder --status and the like, in the running sandbox
        cli(...args) { if (stock) return ""; const p = spawnSync(desk.command[0], args, { env, encoding: "utf8" }); return p.stdout + p.stderr; },
        // A shell command in the sandbox
        sh(command) { const p = spawnSync("sh", ["-c", command], { env, encoding: "utf8", timeout: 60000 }); return p.stdout + p.stderr; },
        status: () => t.cli("--status"),
        // What the client cost while `what` ran (a function, or milliseconds of doing nothing): CPU time in ms, of each
        // thread too, and its memory in MB. With --env CINDER_DIAG=1 also Cinder's own lines about frames and hooks. A
        // software renderer on a shared machine: good to compare two runs, not to say how fast a PC is.
        async cost(what = 5000) {
            const { pid } = (await desk.discords())[0] ?? {};
            if (!pid) throw new Error("no client runs");
            const look = () => Object.fromEntries(fs.readdirSync(`/proc/${pid}/task`).flatMap(tid => {
                try { const s = fs.readFileSync(`/proc/${pid}/task/${tid}/stat`, "utf8"), f = s.slice(s.lastIndexOf(")") + 2).split(" "); return [[tid, { name: tid === String(pid) ? "main" : s.slice(s.indexOf("(") + 1, s.lastIndexOf(")")), ms: (Number(f[11]) + Number(f[12])) * 10 }]]; } catch { return []; }
            }));
            const before = look(), from = log.size, at = Date.now();
            if (typeof what === "function") await what(); else await wait(what);
            const ms = Date.now() - at, threads = {};
            for (const [tid, { name, ms: used }] of Object.entries(look())) { const d = used - (before[tid]?.ms ?? 0); if (d > 0) threads[name] = (threads[name] ?? 0) + d; }
            const cpu = Object.values(threads).reduce((a, b) => a + b, 0), rss = Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))[1]) >> 10;
            return { ms, cpu, load: `${Math.round(cpu / ms * 100)}% of a core`, rss, threads: Object.fromEntries(Object.entries(threads).sort((a, b) => b[1] - a[1]).slice(0, 8)), diag: log.lines(/ diag/, from).map(l => l.slice(13)) };
        },
        settings: change => change ? desk.settings(change) : desk.readSettings(),
        requested: (match, from = 0) => discord.find(r => match.test(`${r.method} ${r.path}`), from).map(({ n, method, path, query, body, status }) => ({ n, method, path, query, body, status })),
        gateway: (op, from = 0) => discord.sent.slice(from).filter(m => op === undefined || m.op === op),
        unknown: () => [...new Set(discord.requests.filter(r => r.unknown).map(r => `${r.method} ${r.host}${r.path}`))],
        cinder,
    };
    return t;
}
