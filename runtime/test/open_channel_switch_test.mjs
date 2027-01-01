// Node test: the open channel over an account switch. The new account's chat pane can be drawn before its READY, and it says
// its channel once (ui/chat_panes.h). READY forgets what was known through the old account, and the pane is asked again.
// Run: node runtime/test/open_channel_switch_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

// Discord's side: which channel the pane on the screen has, what it said last, and whether it is to say it again.
let pane = null, said = null, again = false, asked = 0;
const C = bootCinder({ now: () => 1000, pluginEnabled: () => true, channelAgain() { again = true; asked++; } });
const [S, { FluxDispatcher }] = await bundle(["cinder/stores", "@webpack/common"]);
const draw = (id = pane) => {
    pane = id;
    if (pane === null || (pane === said && !again)) return;
    again = false;
    C.paneChannel(said = pane);
};
const selects = [];
FluxDispatcher.subscribe("CHANNEL_SELECT", e => selects.push([e.channelId, e.guildId]));
const open = () => [S.SelectedChannelStore.getChannelId() ?? null, S.SelectedGuildStore.getGuildId() ?? null, S.shownChannelId() ?? null];
const flux = (t, d) => { C.flux(t, JSON.stringify({ op: 0, t, d })); draw(); };
const guild = (id, ...channels) => ({ id, name: `server ${id}`, roles: [], channels: channels.map(c => ({ id: c, type: 0, name: "general", guild_id: id })) });
const ready = (user, guilds, more) => flux("READY", { user: { id: user, username: `user ${user}` }, session_id: `s${user}`, users: [], guilds, private_channels: [], relationships: [], ...more });

const first = () => ready("1", [guild("10", "11"), guild("30", "31")]);
const second = more => ready("2", [guild("20", "21"), guild("30", "31")], more);
draw("11");
first();
check("the first account's channel", open(), ["11", "10", "11"]);
first();
check("a reconnect asks nothing", [asked, open()], [0, ["11", "10", "11"]]);

selects.length = 0;
draw("21");
second();
check("the new account's channel, drawn before its READY", open(), ["21", "20", "21"]);
check("... and plugins hear of it, with its server", selects.at(-1), ["21", "20"]);
const before = asked;
flux("READY_SUPPLEMENTAL", { guilds: [] });
check("once it has said it, it isn't asked again", asked, before);

// The old account's pane is still the one that is drawn.
first();
check("its channel doesn't count: the new account doesn't have it", open(), [null, null, null]);
draw("31");
check("... until its own pane comes", open(), ["31", "30", "31"]);
second();
check("a channel that both have", open(), ["31", "30", "31"]);

// A DM of the new account: READY doesn't have it yet.
draw("52");
first();
check("a DM that isn't known yet", open()[0], null);
flux("READY_SUPPLEMENTAL", { guilds: [], lazy_private_channels: [{ id: "52", type: 1, recipient_ids: [] }] });
check("... is there with the DMs", open(), ["52", null, "52"]);

// Nothing with a chat is open: nobody answers.
draw(null);
pane = null;
second();
flux("READY_SUPPLEMENTAL", { guilds: [] });
check("Friends: no channel", open(), [null, null, null]);
draw("21");
check("... and then one is opened", open(), ["21", "20", "21"]);

done();
