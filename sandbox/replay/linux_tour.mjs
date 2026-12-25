// The rig's own check on Linux: everything a script can do, once, against the real client.
//   node sandbox/replay/linux.mjs run sandbox/replay/linux_tour.mjs --phoenix DIR
// It is an example too: a script exports its default function, and `config` and `world` if it needs them.

export const config = { plugins: ["ViewRaw", "SilentTyping", "SilentMessageToggle", "Translate", "ServerListIndicators", "ShowHiddenChannels", "MessageLogger"], settings: { SilentTyping: { showIcon: true } } };

// Before the client starts: what else the world holds
export const world = w => { w.addMessage(w.channel("driftwood").id, "Written before the start", { author: w.user("Marigold Pike") }); };

export default async t => {
    const seen = (name, more) => t.find(name, { ms: 10000, ...more }).then(() => true, () => false);
    const gone = name => t.desk.until(async () => !(await t.all(name)).length, 10000, 250);

    await t.step("start", "Cinder is active", async t => {
        const status = t.status();
        t.ok("cinder --status: the client runs with Cinder", /running\s+yes/.test(status), status);
        t.ok("a plugin's code runs", await t.js("UserStore.getCurrentUser().username") === "quillbert.marsh");
        t.look(/health.*/.exec(status)?.[0] ?? "no health line");
    });
    await t.step("chat", "a channel, its messages and the member list", async t => {
        await t.open("lantern-hall");
        t.ok("messages are drawn", await seen(/Seven paper boats/, { role: "article" }));
        await t.press("Show Member List");
        t.ok("the member list is drawn, by role", await seen(/^Lamplighters, \d+ members/) && await seen(/madeup\.member0, Online/));
        await t.settled();
        await t.shot("chat");
    });
    await t.step("send", "a message through the message box", async t => {
        const r = await t.send("Hello from the sandbox");
        t.ok("it reached the server", r?.status === 200 && r.body.content === "Hello from the sandbox", JSON.stringify(r?.body));
        t.ok("it is drawn", await seen(/Hello from the sandbox/, { role: "article" }));
        await t.shot("sent");
    });
    await t.step("menu", "a message's menu with a plugin's entries", async t => {
        const names = (await t.menu(/Hello from the sandbox/, { role: "article" })).map(x => x.name);
        t.ok("Discord's entries", names.includes("Copy Text"), names.join(", "));
        t.ok("plugins' entries", names.includes("View Raw") && names.includes("Translate"), names.join(", "));
        await t.shot("menu");
        await t.key("escape");
    });
    await t.step("others", "what other people do", async t => {
        const m = await t.say("lantern-hall", "I will be edited", { as: "Marigold Pike" });
        t.ok("a message", await seen(/I will be edited/, { role: "article" }));
        await t.edit(m, "I was changed");
        t.ok("edited", await seen(/I was changed/, { role: "article" }));
        await t.react(m, "\u{1F44D}", "Caspian Rook");
        await t.react(m, t.world.guild("Lantern").emojis[0], "Tansy Holloway");
        t.ok("two reactions", await seen(/lantern.*1 reaction/i));
        await t.say("lantern-hall", "A picture and an embed", { as: "Tansy Holloway", attachments: [await t.attachment("moth.png")], embeds: [{ type: "rich", title: "Tides tonight", description: "High at nine", color: 0x3498db }] });
        t.ok("an embed", await seen(/Tides tonight/));
        await t.settled();
        await t.shot("others");
        await t.typing("lantern-hall", "Bramwell Thistle");
        const typing = await t.find(/Bramwell Thistle is typing/, { on: false }).then(() => true, () => false);
        t.ok("typing", typing);
    });
    await t.step("chatbar", "a plugin's button in the message box", async t => {
        const look = () => t.colours(button), button = (await t.buttons())[1], before = look(), on = () => t.settings().plugins.SilentTyping.isEnabled !== false, was = on();
        await t.click(button.cx, button.cy);
        await t.move(5, 5);
        t.ok("a click reaches the plugin", await t.desk.until(() => on() !== was, 5000));
        await t.settled();
        t.ok("the button looks different", look().hash !== before.hash);
        await t.shot("chatbar", { x: button.x - 60, y: button.y - 20, w: 360, h: button.h + 40, scale: 2 });
        await t.click(button.cx, button.cy);
        t.ok("and back", await t.desk.until(() => on() === was, 5000));
    });
    await t.step("toast", "a plugin's toast", async t => {
        await t.move(5, 5);
        await t.settled();
        const place = { x: 450, y: 82, w: 600, h: 70 }, before = t.colours(place).hash, at = Date.now();
        await t.js('showToast("A toast from a plugin", 1)');
        t.ok("something appears", await t.desk.until(() => t.colours(place).hash !== before, 15000));
        t.print(`the toast came after ${Date.now() - at} ms`);
        const words = await t.desk.until(async () => { await t.shot("toast"); const w = (await t.read(place)).map(x => x.text).join(" "); return /toast from/.test(w) && w; }, 6000);
        t.ok("its words can be read", words);
    });
    await t.step("logger", "MessageLogger: deleted messages, a bulk delete, a picture that an edit takes out", async t => {
        const small = name => t.attachment(name, { width: 300, height: 200 });
        const pictures = async e => (await t.all(undefined, { role: "image", within: { x: 440, y: e.y, w: 700, h: e.h } }));
        const row = text => t.find(text, { role: "article", nth: -1 }), words = e => ({ x: e.x + 70, y: e.y + 24, w: 260, h: 20 });
        const still = async () => { await t.move(5, 5); await t.settled(); };

        const two = await t.say("lantern-hall", "Two pictures here", { as: "Tansy Holloway", attachments: [small("one.png"), small("two.png")] });
        await row(/Two pictures here/); await still();
        await t.shot("logger-two");
        await t.edit(two, two.content, { attachments: [two.attachments[1]] });
        await still();
        let e = await row(/Two pictures here/), pics = (await pictures(e)).map(p => t.colours(p));
        t.ok("both pictures are still there", pics.length === 2, `${pics.length}`);
        t.ok("the one that was taken out is grey, the other in colour", pics[0]?.grey > 0.95 && pics[1]?.grey < 0.6, JSON.stringify(pics));
        t.ok("the text isn't marked", t.colours(words(e)).red === 0);
        await t.shot("logger-edit");

        const gone = await t.say("lantern-hall", "Delete me with my picture", { as: "Marigold Pike", attachments: [small("moth.png")] });
        await row(/Delete me with/); await still();
        await t.remove(gone);
        await still();
        e = await row(/Delete me with/); pics = (await pictures(e)).map(p => t.colours(p));
        t.ok("a deleted message stays, in red", t.colours(words(e)).red > 0.02, JSON.stringify(t.colours(words(e))));
        t.ok("its picture is grey", pics.length === 1 && pics[0].grey > 0.95, JSON.stringify(pics));
        await t.shot("logger-deleted");

        const many = [];
        for (const [who, line] of [["Caspian Rook", "Bulk one"], ["Ignatius Plume", "Bulk two"], ["Caspian Rook", "Bulk three"]]) many.push(await t.say("lantern-hall", line, { as: who }));
        await row(/Bulk three/); await still();
        await t.removeAll(many);
        await still();
        await t.shot("logger-bulk");
        const reds = async () => { const out = []; for (const line of [/Bulk one/, /Bulk two/, /Bulk three/]) out.push(t.colours(words(await row(line))).red > 0.02); return out; };
        const first = await reds();
        if (first.includes(false)) t.look(`in red right after the bulk delete: ${first.join(", ")} (the others wait for the next gateway event)`);
        await t.say("copper-attic", "The next event");
        t.ok("a bulk delete: all three stay, in red", await t.desk.until(async () => (await reds()).every(Boolean), 8000), (await reds()).join(", "));
        await t.shot("logger-bulk-after");
    });
    await t.step("people", "presences, voice, members", async t => {
        await t.presence("Ottoline Fenwick", "dnd");
        t.ok("a status", await t.desk.until(async () => await t.js(`PresenceStore.getStatus("${t.user("Ottoline Fenwick").id}")`) === "dnd", 5000));
        await t.voice("Tansy Holloway", "Whisper Nook");
        t.ok("somebody joins a voice channel", await seen(/^Tansy Holloway/, { within: { x: 72, y: 0, w: 300, h: 900 } }));
        await t.voice("Tansy Holloway", null);
        t.ok("and leaves it", await t.desk.until(async () => !(await t.all(/^Tansy Holloway/, { within: { x: 72, y: 0, w: 300, h: 900 } })).length, 8000));
        const g = t.world.guild("Lantern"), role = g.roles.find(r => r.name === "Tide Readers").id;
        await t.member("Lantern", "Marigold Pike", { nick: "Goldie", roles: [role] });
        t.ok("a nickname and a role", await t.desk.until(() => t.js(`(m => m?.nick === "Goldie" && m.roles.includes("${role}"))(GuildMemberStore.getMember("${g.id}", "${t.user("Marigold Pike").id}"))`), 5000));
    });
    await t.step("file", "a pasted file", async t => {
        await t.box();
        await t.desk.paste("lens.png", t.pictures.picture("lens", 200, 120));
        await t.settled();
        await t.key("enter");
        const r = await t.waitFor(x => x.method === "POST" && /messages$/.test(x.path));
        t.ok("it is sent", /^lens/.test(r?.body.attachments?.[0]?.filename), JSON.stringify(r?.body));
        await t.settled();
        await t.shot("file");
    });
    await t.step("places", "a DM, a forum, a thread, another server", async t => {
        await t.open("Ottoline Fenwick");
        t.ok("a DM", await seen(/The one with the parrot/, { role: "article" }));
        await t.open("Umbrella committee");
        t.ok("a group", await seen(/Motion: more umbrellas/, { role: "article" }));
        await t.open("tinker-forum");
        t.ok("a forum", await seen(/A door that hums/));
        await t.shot("forum");
        await t.open("Which oil burns best?");
        t.ok("a thread", await seen(/Rapeseed, slowly/, { role: "article" }));
        await t.open("driftwood");
        t.ok("a channel of another server, with the script's message", await seen(/Written before the start/, { role: "article" }));
    });
    await t.step("settings", "Cinder's pages in Discord's settings", async t => {
        await t.press("User Settings");
        await t.settled();
        await t.scroll(170, 700, 30);
        await t.settled();   // else a click lands where the entry was while the list still moves
        for (const [page, holds] of [["Cinder", undefined], ["Plugins", /Plugin Management|Search for a plugin/], ["Themes", undefined]]) {
            await t.press(page, { role: "link" });
            t.ok(`the page ${page}`, holds ? await seen(holds) : await t.desk.until(async () => (await t.read({ x: 300, y: 45, w: 300, h: 40 })).some(w => w.text === page), 10000));
            await t.settled();
            await t.shot(`settings-${page.toLowerCase()}`);
        }
        await t.key("escape");
    });
    await t.step("again", "a lost connection and a restart", async t => {
        const logins = () => t.discord.sent.filter(m => m.op === 2).length, before = logins();
        t.discord.dropGateway();
        t.ok("the client connects again", await t.discord.waitUntil(() => logins() > before && t.discord.sessions.size, 60000));
        await t.desk.restart();
        t.ok("still signed in after a restart", await t.desk.until(() => t.js("UserStore.getCurrentUser().id").catch(() => null), 60000, 500) === t.world.me.id);
        await t.open("lantern-hall");
        t.ok("messages are drawn", await seen(/Two pictures here/, { role: "article" }));
        await t.shot("again");
    });
    await t.step("requests", "requests the pretend Discord doesn't know", async t => { const u = t.unknown(); if (u.length) t.look(u.join(", ")); else t.ok("none", true); });
};
