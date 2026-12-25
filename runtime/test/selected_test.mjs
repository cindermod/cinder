// Node test: SelectedChannelStore / SelectedGuildStore when the chat pane reports its channel before
// READY (Phoenix draws its cached channel first, so the channel's guild isn't known yet), and when
// Phoenix's own record of the open channel is known.
// Run: node test/selected_test.mjs (needs tools/npm install).
import { bootCinder, bundle, done, ok } from "./harness.mjs";

const C = bootCinder({ now: () => 1000, pluginEnabled: () => true });
const common = await bundle("@webpack/common");
const { SelectedChannelStore: SC, SelectedGuildStore: SG } = common;
const send = (op, d) => { for (const f of C.gatewayInterceptors.get(C.sendKey(String(op))) ?? []) f(d); };

// CHANNEL_SELECTs dispatched, as plugins see them.
const selects = [];
const dispatch = C.dispatchFlux;
C.dispatchFlux = (type, d) => { if (type === "CHANNEL_SELECT") selects.push(d.channelId); return dispatch?.(type, d); };

// Phoenix's message fetch has already moved the selection to 100 (traffic before the pane reports),
// then the pane reports a cached guild channel before anything is known about it.
C.setSelected("100");
C.paneChannel("100");
ok("first pane report: a CHANNEL_SELECT even though traffic got there first", JSON.stringify(selects) === '["100"]', JSON.stringify(selects));
ok("pane: channel is selected", SC.getChannelId() === "100", SC.getChannelId());
ok("pane before READY: no guild yet", SG.getGuildId() === undefined, SG.getGuildId());

// Phoenix subscribes to the guild it shows (op 37): names the guild without moving the channel.
send(37, { subscriptions: { "500": { channels: { "100": [[0, 99]] } } } });
ok("op 37 for the open channel: guild filled in", SG.getGuildId() === "500", SG.getGuildId());
ok("op 37: channel unchanged", SC.getChannelId() === "100", SC.getChannelId());
C.paneChannel("100");
ok("the same channel reported again: no second CHANNEL_SELECT", selects.length === 1, JSON.stringify(selects));

// A subscription for another channel never moves the selection once the pane has reported.
send(37, { subscriptions: { "600": { channels: { "200": [[0, 99]] } } } });
ok("op 37 for another channel: selection kept", SC.getChannelId() === "100" && SG.getGuildId() === "500", `${SC.getChannelId()} ${SG.getGuildId()}`);

// Switching to a channel the stores know: the guild comes from the channel.
C.storeFeed("GUILD_CREATE", { id: "700", name: "g", channels: [{ id: "300", type: 0, name: "c" }] });
C.paneChannel("300");
ok("pane on a known channel: guild from the channel", SG.getGuildId() === "700", SG.getGuildId());

// A channel the stores learn about after the pane reported it (READY after the cached draw).
C.paneChannel("400");
ok("pane on an unknown channel: no guild yet", SG.getGuildId() === undefined, SG.getGuildId());
C.storeFeed("GUILD_CREATE", { id: "800", name: "h", channels: [{ id: "400", type: 0, name: "d" }] });
ok("READY/GUILD_CREATE later: guild derived", SG.getGuildId() === "800", SG.getGuildId());

// A DM has no guild.
C.storeFeed("CHANNEL_CREATE", { id: "900", type: 1, recipients: [] });
C.paneChannel("900");
ok("DM: no guild", SG.getGuildId() === undefined, SG.getGuildId());

// Phoenix's own record of what is open (Linux: platform/linux/open_channel.cpp) leads once it has said something.
const { DraftStore: DS } = common;
selects.length = 0;
C.storeFeed("GUILD_CREATE", { id: "1000", name: "f", channels: [{ id: "1001", type: 0, name: "t" }, { id: "1002", type: 15, name: "forum" }, { id: "1004", type: 0, name: "u" }] });
C.openChannel("1001");
C.paneChannel("1001");
ok("open: a text channel, one CHANNEL_SELECT for its record and its pane", SC.getChannelId() === "1001" && JSON.stringify(selects) === '["1001"]', JSON.stringify(selects));
C.openChannel("1002");
ok("a forum, which has no chat pane, is the open channel", SC.getChannelId() === "1002" && SG.getGuildId() === "1000", `${SC.getChannelId()} ${SG.getGuildId()}`);
C.paneChannel("1003");
ok("a post opened beside the forum: the forum stays the open channel", SC.getChannelId() === "1002", SC.getChannelId());
globalThis.__native.draftText = () => "hello";
ok("its messages and its message box are the ones on screen", JSON.stringify(SC.getShownChannelIds()) === '["1003","1002"]', JSON.stringify(SC.getShownChannelIds()));
ok("the message box is the post's", DS.getDraft("1003") === "hello" && DS.getDraft("1002") === "", `${DS.getDraft("1003")} ${DS.getDraft("1002")}`);
send(37, { subscriptions: { "1000": { channels: { "1001": [[0, 99]] } } } });
ok("traffic for another channel: the forum stays", SC.getChannelId() === "1002", SC.getChannelId());
C.openChannel("");
ok("Friends: no channel and no server", SC.getChannelId() === undefined && SG.getGuildId() === undefined, `${SC.getChannelId()} ${SG.getGuildId()}`);
C.openChannel("1001");
ok("back to the channel whose pane is still the last one drawn", SC.getChannelId() === "1001", SC.getChannelId());
ok("CHANNEL_SELECT for each, null for Friends", JSON.stringify(selects) === '["1001","1002",null,"1001"]', JSON.stringify(selects));

// A thread beside its channel: both panes report, in turns, each time they are drawn.
selects.length = 0;
C.openChannel("1004");
for (const id of ["1004", "1005", "1004", "1005", "1004"]) C.paneChannel(id);
ok("a thread beside the channel: the channel stays the open one, with one CHANNEL_SELECT", SC.getChannelId() === "1004" && JSON.stringify(selects) === '["1004"]', `${SC.getChannelId()} ${JSON.stringify(selects)}`);
ok("both are on screen, whichever was drawn last", JSON.stringify(SC.getShownChannelIds()) === '["1004","1005"]', JSON.stringify(SC.getShownChannelIds()));
const { MessageStore: MS } = common;
const say = (ch, n) => C.storeFeed("MESSAGE_CREATE", { id: String(5_000_000 + n), channel_id: ch, content: "x", author: { id: "7", username: "alice" } });
for (let n = 0; n < 150; n++) { say("1004", n); say("1005", n); }
C.paneChannel("1005"); C.paneChannel("1004");
ok("neither loses the older messages it shows", MS.getMessages("1004").length === 150 && MS.getMessages("1005").length === 150, `${MS.getMessages("1004").length} ${MS.getMessages("1005").length}`);
C.openChannel("1001"); C.paneChannel("1001");
ok("left, they keep the newest 100", MS.getMessages("1004").length === 100 && MS.getMessages("1005").length === 100, `${MS.getMessages("1004").length} ${MS.getMessages("1005").length}`);
ok("and aren't on screen any more", JSON.stringify(SC.getShownChannelIds()) === '["1001"]', JSON.stringify(SC.getShownChannelIds()));

done();
