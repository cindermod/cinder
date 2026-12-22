// The steps of docs/build5/checklist.md (branch integ-b6) that a script can decide. The numbers are the checklist's.
import { wait } from "./check.mjs";

const isSend = r => r.method === "POST" && /^\/channels\/\d+\/messages$/.test(r.path);
const isEdit = r => r.method === "PATCH" && /^\/channels\/\d+\/messages\/\d+$/.test(r.path);
const holds = (r, text) => JSON.stringify(r.body ?? "").includes(text);

export const plugins = ["ReplayProbe", "B5Guard", "B5Plain", "ShowHiddenChannels", "RoleColorEverywhere", "MessageLogger", "MessageLinkEmbeds", "Dearrow"];

async function open(t, name) {
    const guild = t.world.guilds[0], channel = t.world.channel(name);
    await t.ask("open", { guild: guild.id, channel: channel.id });
    for (const end = Date.now() + 5000; Date.now() < end; await wait(100)) if (await t.ask("channel") === channel.id) return channel;
    throw new Error(`#${name} didn't open`);
}
// Types a text into the empty box and presses Enter.
async function send(t, text) {
    await t.desk.clear();
    await t.desk.type(text);
    await wait(300);
    await t.desk.key("enter");
}

export async function run(c, { starts = 10 } = {}) {
    await c.step("4", "First start: Cinder's log", async t => {
        await t.log.waitLine(/js: plugins started/, { ms: 30000 });
        const text = t.log.read();
        t.ok("the plugins started", /js: plugins started/.test(text));
        t.ok("no themes off", !/themes off/.test(text));
        const errors = t.log.lines(/\berror\b/i).filter(l => !l.includes("on purpose"));
        t.ok("no error in the log", !errors.length, errors.slice(0, 3).join(" | "));
    });

    await c.step("25", "hello is sent, a cancelled message stays in the box", async t => {
        await open(t, "lantern-hall");
        await send(t, "hello");
        t.ok("hello arrives once", await t.waitFor(r => isSend(r) && r.body?.content === "hello"));
        await send(t, "plaincancel now");
        await wait(1500);
        t.ok("nothing of plaincancel leaves", !t.requests(r => holds(r, "plaincancel")).length);
        t.ok("it is still in the box", (await t.ask("draft")).includes("plaincancel now"));
        await t.desk.clear();
    });

    await c.step("7", "@silent and a slow check", async t => {
        await open(t, "lantern-hall");
        await send(t, "@silent guardslow");
        await wait(700);
        t.ok("it waits for the check", !t.requests(isSend).length);
        await wait(2500);
        await t.desk.key("enter");
        await t.waitFor(isSend, 5000);
        await wait(1500);   // a second one would come now
        const sent = t.requests(isSend);
        t.ok("sent once", sent.length === 1, `${sent.length} times`);
        t.ok("the text ends in (checked), without @silent", sent[0]?.body?.content === "guardslow (checked)");
        t.ok("silent", !!((sent[0]?.body?.flags ?? 0) & 1 << 12));
        const asked = t.log.lines(/B5: guard asked/, t.from);
        t.ok("the guard was asked once", asked.length === 1, `${asked.length} times`);
        t.ok("it saw the text without @silent, and silent", /@silent in the text: false, silent: true/.test(asked[0] ?? ""));
        t.ok("it finished in time", !/did not finish within/.test(t.log.read(t.from)));
        for (const text of ["@Silent x", "@silent  x", "@silentx"]) {
            const from = t.discord.requests.length;
            await send(t, text);
            const r = await t.discord.waitFor(isSend, { ms: 4000, from });
            t.look(`"${text}" ${r ? `arrives as "${r.body?.content}", ${r.body?.flags & 1 << 12 ? "silent" : "not silent"}` : "isn't sent"}`);
            await t.desk.clear();
        }
    });

    await c.step("9", "Refused, from the box (the upload window is still by hand)", async t => {
        await open(t, "lantern-hall");
        for (const word of ["guardfail", "guardcancel", "plaincancel"]) {
            await send(t, `${word} please`);
            await wait(1200);
            t.ok(`nothing of ${word} leaves`, !t.requests(r => holds(r, word)).length);
        }
        await t.desk.clear();
    });

    await c.step("10", "An edit that is refused", async t => {
        await open(t, "lantern-hall");
        await send(t, "before the edit");
        const sent = await t.waitFor(isSend);
        if (!t.ok("the message is sent", sent)) return;
        await wait(800);
        await t.desk.key("up");
        await wait(500);
        await t.desk.clear();
        await t.desk.type("guardfail edit");
        await t.desk.key("enter");
        await wait(2000);
        t.ok("the new text doesn't leave", !t.requests(r => holds(r, "guardfail")).length);
        const tried = t.requests(isEdit);
        t.ok("Discord's server has turned the edit down, or never got one", tried.every(r => r.status === 400), tried.map(r => r.status).join());
        await t.desk.shot("10-after-the-edit");
        t.look("picture 10-after-the-edit: what the message shows");
        await t.desk.key("escape");
    });

    await c.step("12", "The command picker", async t => {
        await open(t, "lantern-hall");
        await send(t, "/preview a");   // this world has no bots, so no bot command can be picked
        t.ok("the log line about Enter with the picker open", await t.log.waitLine(/composer: Enter with the command picker open, \d+ bytes from/, { from: t.from, ms: 4000 }));
        t.ok("nothing is sent", !t.requests(isSend).length);
        await t.desk.clear();
    });

    await c.step("18", "UpsideDownText", async t => {
        await t.desk.settings({ UpsideDownText: { enabled: true } });
        await wait(2500);
        await open(t, "lantern-hall");
        await send(t, "hello :) \u{1F44D}\u{1F3FD} https://example.com");
        const r = await t.waitFor(isSend, 5000);
        t.ok("the link and the emoji stay", r?.body?.content.includes("https://example.com") && r.body.content.includes("\u{1F44D}\u{1F3FD}"));
        t.ok("the word is flipped", r && !r.body.content.includes("hello"));
        await t.desk.settings({ UpsideDownText: { enabled: false } });
        await wait(2500);
        const from = t.discord.requests.length;
        await send(t, "hello");
        t.ok("off: hello as typed", (await t.discord.waitFor(isSend, { from, ms: 5000 }))?.body?.content === "hello");
    });

    await c.step("16", "ignoreChannels", async t => {
        const [quiet, marked] = [t.world.channel("copper-attic"), t.world.channel("lantern-hall")];
        await t.desk.settings({ MessageLogger: { enabled: true, ignoreChannels: quiet.id } });
        await wait(2500);
        for (const [channel, want] of [[quiet, false], [marked, true]]) {
            await open(t, channel.name);
            const m = await t.discord.say(channel.id, `a message that goes away in ${channel.name}`);
            await wait(700);
            await t.discord.remove(m);
            await wait(1000);
            const kept = await t.ask("message", { channel: channel.id, id: m.id });
            t.look(`${channel.name}: ${kept ? "kept" : "gone"} in Cinder's store`);
            await t.desk.shot(`16-${channel.name}`);
            t.look(`picture 16-${channel.name}: the message is ${want ? "marked as deleted" : "gone"}`);
        }
        await t.desk.settings({ MessageLogger: { enabled: true, ignoreChannels: "" } });
    });

    await c.step("21", "Six previews, one after another", async t => {
        const far = t.world.channel("copper-attic"), guild = t.world.guilds[0];
        const targets = Array.from({ length: 6 }, (_, i) => t.world.addMessage(far.id, `lantern number ${i} is lit`, { when: Date.now() - (60 - i) * 60e3 }));
        await open(t, "lantern-hall");
        await t.discord.say(t.world.channel("lantern-hall").id, targets.map(m => `https://discord.com/channels/${guild.id}/${far.id}/${m.id}`).join("\n"));
        const isFetch = r => r.method === "GET" && r.path === `/channels/${far.id}/messages`;
        await t.discord.waitUntil(() => t.requests(isFetch).length >= 6, 15000);
        const got = t.requests(isFetch), gaps = got.slice(1).map((r, i) => r.at - got[i].at);
        t.ok("six requests, not more", got.length === 6, `${got.length}`);
        t.ok("at least 1.3 s apart", gaps.length > 0 && gaps.every(g => g >= 1300), gaps.join(", "));
        t.look(`order: ${got.map(r => targets.findIndex(m => m.id === (r.query.around ?? ""))).join(", ")} (5 is the newest)`);
    });

    await c.step("22", "Dearrow", async t => {
        t.discord.extraHosts.set("sponsor.ajay.app", () => ({ status: 200, body: { titles: [{ title: "A made-up better title", original: false, votes: 1, locked: true, UUID: "x" }], thumbnails: [], randomTime: 0.5, videoDuration: 60 } }));
        await open(t, "lantern-hall");
        await t.discord.say(t.world.channel("lantern-hall").id, "https://www.youtube.com/watch?v=madeup00001", { embeds: [{ type: "video", url: "https://www.youtube.com/watch?v=madeup00001",
            title: "ORIGINAL MADE UP TITLE", provider: { name: "YouTube", url: "https://www.youtube.com" }, video: { url: "https://www.youtube.com/embed/madeup00001", width: 1280, height: 720 },
            thumbnail: { url: "https://i.ytimg.com/vi/madeup00001/maxresdefault.jpg", proxy_url: "https://images-ext-1.discordapp.net/external/madeup/a.jpg", width: 1280, height: 720 } }] });
        t.ok("Dearrow asks for the video", await t.waitFor(r => r.host === "sponsor.ajay.app" && r.query.videoID === "madeup00001", 8000));
        await wait(1500);
        await t.desk.shot("22-title");
        t.look('picture 22-title: "A made-up better title"');
    });

    await c.step("15", "MessageLogger right after a start", async t => {
        const channel = t.world.channel("lantern-hall");
        const [edited, deleted] = ["this gets another text", "this gets deleted"].map(x => t.world.addMessage(channel.id, x));
        await open(t, "lantern-hall");
        const from = await t.desk.restart();
        await wait(1500);
        Object.assign(edited, { content: "this has another text", edited_timestamp: new Date().toISOString() });
        await t.discord.emit("MESSAGE_UPDATE", { ...edited, guild_id: t.world.guilds[0].id });
        await t.discord.remove(deleted);
        t.ok("the edit is marked", await t.log.waitLine(/rewrite: MESSAGE_UPDATE/, { from, ms: 4000 }));
        t.ok("the deletion is marked", await t.log.waitLine(/rewrite: MESSAGE_DELETE/, { from, ms: 4000 }));
        await t.desk.shot("15-after-a-start");
        t.look("picture 15-after-a-start: one message edited, one deleted");
    });

    await c.step("5", `${starts} starts`, async t => {
        await open(t, "lantern-hall");
        const pictures = [];
        for (let i = 1; i <= starts; i++) {
            const from = await t.desk.restart();
            const ready = await t.log.waitLine(/B5: READY seen/, { from, ms: 30000 });
            await wait(2500);
            const text = t.log.read(from), ms = re => re.exec(text)?.[1] ?? "-";
            t.ok(`start ${i}: INITIAL_GUILD and READY seen, never "went on without"`, ready && /B5: INITIAL_GUILD seen/.test(text) && !/went on without/.test(text));
            t.look(`start ${i}: plugins ${ms(/js: plugins started in (\d+) ms/)} ms, INITIAL_GUILD waited ${ms(/js: INITIAL_GUILD waited (\d+) ms/)} ms, READY ${ms(/js: READY waited (\d+) ms/)} ms`);
            pictures.push(await t.desk.shot(`5-start-${i}`, { part: "channels" }));
        }
        t.ok("the channel list looks the same after every start", new Set(pictures).size === 1, `${new Set(pictures).size} different pictures`);
        t.look("picture 5-start-1: sealed-cellar is in the list");
    });

    await c.step("29", "Nothing private in the log", async t => {
        // The helper plugin writes texts on purpose; everything else must not.
        const text = t.log.read().split(/\r?\n/).filter(l => !/replay \d+ \{/.test(l)).join("\n");
        const found = t.world.privateWords().filter(w => text.toLowerCase().includes(w.toLowerCase()));
        t.ok("no made-up name, place or message text", !found.length, found.slice(0, 5).join(", "));
        const ids = text.match(/\b\d{16,}\b/g) ?? [];
        t.ok("no ids", !ids.length, `${ids.length}, the first in: ${text.split("\n").find(l => /\b\d{16,}\b/.test(l))}`);
        const typed = ["guardslow", "plaincancel", "guardfail", "example.com"].filter(w => text.includes(w));
        t.ok("none of the typed words", !typed.length, typed.join(", "));
        const links = text.match(/https?:\/\/[^\s"')]+\/[^\s"')]+/g) ?? [];
        t.ok("no links with something after the site", !links.length, links[0]);
    });
}
