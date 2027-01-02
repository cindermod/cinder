// Node test: on Windows the window's title says when a page without a chat is open (core/page_title.cpp):
// SelectedChannelStore / SelectedGuildStore must not stay on the channel before. The titles are Phoenix's own
// (2.0.102170, seen live), with other names.
// Run: node test/page_title_test.mjs (needs tools/npm install).
import { bootCinder, bundle, done, ok } from "./harness.mjs";

let now = Date.now();
Date.now = () => now;
const C = bootCinder({ now: () => now, pluginEnabled: () => true });
const { SelectedChannelStore: SC, SelectedGuildStore: SG } = await bundle("@webpack/common");
const send = (op, d) => { for (const f of C.gatewayInterceptors.get(C.sendKey(String(op))) ?? []) f(d); };
const selects = [];
const dispatch = C.dispatchFlux;
C.dispatchFlux = (type, d) => { if (type === "CHANNEL_SELECT") selects.push(d.channelId); return dispatch?.(type, d); };

const title = t => { now += 1000; C.pageTitle?.(t); };
const pane = id => { now += 1000; C.paneChannel(id); };
const is = (name, channel, guild) => ok(name, SC.getChannelId() === channel && SG.getGuildId() === guild, `${SC.getChannelId()} ${SG.getGuildId()}`);

C.storeFeed("GUILD_CREATE", { id: "1", name: "forge", channels: [
    { id: "10", type: 0, name: "general" }, { id: "11", type: 15, name: "forum" }, { id: "12", type: 0, name: "gate" },
    { id: "13", type: 0, name: "twin" }, { id: "14", type: 0, name: "twin" }],
threads: [{ id: "15", type: 11, name: "post", parent_id: "11", guild_id: "1" }] });
C.storeFeed("GUILD_CREATE", { id: "2", name: "a | b", channels: [{ id: "20", type: 0, name: "general" }] });
C.storeFeed("CHANNEL_CREATE", { id: "30", type: 1, recipients: [{ id: "7", username: "alice", global_name: "Alice" }] });
C.storeFeed("CHANNEL_CREATE", { id: "31", type: 3, name: null, recipients: [{ id: "7", username: "alice", global_name: "Alice" }, { id: "8", username: "bob" }] });
C.storeFeed("CHANNEL_CREATE", { id: "32", type: 3, name: "Friends of tea", recipients: [{ id: "8", username: "bob" }] });

title("#general | forge - Discord"); pane("10");
is("a channel", "10", "1");
title("Friends - Discord");
is("Friends: no channel and no server", undefined, undefined);
send(37, { subscriptions: { "1": { channels: { "10": [[0, 99]] } } } });
is("traffic doesn't bring the channel back", undefined, undefined);
pane("10");
is("back in the same channel, by its pane", "10", "1");
title("Shop - Discord");
title("#general | forge - Discord");
is("back in the same channel, by the title alone", "10", "1");
title("Discord");
is("a page without a name", undefined, undefined);
title("#forum | forge - Discord");
is("a forum, which has no chat", "11", "1");
pane("15");
is("a post opened beside it: the forum stays the open channel", "11", "1");
ok("... and the post is the chat in use", SC.getShownChannelIds()[0] === "15", JSON.stringify(SC.getShownChannelIds()));
title("(2) #forum | forge - Discord");
is("a count before the title changes nothing", "11", "1");
C.pageTitle('"post" | forge - Discord');
is("the post in full view", "15", "1");
title("#gate | forge - Discord");
is("a channel that asks for your age first has no chat either", "12", "1");
title("#general | a | b - Discord");
is("a server's name with a line in it", "20", "2");
title("#twin | forge - Discord");
is("two channels with the name: the pane says which", "20", "2");
pane("14");
is("... this one", "14", "1");

pane("30"); title("@Alice - Discord");
is("a DM", "30", undefined);
title("Quests - Discord");
title("@Alice - Discord");
is("the DM again", "30", undefined);
pane("31"); title("Alice, bob - Discord");
is("a group DM without a name is a channel", "31", undefined);
pane("32"); title("Friends of tea - Discord");
is("one with a name as well", "32", undefined);
title("Friends - Discord");
is("Friends after it", undefined, undefined);
pane("31"); now += 100; C.pageTitle?.("Tea - Discord");
is("a title that comes with a new pane doesn't undo it", "31", undefined);
title("Something else");
is("a title that isn't Phoenix's is ignored", "31", undefined);

// A thread beside its channel (the title keeps naming the channel). The core reports the pane in use, here one and then the
// other, as somebody moves between them (ui/chat_panes.h).
C.storeFeed("THREAD_CREATE", { id: "16", type: 11, name: "side", parent_id: "10", guild_id: "1" });
title("#general | forge - Discord"); pane("10");
let draws = 0;
const schedule = C.uiSchedule;
C.uiSchedule = (...a) => { draws++; return schedule?.(...a); };
selects.length = 0;
for (let i = 0; i < 50; i++) { pane("16"); pane("10"); }
pane("16");
is("a thread beside its channel: the channel stays the open one", "10", "1");
ok("... without a CHANNEL_SELECT", selects.length === 0, JSON.stringify(selects));
ok("... and with one redraw for each change", draws === 101, draws);
C.uiSchedule = schedule;
ok("the thread is the chat in use", JSON.stringify(SC.getShownChannelIds()) === '["16","10"]', JSON.stringify(SC.getShownChannelIds()));
pane("10");
ok("... and then the channel", SC.getShownChannelIds()[0] === "10", JSON.stringify(SC.getShownChannelIds()));
pane("16"); now += 50; C.pageTitle('"side" | forge - Discord');
is("the thread in full view, its title just after its pane", "16", "1");
title("#general | forge - Discord");
is("beside its channel again", "10", "1");
ok("one CHANNEL_SELECT each", JSON.stringify(selects) === '["16","10"]', JSON.stringify(selects));
now += 50; C.pageTitle("side, as another language may write it | forge - Discord"); pane("16");
is("the thread in full view with a title that fits nothing: its pane says it", "16", "1");
title("#general | forge - Discord"); pane("10"); selects.length = 2;
C.storeFeed("CHANNEL_CREATE", { id: "17", type: 0, name: "other", guild_id: "1" });
C.paneChannel("17", true);
is("a pane that is only pointed at doesn't open its channel", "10", "1");
ok("... but its buttons are meant, without a CHANNEL_SELECT", SC.getShownChannelIds()[0] === "17" && selects.length === 2, JSON.stringify(SC.getShownChannelIds()));
pane("17");
is("a click there does", "17", "1");
title("Friends - Discord"); pane("16"); now += 50; C.pageTitle("#general | forge - Discord");
is("its pane before the title that says it is beside", "10", "1");

// The title comes before the new pane when the last one is a while ago.
const shown = () => JSON.stringify(SC.getShownChannelIds());
title("#general | forge - Discord"); pane("10"); pane("16"); title("#other | forge - Discord");
ok("another channel: the thread beside the one before is gone", shown() === '["17"]', shown());
pane("17");
ok("... and its pane changes nothing", shown() === '["17"]', shown());
title("#general | forge - Discord"); pane("10"); pane("16"); title("Friends - Discord");
ok("a page without a channel: gone as well", shown() === "[]", shown());

// A chat beside it that is no thread of it stays while the title still means the open channel.
title("#general | forge - Discord"); pane("10"); C.paneChannel("17", true); C.paneChannel("10", true);
const both = () => JSON.stringify(SC.getShownChannelIds().toSorted());
ok("two channels side by side", both() === '["10","17"]', both());
title("(3) #general | forge - Discord");
ok("... a count in the title changes nothing", both() === '["10","17"]', both());
title("#lounge | forge - Discord");
C.storeFeed("CHANNEL_UPDATE", { id: "10", type: 0, name: "lounge", guild_id: "1" });
ok("... nor a new name, the title first", both() === '["10","17"]', both());
C.storeFeed("CHANNEL_UPDATE", { id: "10", type: 0, name: "general", guild_id: "1" });
title("#general | forge - Discord");
ok("... nor the title last", both() === '["10","17"]', both());
title("#gate | forge - Discord"); pane("12");
ok("another channel opens: it is off the list", both() === '["12"]', both());
C.paneChannel("17", true);
ok("... and back as soon as its pane is pointed at", both() === '["12","17"]', both());

title("#gate | forge - Discord"); pane("12");
selects.length = 0;
title("#general | forge - Discord"); pane("10"); title("Friends - Discord"); title("Servers - Discord"); title("#general | forge - Discord"); pane("10");
ok("one CHANNEL_SELECT for each change, null for pages", JSON.stringify(selects) === '["10",null,"10"]', JSON.stringify(selects));

// Where Phoenix's own record is known (Linux), it leads.
C.openChannel("10"); title("Friends - Discord");
is("with Phoenix's record the title is not used", "10", "1");
done();
