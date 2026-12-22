// Links, places and the clipboard on the phone (runtime/host/*/links.js, navigate.js, clipboard.js).
import { startPhone } from "./phone.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const HANDLE = "modules/links/native/handleURL.tsx", CLIPBOARD = "utils/ClipboardUtils.native.tsx";
const start = async (plugins = [], { discord, system } = {}) => {
    const d = makeDiscord(discord);
    const p = await startPhone({ plugins, discord: d.files, system: others(system) });
    const open = async url => { d.log.length = 0; const out = globalThis.__native.openUrl(url); await p.settle(); return [out, ...d.log]; };
    return { d, p, open };
};

{   // ---- ordinary links ----
    const { d, open } = await start();
    check("the way Discord opens them", await open("https://example.com/a?b=c"), [true, ["discord-opens", "https://example.com/a?b=c"]]);
    check("files on Discord's own servers too", await open("https://cdn.discordapp.com/attachments/1/2/a.png"), [true, ["discord-opens", "https://cdn.discordapp.com/attachments/1/2/a.png"]]);
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "discord://-/channels/@me", "tel:1", "https://a b", "", null]) check(`refused: ${url}`, await open(url), [false]);
    void d;
}
{   // ---- links to Discord stay in this client ----
    const { d, p, open } = await start();
    const S = await d.show(p, "modules/messages/native/long_press/LongPressMessageActionSheet.tsx", { message: { id: "1", state: "SENT", channel_id: "2", author: {} }, channel: {} });
    void S;
    check("a message", await open("https://discord.com/channels/30/20/100"), [true, ["go", "/channels/30/20/100", true]]);
    check("what was open is closed first", d.sheets.length, 0);
    check("a private chat, another of Discord's names", await open("https://ptb.discordapp.com/channels/@me/50?x=1"), [true, ["go", "/channels/@me/50", true]]);
    check("a profile", await open("https://discord.com/users/8/"), [true, ["profile", "8", undefined]]);
    check("an invite", [await open("https://discord.gg/abc"), await open("https://discord.com/invite/abc")], [[true, ["inside", "invite"]], [true, ["inside", "invite"]]]);
    const web = async url => (await open(url))[1];
    check("another page of theirs: Discord's own browser, not the system", await web("https://discord.com/blog"), ["browser", "in-app", "https://discord.com/blog"]);
    check("nothing that signs in or connects a device", [await web("https://discord.com/login/one-time?token=x"), await web("https://discord.com/ra/x")].map(l => l[0]), ["browser", "browser"]);
    const never = [];
    for (const url of ["https://DISCORD.com/channels/1/2", "http://discord.com./channels/1/2", "https://user@discord.com/channels/1/2", "https://discord.com:443/channels/1/2", "https://www.discord.com", "https://canary.discord.com/x", "https://discord.gift/x", "https://discord.com?x", "https://discord.com/channels/abc"])
        for (const [what] of (await open(url)).slice(1)) if (what === "discord-opens" || what === "system") never.push(url);
    check("however it is written", never, []);
    ok("but another site with that name in it is just a link", (await open("https://discord.com.example.com/channels/1/2"))[1][0] === "discord-opens" && (await open("https://notdiscord.com/users/1"))[1][0] === "discord-opens");
}
{   // ---- with a system side ----
    const system = [];
    const { open } = await start([], { system: { links: { open(url) { system.push(url); return true; }, openInside(url) { system.push(["inside", url]); return true; } } } });
    await open("https://example.com");
    check("Discord's links still go to the client", await open("https://discord.com/users/8"), [true, ["profile", "8", undefined]]);
    check("the others to the system", system, ["https://example.com"]);
    const p = await startPhone({ client: [], system: { links: { open(url) { system.push(url); }, openInside(url) { system.push(["inside", url]); } } } });
    globalThis.__native.openUrl("https://discord.com/users/8");
    check("a client that can't: the system knows that it must stay inside", system.at(-1), ["inside", "https://discord.com/users/8"]);
    void p;
}
{   // ---- Discord loads its link handling with the first link ----
    const { d, open } = await start([], { discord: { without: [HANDLE] } });
    check("before that: the system's browser", await open("https://example.com"), [true, ["system", "https://example.com"]]);
    void d;
    const none = await start([], { discord: { without: ["utils/native/parseURL.tsx", "modules/links/native/BrowserManager.tsx"] } });
    check("a link to Discord then opens nothing at all", [await none.open("https://discord.com/blog"), none.p.reports.includes("link")], [[true], true]);
}
{   // ---- navigate, from the shims plugins use ----
    const { d, p } = await start();
    const { NavigationRouter, MessageActions } = p.shim("@webpack/common"), { openUserProfile } = p.shim("@utils/discord");
    NavigationRouter.transitionToGuild("30", "20");
    MessageActions.jumpToMessage({ channelId: "50", messageId: "1" });
    openUserProfile("8");
    await p.settle();
    check("a channel, a message, a profile", d.log, [["go", "/channels/30/20", true], ["go", "/channels/@me/50/1", true], ["profile", "8", undefined]]);
    const N = globalThis.__native;
    check("nothing else", ["/login", "/channels/30/20/../..", "https://discord.com/channels/1/2", "/users/@me", "/channels/30/20?x", "", null].map(x => N.navigate(x)), [false, false, false, false, false, false, false]);
}
{   // ---- a Discord that can't open one of them ----
    const PROFILE = "modules/user_profile/native/showUserProfileActionSheet.tsx";
    const { d, p, open } = await start([], { discord: { without: [PROFILE] } }), N = globalThis.__native;
    check("asked for a profile: nobody knows yet, so true", N.navigate("/users/8"), true);
    await p.settle();
    check("it can't: the page opens in Discord's browser, not the system's", d.log, [["browser", "in-app", "https://discord.com/users/8"]]);
    d.log.length = 0;
    check("from then on it is known, for profiles only", [N.navigate("/users/9"), N.navigate("/channels/30/20")], [false, true]);
    await p.settle();
    check("and nothing opens behind the caller's back", d.log, [["go", "/channels/30/20", true]]);
    check("a link still opens", await open("https://discord.com/users/9"), [true, ["browser", "in-app", "https://discord.com/users/9"]]);
    ok("said once, without who it was", p.log.filter(l => l.includes("can't open users")).length === 1 && !p.log.some(l => /users\/[89]/.test(l)), p.log);
    p.startDiscord(makeDiscord().files);
    await p.settle();
    check("Discord starts again: it is asked again", N.navigate("/users/9"), true);
}
{   // ---- Discord's router fails, once ----
    const { d, p } = await start(), N = globalThis.__native, router = p.discord.r("modules/routing/router_utils.tsx"), { transitionTo } = router;
    let fail = 1, calls = 0;
    router.transitionTo = (...a) => { calls++; if (fail-- > 0) throw Error("Discord's own"); return transitionTo(...a); };
    N.navigate("/channels/1/2");
    await p.settle();
    check("the page opens in Discord's browser, without asking the router again", [d.log, calls, p.reports.includes("navigate"), p.failed], [[["browser", "in-app", "https://discord.com/channels/1/2"]], 1, true, []]);
    d.log.length = 0;
    check("it is there, so it is asked again", N.navigate("/channels/1/5"), true);
    await p.settle();
    check("and opens", d.log, [["go", "/channels/1/5", true]]);

    d.log.length = calls = 0; fail = 1;
    check("two at once: both are asked for", [N.navigate("/channels/1/2"), N.navigate("/channels/1/3")], [true, true]);
    await p.settle();
    check("the first fails, the second opens: nothing takes its place", [d.log, calls], [[["go", "/channels/1/3", true]], 2]);
    check("and the next one opens too", N.navigate("/channels/1/4"), true);
    await p.settle();
    check("in its turn", d.log.at(-1), ["go", "/channels/1/4", true]);

    // The runtime has said "page" for one that failed, and asks for another before Discord gets to that.
    d.log.length = 0; fail = 1;
    const link = globalThis.__link, { send } = link;
    link.send = (s, feature, name, args) => {
        if (feature !== "navigate" || name !== "page") return send(s, feature, name, args);
        link.send = send;
        N.navigate("/channels/1/6");
        return send(s, feature, name, args);
    };
    N.navigate("/channels/1/2");
    await p.settle();
    check("the page of the older one doesn't come over the newer", d.log, [["go", "/channels/1/6", true]]);
}
{   // ---- an older request, for what this Discord doesn't have ----
    const { d, p } = await start([], { discord: { without: ["modules/user_profile/native/showUserProfileActionSheet.tsx"] } }), N = globalThis.__native;
    N.navigate("/users/8"); N.navigate("/channels/1/3");
    await p.settle();
    check("nothing opens for it, and nothing is remembered from it", [d.log, N.navigate("/channels/1/4"), N.navigate("/users/8")], [[["go", "/channels/1/3", true]], true, true]);
}
{   // ---- the channel that is open, for plugins that ask ----
    const { d, p } = await start(["keepCurrentChannel"]);
    p.C.storeFeed("READY", { user: { id: "7", username: "me" }, session_id: "s", users: [], private_channels: [], relationships: [], guilds: [{ id: "30", name: "S", roles: [], channels: [{ id: "20", type: 0, name: "general" }], threads: [], emojis: [], stickers: [], members: [] }] });
    const { SelectedChannelStore, SelectedGuildStore } = p.shim("@webpack/common"), selects = [];
    p.C.fluxListeners.set("CHANNEL_SELECT", new Set([...p.C.fluxListeners.get("CHANNEL_SELECT") ?? [], e => selects.push(e.channelId)]));
    d.select("20"); d.select("20");
    await p.settle();
    check("follows Discord", [SelectedChannelStore.getChannelId(), SelectedGuildStore.getGuildId(), selects], ["20", "30", ["20"]]);
    d.select(undefined);
    await p.settle();
    check("none", SelectedChannelStore.getChannelId() ?? null, null);
    // Discord's engine starts again: nothing is left of the old choice, also when the new one has none yet.
    d.select("20");
    await p.settle();
    p.host.disconnect(p.discord.session);
    check("gone with the client", [SelectedChannelStore.getChannelId() ?? null, SelectedGuildStore.getGuildId() ?? null, selects.at(-1)], [null, null, null]);
    d.selected = undefined;
    const { session } = p.startDiscord(d.files);
    p.C.paneChannel("20");   // as if something had been left behind
    await p.settle();
    check("a new client that shows none says so", SelectedChannelStore.getChannelId() ?? null, null);
    d.select("20");
    await p.settle();
    check("and it goes on", SelectedChannelStore.getChannelId(), "20");
    // The same client, gone for a while: it says again what is open.
    p.host.state(session, "navigate", "missing");
    check("gone for a while", SelectedChannelStore.getChannelId() ?? null, null);
    p.host.state(session, "navigate", "yes");
    await p.settle();
    check("there again, with the channel that is open", SelectedChannelStore.getChannelId(), "20");
    // Discord without that part: still "none", never the old one.
    const { "stores/SelectedChannelStore.tsx": _, ...files } = d.files;
    p.startDiscord(files);
    p.C.paneChannel("20");
    await p.settle();
    check("a client that can't tell yet", SelectedChannelStore.getChannelId() ?? null, null);
}
{   // ---- the clipboard ----
    const { d, p } = await start();
    p.shim("@webpack/common").Clipboard.copy("text");
    await p.settle();
    check("Discord's own", d.log, [["copy", "text"]]);
    const s = await start([], { system: { clipboard: { copy(t) { s2.push(t); return true; } } } });
    const s2 = [];
    globalThis.__native.copy("x");
    await s.p.settle();
    check("the system's, where there is one", [s2, s.d.log], [["x"], []]);
    const n = await start([], { discord: { without: [CLIPBOARD] } });
    check("neither", [globalThis.__native.copy("private"), n.p.log.some(l => l.includes("private"))], [false, false]);
}
{   // ---- real plugins: from the menu of a message to the browser ----
    const { d, p } = await start(["replaceGoogleSearch", "reverseImageSearch", "voiceDownload"]);
    const root = await d.show(p, "modules/messages/native/long_press/LongPressMessageActionSheet.tsx", { channel: { id: "2" }, message: { id: "1", channel_id: "2", state: "SENT", content: "what is this", author: { id: "7", username: "x" }, flags: 8192,
        attachments: [{ id: "3", filename: "voice.ogg", url: "https://cdn.discordapp.com/voice.ogg", waveform: "AA", content_type: "audio/ogg", size: 1 }, { id: "4", filename: "a.png", url: "https://cdn.discordapp.com/a.png", content_type: "image/png", width: 1, height: 1, size: 1 }] } });
    d.press(root, "Download Voice Message");
    await p.settle();
    check("VoiceDownload", d.log, [["discord-opens", "https://cdn.discordapp.com/voice.ogg"]]);
    ok("the searches are submenus or entries of their own", d.labels(root)[2].some(l => /Search Text|Search with/.test(l)) && d.labels(root)[2].some(l => /Image/.test(l)), JSON.stringify(d.labels(root)));
}
done();
