// Node test: VoiceChatDoubleClick and the onChannelClick hook it uses (js/cinder.js, asked by
// ui/channel_click.cpp for each click on a channel row). The native side runs in
// test/channelclick_native_test.cpp.
// Run: node runtime/test/vcdoubleclick_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const enabled = { VoiceChatDoubleClick: false };
const C = bootCinder({ pluginEnabled: n => enabled[n] ?? false, dataLoad: () => "{}", dataSave: () => {} }, { allowErrors: /onChannelClick/ });
const [{ default: Plugin }, { ChannelStore, SelectedChannelStore }] = await bundle(["plugins/vcDoubleClick/index.ts", "js/@webpack/common.js"]);

const [TEXT, VOICE, STAGE, OTHER] = ["11", "12", "13", "14"];
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
let now = 1000;
Date.now = () => now;
flux("READY", {
    user: { id: "1", username: "alice" }, session_id: "s", users: [], private_channels: [], relationships: [],
    read_state: { entries: [], partial: false }, sessions: [],
    guilds: [{ id: "10", name: "G", roles: [], channels: [[TEXT, 0], [VOICE, 2], [STAGE, 13], [OTHER, 2]].map(([id, type]) => ({ id, type, name: "c" + id, guild_id: "10" })) }],
});
C.sync();
check("the test's channels are known", [TEXT, VOICE, STAGE].map(id => ChannelStore.getChannel(id)?.type), [0, 2, 13]);

// true: the click does nothing.
const click = (id, clicks = 1) => C.channelClick(id, String(clicks));

check("named as Vencord's", Plugin.name, "VoiceChatDoubleClick");
check("off: Phoenix's click", [click(VOICE), click(VOICE)], [false, false]);
enabled.VoiceChatDoubleClick = true;
C.sync();
for (const [name, id] of [["voice", VOICE], ["stage", STAGE]]) {
    now += 5000;
    const first = click(id);
    now += 499;
    check(`${name}: the second click within 500 ms joins`, [first, click(id, 2)], [true, false]);
    now += 10;
    check(`${name}: then it starts over`, click(id, 3), true);
    now += 500;
    check(`${name}: too late is a first click again`, click(id), true);
    now += 100;
    check(`${name}: which the next one completes`, click(id), false);
}
now += 5000;
check("a click on another channel starts over", [click(VOICE), click(OTHER), click(VOICE), click(VOICE)], [true, true, true, false]);
now += 5000;
check("so does one on a text channel", [click(VOICE), click(TEXT), click(VOICE)], [true, false, true]);
now += 5000;
check("so does the keyboard", [click(VOICE), click(VOICE, 0), click(VOICE)], [true, false, true]);
now += 5000;
check("text channels open with one click", [click(TEXT), click(TEXT)], [false, false]);
check("the keyboard and screen readers join at once", [click(VOICE, 0), click(VOICE, 0)], [false, false]);
check("a channel Cinder doesn't know: Phoenix's click", click("99"), false);

flux("VOICE_STATE_UPDATE", { user_id: "1", channel_id: VOICE, guild_id: "10", session_id: "s" });
check("(in the voice channel now)", SelectedChannelStore.getVoiceChannelId(), VOICE);
now += 5000;
check("the channel you're in: one click", [click(VOICE), click(VOICE)], [false, false]);
check("another one still takes two", [click(OTHER), click(OTHER)], [true, false]);

// A click, another channel joined with the keyboard, a click: not a double click.
now += 5000;
const start = [click(VOICE), click(OTHER)];   // (VOICE is the current channel)
now += 5000;
const a = click(OTHER);
now += 110;
const b = click(STAGE, 0);
flux("VOICE_STATE_UPDATE", { user_id: "1", channel_id: STAGE, guild_id: "10", session_id: "s" });
now += 110;
check("joining another channel by keyboard in between", [start, a, b, click(OTHER)], [[false, true], true, false, true]);
now += 5000;
check("a click on the current channel in between", [click(OTHER), click(STAGE), click(OTHER)], [true, false, true]);

now += 5000;
check("a channel Cinder doesn't know yet in between", [click(OTHER), click("99", 0), click(OTHER)], [true, false, true]);

// The clock going back never joins by itself, and turning the plugin off forgets a first click.
now += 5000;
click(OTHER);
now -= 60000;
check("the clock went back: a first click", click(OTHER), true);
enabled.VoiceChatDoubleClick = false;
C.sync();
check("off again: Phoenix's click", click(OTHER), false);
enabled.VoiceChatDoubleClick = true;
C.sync();
check("on again: the old first click is forgotten", click(OTHER), true);

// The hook itself.
const real = Plugin.onChannelClick;
let seen;
Plugin.onChannelClick = (channel, event) => { seen = [channel.id, channel.guild_id, event.detail, event.button]; };
check("a plugin that doesn't prevent it", [click(TEXT, 2), seen], [false, [TEXT, "10", 2, 0]]);
Plugin.onChannelClick = () => { throw new Error("test"); };
check("a plugin that throws: Phoenix's click", click(VOICE), false);
Plugin.onChannelClick = real;
done();
