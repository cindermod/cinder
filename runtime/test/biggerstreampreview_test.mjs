// Feed synthetic voice states and hold a preview response until the context changes.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const requests = [], opened = [], browser = [];
let enabled = true, held = false;
const C = bootCinder({
    pluginEnabled: () => enabled, now: () => 1000, changesHeld: () => held,
    settingGet: (_, key) => key === "welcomeSeen" ? "true" : undefined,
    rest: (id, method, url) => { requests.push({ id, method, path: decodeURIComponent(url.split("?")[0]) }); return true; },
    modalOpen: key => { opened.push(key); return true; },
    openUrl: url => { browser.push(url); return true; },
    uiSet: () => {}, imageMarker: () => "image",
});
const { default: plugin } = await bundle("plugins/biggerStreamPreview/index.tsx", { imports: BOOT_IMPORTS });
C.sync();
ok("BiggerStreamPreview started", plugin.started);
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const ready = id => flux("READY", { user: { id }, guilds: [{ id: "10", name: "test", channels: [{ id: "101", type: 2 }] }] });
const voice = (user_id, self_stream = true, guild_id = "10", channel_id = "101") =>
    flux("VOICE_STATE_UPDATE", { user_id, guild_id, channel_id, session_id: "s" + user_id, self_stream });
const menu = id => JSON.parse(C.navMenu("user-context", id, ""));
const click = rows => { for (const row of rows) C.menuAction(row.plugin, "user-context|" + row.id); };
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const answer = async (before = () => {}, body = { url: "https://example.com/preview.png" }) => {
    const req = requests.shift();
    before();
    C.restDone(req.id, 200, JSON.stringify(body), "");
    await settle();
    return opened.splice(0).length;
};
ready("1");
check("no row when not streaming", menu("2"), []);
voice("2");
check("the streamer has a preview row", menu("2").map(r => r.label), ["View Stream Preview"]);
click(menu("2"));
check("the request identifies the selected stream", requests.map(r => [r.method, r.path]), [["GET", "/streams/guild:10:101:2/preview"]]);
check("account changes discard a preview", await answer(() => ready("3")), 0);
voice("2");
click(menu("2"));
check("a stream that ended in the meantime", await answer(() => voice("2", false)), 0);
voice("2");
click(menu("2"));
check("a plugin restart must not reopen an old preview", await answer(() => {
    enabled = false; C.sync();
    enabled = true; C.sync();
}), 0);
click(menu("2"));
check("a temporary account overlap", await answer(() => {
    held = true; C.accountsChanged();
    held = false; C.accountsChanged();
}), 0);
click(menu("2"));
check("end followed by a new stream in the same channel", await answer(() => {
    voice("2", false);
    voice("2");
}), 0);
click(menu("2"));
check("a batched removal followed by a new stream", await answer(() => {
    flux("PASSIVE_UPDATE_V2", { guild_id: "10", removed_voice_states: ["2"] });
    voice("2");
}), 0);
click(menu("2"));
check("a different voice session", await answer(() => {
    flux("VOICE_STATE_UPDATE", { user_id: "2", guild_id: "10", channel_id: "101", session_id: "other", self_stream: true });
}), 0);
const previous = menu("2");
voice("2", false);
click(previous);
check("an ended stream is not requested", requests.length, 0);
voice("2");
click(menu("2"));
check("an empty response shows nothing", await answer(undefined, {}), 0);
click(menu("2"));
voice("4", true, null, "44");
click(menu("4"));
check("guild followed by call", requests.map(r => r.path), ["/streams/guild:10:101:2/preview", "/streams/call:44:4/preview"]);
check("the earlier request does not replace the new choice", await answer(), 0);
check("the current preview opens once", await answer(), 1);
click(menu("2"));
check("staying live through a mute change still shows the picture", await answer(() => {
    flux("VOICE_STATE_UPDATE", { user_id: "2", guild_id: "10", channel_id: "101", session_id: "s2", self_stream: true, self_mute: true });
}), 1);
check("no automatic browser navigation", browser, []);
done();
