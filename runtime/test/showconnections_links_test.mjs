// Open connections from the actual message menu. Both plugins, but no real links or clipboard.
import { bootCinder, bundle, check, done } from "./harness.mjs";

const settings = new Map(), disabled = new Set(), opened = [], copied = [], toasts = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: name => !disabled.has(name),
    settingGet: (p, k) => settings.get(p + "." + k), settingSet: (p, k, v) => settings.set(p + "." + k, v),
    openUrl: url => { opened.push(url); return true; }, copy: text => { copied.push(text); return true; },
    toast: text => { toasts.push(text); return true; },
});
const [, { default: app }] = await bundle(["plugins/showConnections", "plugins/openInApp"]);
C.sync();
C.flux("READY", JSON.stringify({ d: { user: { id: "1", username: "test" }, guilds: [] } }));
const accounts = [
    { type: "spotify", name: "Music", id: "my name" },
    { type: "steam", name: "Games", id: "123" },
    { type: "github", name: "dev", id: "4" },
    { type: "battlenet", name: "Player", id: "5" },
];
C.http("res:GET /users/:id/profile", "/users/8/profile", 200, JSON.stringify({ user: { id: "8" }, connected_accounts: accounts }));
const message = JSON.stringify({ id: "5", channel_id: "7", content: "", author: { id: "8" } });
const menu = () => JSON.parse(C.messageMenu("ShowConnections", message) || "null")?.add ?? [];
const click = name => C.menuAction("ShowConnections", menu().find(i => i.label.startsWith("Connections: " + name + ":")).id);
const spotify = "https://open.spotify.com/user/my%20name", steam = "https://steamcommunity.com/profiles/123";
const verify = (what, music, games, n) => {
    opened.length = copied.length = toasts.length = 0;
    click("Spotify");
    click("Steam");
    click("GitHub");
    click("Battle.net");
    check(what + " destinations", opened, [music, games, "https://github.com/dev"]);
    check(what + " app notices", toasts.filter(s => s === "Opened link in native app").length, n);
    check(what + " copy only", copied, ["Player"]);
};
const nativeSpotify = "spotify://user/my%20name", nativeSteam = "steam://openurl/" + steam;
verify("both on", nativeSpotify, nativeSteam, 2);
app.settings.store.spotify = false;
verify("Spotify off", spotify, nativeSteam, 1);
app.settings.store.steam = false;
verify("both services off", spotify, steam, 0);
app.settings.store.spotify = true;
verify("Steam off", nativeSpotify, steam, 1);
app.settings.store.steam = true;
disabled.add("OpenInApp");
C.sync();
verify("OpenInApp off", spotify, steam, 0);
disabled.delete("OpenInApp");
C.sync();
verify("OpenInApp back on", nativeSpotify, nativeSteam, 2);
opened.length = 0;
globalThis.open(spotify);
check("a plain open still skips the hook", opened, [spotify]);
disabled.add("ShowConnections");
C.sync();
check("ShowConnections off", menu(), []);
check("plain links from Discord still use OpenInApp", C.openLink(steam), nativeSteam);
done();
