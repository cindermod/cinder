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
is("a post opened beside it", "15", "1");
title("(2) #forum | forge - Discord");
is("a count before the title changes nothing", "15", "1");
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

selects.length = 0;
title("#general | forge - Discord"); pane("10"); title("Friends - Discord"); title("Servers - Discord"); title("#general | forge - Discord"); pane("10");
ok("one CHANNEL_SELECT for each change, null for pages", JSON.stringify(selects) === '["10",null,"10"]', JSON.stringify(selects));

// Where Phoenix's own record is known (Linux), it leads.
C.openChannel("10"); title("Friends - Discord");
is("with Phoenix's record the title is not used", "10", "1");
done();
