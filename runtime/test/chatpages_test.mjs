// Node test: @api/ChatPages, a plugin's page in place of a channel's chat. Phoenix's part (platform/linux/chat_page.cpp,
// test/chat_page_test.cpp) says which channels chat panes show (chatChannels) and draws the slot "chat:<channel id>".
// Run: node runtime/test/chatpages_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const PLUGIN = { ts: `
    import definePlugin from "@utils/types";
    import { addChatPage, chatPagesSupported, removeChatPage } from "@api/ChatPages";
    import { ChannelStore, useState } from "@webpack/common";
    const h = (globalThis as any).__cinder.h;
    export { addChatPage, chatPagesSupported, removeChatPage };
    export const state = { asked: [] as string[], page: true, word: "closed", setN: (_: any) => { } };
    function Counted() { const [n, setN] = useState(0); state.setN = setN; return h("span", null, "times " + n); }
    export default definePlugin({
        name: "Example", description: "", authors: [],
        chatPage(channel) {
            state.asked.push(channel.id);
            return state.page && channel.name.startsWith("closed") ? h("div", { onClick() { state.word = "clicked"; } }, channel.name, " is ", state.word, h(Counted)) : null;
        },
    });` };

let clock = 1000, enabled = true, works = 3;
const slots = new Map(), wanted = [], errors = [];
const fakes = { now: () => clock, pluginEnabled: () => enabled, dataLoad: () => "{}",
    settingGet: (plugin, key) => key === "welcomeSeen" ? "true" : undefined,   // (its window would draw everything again and again)
    themeColor: name => name === "text-default" || name === "--text-default" ? 0xddddddff : null,
    log: (level, line) => { if (/chat page/.test(line)) errors.push(line); },
    uiSet: (name, json) => { slots.set(name, json); } };
const C = bootCinder({ ...fakes, chatPages: on => { if (on !== undefined) wanted.push(on); return works; } }, { allowErrors: /chat page/ });
const { default: Plugin, addChatPage, chatPagesSupported, removeChatPage, state } = await bundle(PLUGIN, { imports: BOOT_IMPORTS });
const pass = (ms, on = C) => { for (const end = clock + ms; clock < end;) { clock += 10; on.tick(); } };
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const text = id => { const j = slots.get(`chat:${id}`); return j ? [...j.matchAll(/"s":"([^"]*)"/g)].map(m => m[1]).join("") : j; };
const channels = [{ id: "20", type: 0, name: "closed-cellar" }, { id: "30", type: 0, name: "open-hall" }, { id: "40", type: 0, name: "closed-attic" }];
flux("READY", { user: { id: "1", username: "alice" }, session_id: "s", guilds: [{ id: "g", name: "g", channels }] });

check("no plugin has pages: Phoenix isn't told to ask", [wanted, chatPagesSupported()], [[], true]);
C.sync();
ok("the plugin is on", Plugin.started);
check("one has now: it is", wanted, [true]);
C.chatChannels("20");
check("the page is there when the question is answered", text("20"), "closed-cellar is closedtimes 0");
check("... with a text colour of its own, for the parts without one", JSON.parse(slots.get("chat:20")).st.color, 0xddddddff);
C.chatChannels("30,20");
check("a channel whose chat stays gets nothing", [text("30"), text("20")], [undefined, "closed-cellar is closedtimes 0"]);
slots.clear();
state.asked.length = 0;
pass(3000);
ok("drawn again and again while it shows, sent on only when it changed", state.asked.length >= 4 && !slots.size, `${state.asked.length} ${slots.size}`);
flux("CHANNEL_UPDATE", { ...channels[0], guild_id: "g", name: "closed-vault" });
pass(260);
check("another name: within 250 ms", text("20"), "closed-vault is closedtimes 0");
state.setN(3);
pass(260);
check("a state inside it", text("20"), "closed-vault is closedtimes 3");
C.uiClick(JSON.parse(slots.get("chat:20")).click, 0);
pass(260);
check("a click in it", text("20"), "closed-vault is clickedtimes 3");
flux("CHANNEL_UPDATE", { ...channels[1], guild_id: "g", name: "closed-hall" });
pass(260);
check("a channel gets a page while it is open", text("30"), "closed-hall is clickedtimes 0");
flux("CHANNEL_UPDATE", { ...channels[1], guild_id: "g" });
pass(260);
check("... and has its chat again", slots.get("chat:30"), "");
C.chatChannels("40");
check("a channel that no pane shows any more", [slots.get("chat:20"), text("40")], ["", "closed-attic is clickedtimes 0"]);
state.asked.length = 0;
C.chatChannels("999");
check("one that Cinder doesn't know", [slots.has("chat:999"), state.asked], [false, []]);

// ---- several plugins with pages -------------------------------------------------------------
addChatPage("second", channel => channel.id === "30" ? C.h("div", null, "the second one's") : C.h("div", null, "never"));
C.chatChannels("20,30");
check("the first with a page has the place, the next one gets what it leaves", [text("20"), text("30")], ["closed-vault is clickedtimes 0", "the second one's"]);
addChatPage("second", () => { throw new Error("no"); });
C.chatChannels("30");
check("a page that throws: the chat stays, the log says whose", [slots.get("chat:30"), errors.length > 0], ["", true]);
removeChatPage("second");
check("one is gone, the other still has pages", wanted, [true]);

C.chatChannels("20");
enabled = false;
C.sync();
check("the plugin is turned off while its page is up: the chat comes back", [slots.get("chat:20"), wanted], ["", [true, false]]);
enabled = true;
C.sync();
C.chatChannels("20");
check("and on again", [text("20"), wanted], ["closed-vault is clickedtimes 0", [true, false, true]]);
C.beginUser();
addChatPage("mine", channel => channel.id === "30" ? C.h("div", null, "of a file") : null);
C.definePlugin({ name: "Mine", authors: [] });
C.endUser();
C.chatChannels("30");
const before = text("30");
C.removeUsers(`["Mine"]`);
pass(260);
check("the file of a user's plugin is deleted: its page goes too", [before, slots.get("chat:30")], ["of a file", ""]);
check("chats and forums have a place", [chatPagesSupported(), chatPagesSupported({ type: 0 }), chatPagesSupported({ type: 15 })], [true, true, true]);
works = 1;
check("the forum's isn't found in this Discord", [chatPagesSupported(), chatPagesSupported({ type: 0 }), chatPagesSupported({ type: 15 }), chatPagesSupported({ type: 16 })], [true, true, false, false]);
works = 0;
check("building one failed in Discord: a plugin that asks hears it", [chatPagesSupported(), chatPagesSupported({ type: 15 })], [false, false]);

// ---- a host without it (Windows, macOS) ------------------------------------------------------
const quiet = [];
const Other = bootCinder({ ...fakes, log: (level, line) => quiet.push(line), hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }) }, { without: ["chatPages"] });
const there = await bundle(PLUGIN, { imports: BOOT_IMPORTS });
slots.clear();
Other.sync();
Other.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "alice" }, session_id: "s", guilds: [{ id: "g", name: "g", channels }] } }));
Other.chatChannels("20");
pass(1100, Other);
check("no pages, and a plugin hears so", [there.chatPagesSupported(), slots.has("chat:20"), there.state.asked], [false, false, []]);
check("a plugin whose field it is says so on its page", Other.host.notes(there.default), ["Not available on this platform: a page in place of a channel’s chat"]);
check("nothing in the log about it", quiet.filter(l => /chatPages|chat page/i.test(l)), []);
done();
