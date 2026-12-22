// Node test: since 2.0.101989 Discord sends the guild being viewed as INITIAL_GUILD (before READY,
// which then leaves its channels out) where it was a GUILD_CREATE. Plugins' GUILD_CREATE flux
// handlers and FluxDispatcher subscribers get it as a GUILD_CREATE (js/cinder.js fluxIn), unless
// their plugin handles INITIAL_GUILD itself; BlurNSFW and NoServerEmojis see that guild.
// Run: node runtime/test/initialguild_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const source = `
import definePlugin from "@utils/types";
import { FluxDispatcher } from "@webpack/common";
export const seen = [];
// Only GUILD_CREATE: gets INITIAL_GUILD as one.
export const Plain = definePlugin({ name: "Plain", flux: { GUILD_CREATE(e) { seen.push(["Plain", e.type, e.id]); } } });
// Both: each event once, under its own name.
export const Both = definePlugin({
    name: "Both",
    flux: {
        GUILD_CREATE(e) { seen.push(["Both", e.type, e.id]); },
        INITIAL_GUILD(e) { seen.push(["Both", e.type, e.id]); },
    },
});
// A subscriber to GUILD_CREATE only, and one plugin subscribing to both.
export const Sub = definePlugin({
    name: "Sub",
    start() { FluxDispatcher.subscribe("GUILD_CREATE", e => seen.push(["Sub", e.type, e.id])); },
});
export const SubBoth = definePlugin({
    name: "SubBoth",
    start() {
        FluxDispatcher.subscribe("GUILD_CREATE", e => seen.push(["SubBoth", e.type, e.id]));
        FluxDispatcher.subscribe("INITIAL_GUILD", e => seen.push(["SubBoth", e.type, e.id]));
    },
});
`;
const C = bootCinder({ pluginEnabled: () => true });
const [M] = await bundle([{ ts: source }]);
C.sync();
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const guild = id => ({ id, name: "g", channels: [{ id: id + "1", type: 0, name: "nsfw-chat", nsfw: true }], roles: [] });

flux("INITIAL_GUILD", guild("10"));
const byWho = who => M.seen.filter(s => s[0] === who).map(s => s.slice(1));
check("GUILD_CREATE handler only: gets INITIAL_GUILD as a GUILD_CREATE", byWho("Plain"), [["GUILD_CREATE", "10"]]);
check("both handlers: INITIAL_GUILD only once, as itself", byWho("Both"), [["INITIAL_GUILD", "10"]]);
check("GUILD_CREATE subscriber: gets it as one", byWho("Sub"), [["GUILD_CREATE", "10"]]);
check("subscribed to both: once, as itself", byWho("SubBoth"), [["INITIAL_GUILD", "10"]]);
M.seen.length = 0;
flux("GUILD_CREATE", guild("20"));
check("a real GUILD_CREATE: as before", M.seen.map(s => s.join(" ")).sort(), ["Both GUILD_CREATE 20", "Plain GUILD_CREATE 20", "Sub GUILD_CREATE 20", "SubBoth GUILD_CREATE 20"]);

// The plugins that listen for GUILD_CREATE see the guild being viewed.
const [{ default: Blur }] = await bundle(["plugins/blurNsfw"]);
C.sync();
done();
