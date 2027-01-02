// Node test: CustomRPC's Activity Sharing (the synced setting status.showCurrentGame), which decides
// whether its activity is added to the presence updates Phoenix sends. It is the setting of the account
// that is logged in: from READY, or, when READY has no settings proto (Phoenix identifies with its cached
// settings version), from GET /users/@me/settings-proto/1; later USER_SETTINGS_PROTO_UPDATEs change it.
// Until it is known, and from each login on, nothing is added. Run: node
// runtime/test/customrpc_test.mjs (needs npm install in runtime/tools).
import { sharingTable } from "./activity_sharing_table.mjs";
import { bootCinder, bundle, check, done } from "./harness.mjs";

const nodeTimeout = setTimeout;   // cinder.js puts its own timers in its place

const stored = new Map();
const gets = [], slots = new Map();
let remote = null;      // the proto GET settings-proto/1 answers with (null: no settings in the answer)
let enabled = true;
const posts = [];     // what Discord was asked about pictures
let heldAssets = null;
let held = null;        // when set, the GET's answer waits until release()
let later = 0, twoConnected = false, sole = [1, 0], arrived, meId = null;   // (null: who signed in)
const C = bootCinder({
    now: () => Date.now() + later, changesHeld: () => twoConnected, soleAccount: () => twoConnected ? null : sole, eventAccounts: () => arrived === undefined ? (twoConnected ? null : sole) : arrived, pluginEnabled: () => enabled,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, tree) => slots.set(slot, tree),
    rest: (id, method, url, body) => {
        const answer = () => globalThis.__cinderRestDone(id, "200", JSON.stringify(remote === null ? {} : { settings: remote }), "");
        if (method === "GET" && url === "/users/@me/settings-proto/1") {
            gets.push(url);
            if (held) held.push(answer); else setImmediate(answer);
        } else if (url === "/users/@me") {
            const who = () => globalThis.__cinderRestDone(id, "200", JSON.stringify({ id: meId ?? C.currentLogin()?.id }), "");
            if (held) held.push(who); else setImmediate(who);
        } else {
            posts.push(`${method} ${url}`);
            const out = url.endsWith("/external-assets") ? JSON.parse(body).urls.map(u => ({ url: u, external_asset_path: "external/" + u.length })) : {};
            const reply = () => globalThis.__cinderRestDone(id, "200", JSON.stringify(out), "");
            if (heldAssets && url.endsWith("/external-assets")) heldAssets.push(reply); else setImmediate(reply);
        }
        return true;
    },
});
const [{ default: Plugin, setRpc, createActivity, previewActivity, selectProfile }, { renderAll }] = await bundle(["plugins/customRPC/index.tsx", "cinder/ui", "plugins/gameActivityToggle/index.ts", "plugins/ignoreActivities/index.ts"]);
C.sync();
Object.assign(Plugin.settings.store, { profiles: [{ id: "a", label: "A", appID: "100000000000000001", appName: "Mine", type: 0 }], selectedProfileId: "a" });
await setRpc();

const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); };
const b64 = bytes => Buffer.from(bytes).toString("base64");
// PreloadedUserSettings.status (11) > show_current_game (3, a BoolValue) > value (1). false is an
// empty BoolValue; no field 3 at all means Discord's default (on).
const SHARING_ON = b64([0x5a, 4, 0x1a, 2, 0x08, 1]), SHARING_OFF = b64([0x5a, 2, 0x1a, 0]), NO_SHARING = b64([0x5a, 0]);
const ready = (proto, user = "1") => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: user }, guilds: [], ...(proto === undefined ? {} : { user_settings_proto: proto }) } }));
const update = (proto, partial = false) => C.flux("USER_SETTINGS_PROTO_UPDATE", JSON.stringify({ op: 0, t: "USER_SETTINGS_PROTO_UPDATE", d: { settings: { type: 1, proto }, partial } }));

// Whether the activity is in what goes out when Phoenix sends a presence (op 3) or logs in (op 2).
const names = (op, status) => {
    const presence = { status, since: 0, activities: [], afk: false };
    const text = C.intercept(`send:${op}`, JSON.stringify({ op, d: op === 2 ? { token: "t", presence } : presence }));
    const d = text ? JSON.parse(text).d : { ...presence, presence };
    return (op === 2 ? d.presence : d).activities.map(a => a.name);
};
const added = (status = "online") => names(3, status).includes("Mine");
const login = () => names(2, "online");
const cases = async (name, want, wantGets) => { await flush(); const n = gets.length; check(name, [added(), n], [want, wantGets]); await flush(); gets.length = n; };

check("before the first READY: not added", added(), false);
ready(SHARING_ON);
await cases("READY with the setting on: added, nothing fetched", true, 0);
check("invisible: not added", added("invisible"), false);
ready(SHARING_OFF);
await cases("READY with the setting off: not added, nothing fetched", false, 0);
ready(NO_SHARING);
await cases("READY's settings without it: Discord's default (on)", true, 0);

remote = SHARING_OFF;
ready(undefined);
await cases("READY without settings: fetched, and off from the answer", false, 1);
remote = SHARING_ON;
ready(undefined);
check("... not added while the answer is out", added(), false);
await cases("... on from the answer", true, 2);
remote = null;
ready(undefined);
await cases("an answer without settings: not added", false, 3);
remote = SHARING_ON;
added(); await flush();
check("... and asked again with the next presence update", added(), true);

// ---- Pictures: Discord is only asked about them once the activity may be shown ----
const profiles = Plugin.settings.store.profiles;
Plugin.settings.store.profiles = [{ ...profiles[0], imageBig: "https://img.example/a.png", imageSmall: "https://img.example/b.png" }];
posts.length = 0;
login(); await setRpc(); await flush();
check("a login is sent: nobody is asked", posts, []);
ready(SHARING_OFF); await flush(); await setRpc(); await flush();
check("sharing is off: nobody is asked, also after a change in the profile", posts, []);
remote = null; ready(undefined); await flush(); await setRpc(); await flush();
check("sharing isn't known: nobody is asked", posts, []);
ready(SHARING_ON);
update(SHARING_OFF, true);
await flush();
check("turned off after the first picture: the second isn't asked about", [posts.length, added()], [1, false]);
update(SHARING_ON, true); await flush();
check("sharing is on: asked, and the activity is there", [posts.length > 1, posts.every(p => p.endsWith("/external-assets")), added()], [true, true, true]);
Plugin.settings.store.profiles = profiles;
await setRpc();


// A switch must stop advertising the previous profile while the new image is pending.
const second = { id: "b", label: "B", appName: "Next", appID: "100000000000000001", imageBig: "https://img.example/pending.png" };
const third = { id: "c", label: "C", appName: "Third" };
Plugin.settings.store.profiles = [...profiles, second, third];
heldAssets = [];
selectProfile("b");
check("a switch retires the previous profile immediately", names(3, "online"), []);
await flush();
check("a delayed picture does not keep the old activity", [heldAssets.length, names(3, "online")], [1, []]);
selectProfile("c");
check("a different choice is shown", names(3, "online"), ["Third"]);
for (const answer of heldAssets) answer();
heldAssets = null;
await flush();
check("a late picture cannot replace the latest profile", names(3, "online"), ["Third"]);
selectProfile("b");
check("switching back can use the resolved picture immediately", names(3, "online"), ["Next"]);

const change = async patch => {
    Plugin.settings.store.profiles = [{ ...second, ...patch }, third];
    heldAssets = [];
    const result = setRpc();
    await flush();
    return async () => {
        for (const answer of heldAssets) answer();
        heldAssets = null;
        await result;
    };
};
const edited = await change({ details: "editing", imageBig: "https://img.example/edit.png" });
check("an edit of the same app keeps its activity", [heldAssets.length, names(3, "online")], [1, ["Next"]]);
await edited();
const switched = await change({ appID: "100000000000000002", appName: "Other", imageBig: "https://img.example/other.png" });
check("a new application retires the previous one", [heldAssets.length, names(3, "online")], [1, []]);
await switched();
check("a new application with its picture", names(3, "online"), ["Other"]);
Plugin.settings.store.profiles = [{ ...third, imageBig: "https://img.example/third.png" }];
heldAssets = [];
selectProfile("c");
await flush();
check("deleting the active profile stops showing it", [heldAssets.length, names(3, "online")], [1, []]);
enabled = false;
C.sync();
for (const answer of heldAssets) answer();
heldAssets = null;
await flush();
enabled = true;
C.sync();
check("stopping while a picture loads leaves no old activity", names(3, "online"), []);
Plugin.settings.store.profiles = profiles;
selectProfile("a");
ready(SHARING_ON);
await flush();
check("the original choice works again", names(3, "online"), ["Mine"]);

// ---- Another account ----
ready(SHARING_ON, "1");
await flush();
check("the first account shares", added(), true);
check("the next login doesn't have the activity", login(), []);
check("nor do the updates before READY", added(), false);
let asks = gets.length;
await flush();
check("nobody is asked before READY", gets.length, asks);
ready(SHARING_OFF, "2");
await flush();
check("the second account doesn't share: not added", added(), false);
login();
ready(SHARING_ON, "1");
await flush();
check("the first account again: added", added(), true);
C.http("req:POST /auth/logout", "/auth/logout", 0, "{}");
check("logged out: not added", added(), false);
held = [];
remote = SHARING_ON;
ready(undefined, "1");
login();
ready(SHARING_OFF, "2");
for (const f of held) f();
held = null;
await flush();
check("the first account's answer comes after the second one's login: dropped", added(), false);

// ---- Changes ----
held = [];
remote = SHARING_ON;
ready(undefined);
update(SHARING_OFF);
for (const f of held) f();
held = null;
await flush();
check("an update while the fetch is out is newer: it wins", added(), false);
held = [];
ready(undefined);
update(b64([0x5a, 5, 0x0a, 3, 0x0a, 1, 0x78]), true);   // a partial update of another setting (the status)
for (const f of held) f();
held = null;
await flush();
check("a partial update of another setting during the fetch: the fetched value stays", added(), true);
update(NO_SHARING);
check("a full update without it while it is on: still on", added(), true);
update(b64([0x12, 0]), true);
check("a partial update without it: unchanged", added(), true);
update(SHARING_OFF, true);
check("a partial update with it: off", added(), false);
remote = SHARING_OFF;
update(NO_SHARING);
await flush();
check("a full update without it while it is off: Discord is asked", added(), false);
update(SHARING_ON, true);
await flush();
check("a partial update with it: on", added(), true);

for (const partial of [false, true]) for (const proto of [SHARING_OFF.slice(0, 3), b64([0x5a, 2, 0x1a]), b64([0x5a, 4, 0x1a, 2, 0x08]), "", undefined, "?" + SHARING_ON.slice(1)]) {
    remote = null;
    ready(SHARING_OFF);
    update(proto, partial);
    await flush();
    check(`off, then ${partial ? "a partial" : "a full"} update that can't be read (${JSON.stringify(proto)}): not added`, added(), false);
    await flush();
}

// ---- Every event in every state ----
await sharingTable({
    two: on => { twoConnected = on; },
    arrive: numbers => { arrived = numbers; },
    sole: (numbers, me = null) => { sole = numbers; meId = me; },
    wait: ms => { later += ms; C.tick(); },
    C, check, flush, added,
    answers: { get value() { return remote; }, set value(v) { remote = v; }, get held() { return held; }, set held(v) { held = v; } },
    toggle: () => { enabled = false; C.sync(); enabled = true; C.sync(); },
    login: op => op === 2 ? login() : C.intercept("send:6", JSON.stringify({ op: 6, d: { token: "t", session_id: "s", seq: 1 } })) ? ["changed"] : [],
    tick: async () => { added(); },
});


// A partially filled row cannot lend its address or label to another button.
const game = { id: "g", label: "Game", appName: "Example", partySize: 2, partyMaxSize: 6 };
const linkA = "https://example.test/a", linkB = "https://example.test/b";
for (const build of [createActivity, previewActivity]) {
    const buttons = async values => {
        const a = await build({ ...game, ...values });
        return [a.buttons, a.metadata?.button_urls];
    };
    check("one missing link cannot move the next address", await buttons({ buttonOneText: "A", buttonTwoText: "B", buttonTwoURL: linkB }), [["B"], [linkB]]);
    check("a link without its own label stays out", await buttons({ buttonOneText: "A", buttonTwoURL: linkB }), [undefined, undefined]);
    check("button two alone", await buttons({ buttonTwoText: "B", buttonTwoURL: linkB }), [["B"], [linkB]]);
    check("both complete buttons keep their order",
        await buttons({ buttonOneText: "A", buttonOneURL: linkA, buttonTwoText: "B", buttonTwoURL: linkB }), [["A", "B"], [linkA, linkB]]);
    check("a blank label does not create a button", await buttons({ buttonOneText: " ", buttonOneURL: linkA }), [undefined, undefined]);
    check("unusable address in a saved profile", await buttons({ buttonOneText: "A", buttonOneURL: "https://two words" }), [undefined, undefined]);
    check("the text limit applies to a saved button", await buttons({ buttonOneText: "x".repeat(32), buttonOneURL: linkA }), [undefined, undefined]);
    check("party size is for Playing", (await build(game)).party?.size, [2, 6]);
    check("disabled party size stays out of Watching", (await build({ ...game, type: 3 })).party, undefined);
}

// ---- the preview's picture: Discord's copy of a link, nothing before there is one
{
    const linked = { id: "l", label: "L", appID: "100000000000000001", appName: "Linked", imageBig: "https://i.imgur.com/preview.png", imageSmall: "https://i.imgur.com/none.png" };
    const before = posts.length, pictures = async () => { const { assets } = await previewActivity(linked); return [assets.large_image, assets.small_image]; };
    check("no picture from a link Discord hasn't taken yet", await pictures(), [null, null]);
    Plugin.settings.store.externalAssets = { "100000000000000001 https://i.imgur.com/preview.png": "external/abc/https/i.imgur.com/preview.png" };
    check("Discord's copy of the link", await pictures(), ["https://media.discordapp.net/external/abc/https/i.imgur.com/preview.png", null]);
    check("the preview asks for nothing", posts.length, before);
}

// ---- the form: the preview stands below the fields, so typing never moves them
Plugin.settings.store.profiles = [{ id: "p", label: "Mine", type: 0, appName: "My game", details: "Level 3" }];
C.settingsExpanded("CustomRPC", true);
for (let i = 0; i < 12; i++) { await new Promise(r => nodeTimeout(r, 50)); C.tick(); }
const form = [...slots].filter(([k]) => k.startsWith("setting:CustomRPC")).map(([, tree]) => tree).join();
const lastField = form.indexOf("End Timestamp"), preview = form.indexOf('"s":"My game"');
check("the preview is drawn, and below the last field", [lastField > 0, preview > lastField], [true, true]);

const fields = () => {
    const collect = n => n.t === "input" ? [n] : (n.c ?? []).flatMap(collect);
    return [...slots].filter(([k, tree]) => k.startsWith("setting:CustomRPC") && tree)
        .flatMap(([, tree]) => collect(JSON.parse(tree)));
};
const fieldFor = key => fields().find(field => field.id.endsWith("-" + key));
const inputFor = key => fieldFor(key).id;
const nativeLabel = fieldFor("label").field;
const store = Plugin.settings.store;
const firstName = inputFor("label"), firstImage = inputFor("imageBig");
C.uiInput(firstName, "First");
renderAll();
check("typing keeps the same field", [inputFor("label"), store.profiles[0].label], [firstName, "First"]);
store.profiles = [{ ...store.profiles[0] }, { id: "q", label: "Second", type: 1, imageBig: "picture" }];
store.selectedProfileId = "q";
C.uiInput(firstName, "late before redraw");
renderAll();
const otherName = inputFor("label");
check("a different listener uses the same native field", !!nativeLabel && fieldFor("label").field === nativeLabel, true);
C.uiInput(firstName, "late after redraw");
C.uiInput(firstImage, "wrong picture");
check("typing from the previous profile cannot change this one",
    [firstName !== otherName, store.profiles[1].label, store.profiles[1].imageBig], [true, "Second", "picture"]);
C.uiInput(otherName, "Updated");
store.selectedProfileId = "p";
renderAll();
C.uiInput(firstName, "late on return");
check("returning gets fresh controls", [store.profiles[0].label, store.profiles[1].label], ["First", "Updated"]);

const closed = inputFor("label");
C.settingsExpanded("CustomRPC", false);
C.settingsExpanded("CustomRPC", true);
renderAll();
C.uiInput(closed, "late on reopen");
check("reopening reuses the native field and retires its previous listener",
    [inputFor("label") !== closed, fieldFor("label").field, store.profiles[0].label], [true, nativeLabel, "First"]);

// Empty profile lists end at the bottom of the settings modal. The first action must be visible without expanding a list.
const profileNodes = () => {
    const visit = n => [n, ...(n.c ?? []).flatMap(visit)];
    return [...slots].filter(([k, tree]) => k.startsWith("setting:CustomRPC") && tree)
        .flatMap(([, tree]) => visit(JSON.parse(tree)));
};
const words = n => n.t === "text" ? n.s : (n.c ?? []).map(words).join("");
const press = text => {
    const node = profileNodes().find(n => n.click && words(n).trim() === text);
    if (!node) return false;
    C.uiClick(node.click, 0);
    renderAll();
    return true;
};
store.profiles = [];
store.selectedProfileId = undefined;
renderAll();
check("add the first profile directly", [press("Add profile"), store.profiles.length, store.profiles[0]?.label], [true, 1, "New profile"]);

check("a new profile shows both defaults", profileNodes().filter(n => n.click && words(n).includes("▾")).map(n => words(n).replace("▾", "").trim()),
    ["New profile", "Playing", "None"]);
check("default Playing enables both party fields", [!!fieldFor("partySize"), !!fieldFor("partyMaxSize")], [true, true]);

check("showing the defaults does not save them", [store.profiles[0].type, store.profiles[0].timestampMode], [undefined, undefined]);
const hint = () => profileNodes().find(n => n.s?.startsWith("Incomplete button"))?.s;
C.uiInput(inputFor("buttonOneText"), "First");
renderAll();
check("explain the missing address", hint(), "Incomplete button 1. Add text and a valid URL.");
C.uiInput(inputFor("buttonOneURL"), "https://two words");
renderAll();
check("the field rejects the same unusable address", store.profiles[0].buttonOneURL, undefined);
C.uiInput(inputFor("buttonTwoURL"), linkB);
renderAll();
check("explain two incomplete pairs", hint(), "Incomplete buttons 1 and 2. Add text and a valid URL.");
C.uiInput(inputFor("buttonOneURL"), linkA);
renderAll();
check("the other button still has no label", hint(), "Incomplete button 2. Add text and a valid URL.");
C.uiInput(inputFor("buttonTwoText"), "Second");
renderAll();
check("complete pairs need no warning", hint(), undefined);

// The picker used to hide every option after the eighth, including Add profile, with no search box.
store.profiles = Array.from({ length: 10 }, (_, i) => ({ id: "p" + i, label: "Profile " + i }));
store.selectedProfileId = "p0";
renderAll();
const openProfiles = () => {
    const node = profileNodes().find(n => n.click && words(n).includes("Profile ") && words(n).includes("▾"));
    if (!node) return false;
    C.uiClick(node.click, 0);
    renderAll();
    return true;
};
check("the selector opens on the first page", openProfiles(), true);
check("only show options that fit the page", profileNodes().some(n => n.s === "Profile 8"), false);
check("a plain selector never offers a missing search field", profileNodes().some(n => n.s?.includes("type to search")), false);
check("move between pages without choosing a profile", [press("Next"), press("Previous"), store.selectedProfileId], [true, true, "p0"]);
check("select beyond the eighth option", [press("Next"), press("Profile 9"), store.selectedProfileId], [true, true, "p9"]);
check("reopen at the selected profile and add another", [openProfiles(), press("Add profile"), store.profiles.length], [true, true, 11]);
check("the new profile is selected", store.selectedProfileId === store.profiles[10]?.id && !!store.selectedProfileId, true);

// CustomRPC never adds an activity to IDENTIFY. Only its own addition to PRESENCE_UPDATE
// needs filtering. The other two plugins can have seen the presence before it was added.
C.settingsExpanded("CustomRPC", false);
const app = "100000000000000001";
store.profiles = [{ ...game, appID: app }];
store.selectedProfileId = game.id;
ready(SHARING_ON);
await setRpc();
const gameToggle = C.plugins.find(p => p.name === "GameActivityToggle");
const ignore = C.plugins.find(p => p.name === "IgnoreActivities");
const order = [...C.plugins], group = [Plugin, gameToggle, ignore];
const original = [{ name: "Custom Status", type: 4, state: "Here" }, { name: "Tournament", type: 5 }];
const visible = () => {
    const d = { status: "online", activities: original };
    const out = C.intercept("send:3", JSON.stringify({ op: 3, d }));
    return (out ? JSON.parse(out).d : d).activities.map(a => a.name);
};
for (const sequence of ["012", "021", "102", "120", "201", "210"]) {
    C.plugins.splice(0, C.plugins.length, ...[...sequence].map(i => group[i]), ...order.filter(p => !group.includes(p)));
    const got = [], want = [];
    for (const byType of [false, true]) for (const show of [true, false]) for (const byId of [false, true]) {
        ignore.settings.store.ignorePlaying = byType;
        ignore.settings.store.listMode = 1;
        ignore.settings.store.idsList = byId ? app : "";
        gameToggle.settings.store.showCurrentGame = show;
        got.push(visible());
        want.push(["Custom Status", "Tournament", ...(!byType && show && !byId ? ["Example"] : [])]);
    }
    check("activity filters in order " + sequence, got, want);
}
C.plugins.splice(0, C.plugins.length, ...order);
done();
