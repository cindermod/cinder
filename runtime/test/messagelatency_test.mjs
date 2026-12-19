// Node test: MessageLatency. As Vencord's, a message whose id is at least the threshold later than
// its nonce gets the signal-bars icon with Vencord's tooltip sentence; on Cinder the icon goes after
// the header time (a message decoration) and the sentence into the time's tooltip (after U+001E).
// Icons in text have one colour: the icon's is Vencord's first bar's, and the bars Vencord greys out
// are drawn faded. Below the threshold, bots, messages without a nonce and (ignoreSelf) your own
// get nothing. Where the icon can't be drawn (iconMarker gives ""), its short text is shown instead.
// Run: node runtime/test/messagelatency_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const icons = [];
let iconsOn = true;
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    // The marker names the icon: its colour and size, and the markup is kept for the checks.
    iconMarker: (path, svg, rgba, size) => { if (!iconsOn) return ""; icons.push(svg); return `[icon ${rgba.toString(16)} ${size}]`; },
});
const { default: Plugin } = await bundle("plugins/messageLatency/index.tsx");
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, users: [] } }));
C.sync();
check("the plugin runs", Plugin.started, true);

const EPOCH = 1420070400000n;
const snowflake = ms => String((BigInt(ms) - EPOCH) << 22n);
const T = 1_700_000_000_000;
const msg = (delayMs, extra = {}) => ({
    id: snowflake(T + delayMs), nonce: snowflake(T), channel_id: "10", author: { id: "2", username: "alice" }, content: "hi", ...extra,
});
const decoration = m => { icons.length = 0; return C.messageDecoration(JSON.stringify(m)); };
const text = s => s.split("\x1e")[0], tip = s => s.split("\x1e")[1];

const COLOR = { warning: "f0b232ff", danger: "da373cff", positive: "23a55aff", muted: "949ba4ff" };
// The opacity of each bar in the last icon's markup (1 when not faded).
const bars = () => [...(icons.at(-1) ?? "").matchAll(/<path([^>]*)>/g)].map(m => +(/opacity="([\d.]+)"/.exec(m[1])?.[1] ?? 1));

check("3 s late: warning icon, Vencord's sentence in the time's tooltip",
    decoration(msg(3000)), `[icon ${COLOR.warning} 12]\x1eThis message was sent with a delay of 3 seconds.`);
check("warning: two lit bars, the third faded", bars(), [1, 1, 0.3]);
check("the icon is drawn in one colour (fills are only shapes)", /fill="#000"/.test(icons.at(-1)) && !/var\(/.test(icons.at(-1)), true);
check("the icon has Vencord's 16x16 view box", /viewBox="0 0 16 16"/.test(icons.at(-1)), true);

check("twice the threshold: danger, one lit bar",
    [decoration(msg(5000)), bars()], [`[icon ${COLOR.danger} 12]\x1eThis message was sent with a delay of 5 seconds.`, [1, 0.3, 0.3]]);
check("over 2 minutes: muted, all bars",
    [decoration(msg(3 * 60 * 1000 + 4000)), bars()], [`[icon ${COLOR.muted} 12]\x1eThis message was sent with a delay of 3 minutes and 4 seconds.`, [1, 1, 1]]);
check("clock ahead: muted, Vencord's sentence",
    [decoration(msg(-4000)), bars()], [`[icon ${COLOR.muted} 12]\x1eThis user's clock is 4 seconds ahead.`, [1, 1, 1]]);
check("old Android client: positive, two lit bars",
    [decoration(msg(-1471228928)), bars()], [`[icon ${COLOR.positive} 12]\x1eUser is suspected to be on an old Discord Android client`, [1, 1, 0.3]]);

check("below the threshold: nothing", decoration(msg(1000)), "");
check("no nonce: nothing", decoration(msg(5000, { nonce: undefined })), "");
check("a nonce that is not a snowflake: nothing", decoration(msg(5000, { nonce: "abc" })), "");
check("bots: nothing", decoration(msg(5000, { author: { id: "3", username: "robot", bot: true } })), "");
check("your own: shown unless ignoreSelf", decoration(msg(5000, { author: { id: "1", username: "me" } })).startsWith("[icon"), true);
Plugin.settings.store.ignoreSelf = true;
check("ignoreSelf: your own get nothing", decoration(msg(5000, { author: { id: "1", username: "me" } })), "");
Plugin.settings.store.ignoreSelf = false;

Plugin.settings.store.showMillis = true;
check("showMillis: milliseconds in the sentence", tip(decoration(msg(3250))), "This message was sent with a delay of 3 seconds and 250 milliseconds.");
Plugin.settings.store.showMillis = false;
Plugin.settings.store.latency = 10;
check("the threshold setting", [decoration(msg(5000)), text(decoration(msg(12000)))], ["", `[icon ${COLOR.warning} 12]`]);
Plugin.settings.store.latency = 2;
Plugin.settings.store.detectDiscordKotlin = false;
check("detectDiscordKotlin off: the old client's delay is not flagged", decoration(msg(-1471228928)), "");

// No icons in text (or every slot used): the short text, and the sentence still in the tooltip.
iconsOn = false;
Plugin.settings.store.detectDiscordKotlin = true;
check("no icon: the delay as text, the sentence in the tooltip",
    decoration(msg(3000)), "delay of 3 seconds\x1eThis message was sent with a delay of 3 seconds.");
check("no icon: clock ahead and old Android client as text",
    [text(decoration(msg(-4000))), text(decoration(msg(-1471228928)))], ["clock 4 seconds ahead", "old Discord Android client"]);
check("no icon: below the threshold still nothing", decoration(msg(1000)), "");
check("no icon: an aria-hidden icon shows nothing, others their aria-label",
    [C.iconOf({ type: "svg", props: { "aria-label": "x", "aria-hidden": "true" } }), C.iconOf({ type: "svg", props: { "aria-label": "Desktop", "aria-hidden": false } })], ["", "Desktop"]);
iconsOn = true;

done();
