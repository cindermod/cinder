// Node test: IgnoreActivities on the presence Phoenix sends (IDENTIFY and op 3), through the real
// cinder.js, against Vencord's isActivityNotIgnored rules. Run: node runtime/test/ignoreactivities_test.mjs
// (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const toasts = [];
const slots = new Map();
let refused = false;
let enabled = true;
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => enabled,
    uiSet: (slot, tree) => slots.set(slot, tree),
    settingGet: (p, k) => stored.get(`${p}.${k}`),
    settingSet: (p, k, v) => !refused && stored.set(`${p}.${k}`, v),
    toast: (text, variant) => { toasts.push([text, variant]); return true; },
});
const [{ default: Plugin }, { renderAll }] = await bundle(["plugins/ignoreActivities", "cinder/ui"]);
C.sync();

const set = (k, v) => { Plugin.settings.store[k] = v; };
const names = acts => acts.map(a => a.name);
const presence = activities => {
    const r = C.intercept("send:3", JSON.stringify({ op: 3, d: { status: "online", since: 0, afk: false, activities } }));
    return names(r ? JSON.parse(r).d.activities : activities);
};
const identify = activities => {
    const r = C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "x", presence: { status: "online", activities } } }));
    return names(r ? JSON.parse(r).d.presence.activities : activities);
};

const game = { type: 0, name: "Some Game", application_id: "111" };
const other = { type: 0, name: "Other Game", application_id: "222" };
const exeGame = { type: 0, name: "Unverified Game" };
const spotify = { type: 2, name: "Spotify" };
const status = { type: 4, name: "Custom Status", state: "hi" };
const all = [game, other, exeGame, spotify, status];

check("nothing ignored", presence(all), names(all));
set("ignorePlaying", true);
check("ignorePlaying", presence(all), ["Spotify", "Custom Status"]);
set("idsList", "222");
check("whitelist keeps a listed id of an ignored type", presence(all), ["Other Game", "Spotify", "Custom Status"]);
set("listMode", 1);
set("ignorePlaying", false);
check("blacklist hides a listed id", presence(all), ["Some Game", "Unverified Game", "Spotify", "Custom Status"]);
set("listMode", 0);
set("idsList", "");

// Vencord's per-activity toggles, from a Vencord import
set("ignoredActivities", [{ id: "111", name: "Some Game", type: 0 }, { id: "C:\\Games\\unverified.exe", name: "Unverified Game", type: 0 }]);
check("ignoredActivities: by application id and by exe (name)", presence(all), ["Other Game", "Spotify", "Custom Status"]);
set("idsList", "111");
check("ignoredActivities: the whitelist wins", presence(all), ["Some Game", "Other Game", "Spotify", "Custom Status"]);
set("idsList", "");
check("ignoredActivities: an app entry doesn't hide a same-named game without an id",
    presence([{ type: 0, name: "Other Game" }, { type: 0, name: "Some Game" }]), ["Other Game", "Some Game"]);
check("IDENTIFY's presence filtered too", identify(all), ["Other Game", "Spotify", "Custom Status"]);
set("ignoredActivities", []);
check("IDENTIFY: nothing ignored, unchanged", C.intercept("send:2", JSON.stringify({ op: 2, d: { presence: { activities: all } } })) || "", "");


// Import reads the selected profile on click. It does not need to start CustomRPC.
const appA = "1".repeat(18), appB = "2".repeat(18);
const rpc = (k, v) => stored.set("CustomRPC." + k, JSON.stringify(v));
const panel = () => C.h(Plugin.settings.def.importCustomRPC.component, {});
const buttonIn = node => node?.props?.onClick ? node : [node?.props?.children].flat().map(n => n?.props && buttonIn(n)).find(Boolean);
const button = () => buttonIn(panel());
const click = (node = button()) => {
    toasts.length = 0;
    node.props.onClick();
    return toasts[0]?.[0];
};
const ids = () => Plugin.settings.store.idsList;
check("import is a setting", typeof Plugin.settings.def.importCustomRPC?.component, "function");
if (Plugin.settings.def.importCustomRPC?.component) {
    check("button makes the active list clear", button().props.children, "Import CustomRPC ID into whitelist");
    check("missing id gives feedback", click(), "Set an application ID in CustomRPC first.");
    check("missing id leaves the list alone", ids(), "");
    rpc("appID", appA);
    check("imports a legacy id without a profile list", click(), "Added the CustomRPC ID to the whitelist.");
    check("one id", ids(), appA);
    rpc("profiles", []);
    check("an empty list never resurrects the previous id", click(), "Set an application ID in CustomRPC first.");
    rpc("profiles", [{ id: "one", appID: appA }, { id: "two", appID: appB }]);
    rpc("selectedProfileId", "one");
    const open = button();
    rpc("selectedProfileId", "two");
    click(open);
    check("click uses the current selection and keeps the existing id", ids(), appA + ", " + appB);
    set("idsList", "  " + appB + " , " + appA);
    check("a duplicate gives feedback", click(), "That CustomRPC ID is already in the list.");
    check("preserves spacing on a duplicate", ids(), "  " + appB + " , " + appA);
    set("idsList", appB + "0");
    click();
    check("a matching prefix is a different id", ids(), appB + "0, " + appB);
    set("idsList", "");
    rpc("selectedProfileId", "deleted");
    click();
    check("matches CustomRPC's first profile fallback", ids(), appA);
    set("ignorePlaying", true);
    const apps = [appA, appB].map((id, i) => ({ name: "Game " + i, type: 0, application_id: id }));
    check("whitelist overrides ignored type", presence(apps), ["Game 0"]);
    check("whitelist at startup", identify(apps), ["Game 0"]);
    set("idsList", appB + "\n" + appA);
    check("ids on lines of their own", presence(apps), ["Game 0", "Game 1"]);
    set("idsList", appA);
    const stale = button();
    set("listMode", 1);
    set("ignorePlaying", false);
    set("idsList", "");
    click(stale);
    check("changing list mode cancels an older click", ids(), "");
    check("button names the blacklist", button().props.children, "Import CustomRPC ID into blacklist");
    check("blacklist success", click(), "Added the CustomRPC ID to the blacklist.");
    check("blacklist hides that activity only", presence(apps), ["Game 1"]);
    check("blacklist at startup", identify(apps), ["Game 1"]);
    for (const appID of ["short", appB + ", " + appA, "3".repeat(15), "3".repeat(22), 123, null]) {
        rpc("profiles", [{ id: "one", appID }]);
        click();
        check("rejects an invalid id without changing other entries", ids(), appA);
    }
    rpc("profiles", { id: "one", appID: appB });
    click();
    check("ignores an unreadable profile list", ids(), appA);
    rpc("profiles", [{ id: "one", appID: appB }]);
    set("idsList", 12);
    click();
    check("does not overwrite damaged filter settings", stored.get("IgnoreActivities.idsList"), "12");
    set("idsList", appA);
    set("listMode", 8);
    click();
    check("does not import into an unreadable mode", ids(), appA);
    set("listMode", 0);
    refused = true;
    check("a refused save does not claim success", click(), "Could not save the filter list.");
    check("a failed save leaves the previous list in place", ids(), appA);
    refused = false;

    // The native panel delivers numeric click ids. A delayed click must not
    // switch from blocking to allowing a game after the filter mode changes.
    enabled = false;
    C.sync();
    set("idsList", "");
    set("listMode", 1);
    C.settingsExpanded("IgnoreActivities", true);
    const findButton = node => node.click ? node : node.c?.map(findButton).find(Boolean);
    const renderButton = () => {
        renderAll();
        return findButton(JSON.parse(slots.get("setting:IgnoreActivities:importCustomRPC")));
    };
    const block = renderButton().click;
    set("listMode", 0);
    const allow = renderButton().click;
    check("redrawing for a different list retires its old click", block !== allow, true);
    C.uiClick(block, 0);
    check("a delayed blacklist click never adds a whitelist exception", ids(), "");
    C.uiClick(allow, 0);
    check("the current setting works while the plugin is off", ids(), appB);
    set("idsList", "");
    C.settingsExpanded("IgnoreActivities", false);
    C.uiClick(allow, 0);
    check("a closed panel no longer accepts clicks", ids(), "");
}

done();
