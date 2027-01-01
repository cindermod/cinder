// A click may arrive after the next menu opened, the account changed, or a plugin
// reused its menu slot. Exercise the real menus with a fake clipboard and log.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const copies = [], cleared = [], opened = [], changes = [];
const log = new Map([["11", ["111"]], ["22", ["222", "223"]]]);
const helpers = {
    historyIds: id => log.get(id) ?? [],
    clearHistory: id => { cleared.push(id); return true; },
};
let held = false;
const C = bootCinder({
    pluginEnabled: () => true, now: () => 1000, changesHeld: () => held,
    settingGet: (_, key) => key === "welcomeSeen" ? "true" : undefined,
    copy: text => { copies.push(text); return true; }, toast: () => true,
    contextMenuOpen: id => { opened.push(id); return true; },
    nativeHelpers: p => JSON.stringify(p === "MessageLogger" ? Object.keys(helpers) : []),
    nativeCall: (p, name, args) => JSON.stringify(helpers[name](...JSON.parse(args))),
});
await bundle([
    "plugins/copyUserMention/index.tsx", "plugins/copyUserURLs/index.tsx",
    "plugins/copyEmojiMarkdown/index.tsx", "plugins/messageLogger/index.tsx",
], { imports: BOOT_IMPORTS });
C.sync();
const login = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id }, guilds: [] } }));
login("100");
const menu = (nav, a = "", b = "") => JSON.parse(C.navMenu(nav, a, b));
const click = (nav, rows) => { for (const row of rows) C.menuAction(row.plugin, nav + "|" + row.id); };
const copy = (nav, rows) => { click(nav, rows); return copies.splice(0).sort(); };

const user = "user-context", expression = "expression-picker";
const first = menu(user, "101"), second = menu(user, "202");
check("both actions on the first user", first.length, 2);
check("a late click never copies the other user", copy(user, first), []);
check("the current clicks still work", copy(user, second), ["<@202>", "<https://discord.com/users/202>"]);
const old = menu(expression, "111", "1"), current = menu(expression, "222", "0");
check("the original emoji has an action", old.length, 1);
check("a late click never copies the next emoji", copy(expression, old), []);
check("current emoji", copy(expression, current), ["<:emoji:222>"]);
menu(expression, "0");
check("a missing row retires its previous action too", copy(expression, current), []);

for (const nav of ["channel-context", "thread-context", "gdm-context"]) {
    const earlier = menu(nav, "11"), now = menu(nav, "22");
    check(nav + " offers to clear the log", earlier.map(row => row.label), ["Clear Message Log"]);
    click(nav, earlier);
    check(nav + " a late click clears neither log", cleared.splice(0), []);
    click(nav, now);
    check(nav + " only the selected channel is cleared", cleared.splice(0), ["222", "223"]);
    check(nav + " empty log has no action", menu(nav, "33"), []);
    click(nav, now);
    check(nav + " stale clear after empty log", cleared.splice(0), []);
}

const before = menu(user, "303");
login("200");
check("a previous account's menu no longer works", copy(user, before), []);
const settled = menu(user, "404");
held = true;
check("a login in progress blocks an existing click", copy(user, settled), []);
const uncertain = menu(user, "505");
held = false;
check("rows created during a login are disabled", uncertain.map(row => row.disabled), [true, true]);
check("finishing login cannot revive those rows", copy(user, uncertain), []);

// Other menu kinds can mix stable plugin ids with per-target actions.
const examples = ["user-profile-actions", "guild-context"];
C.definePlugin({ name: "Example", description: "", authors: [], start() {}, contextMenus:
    Object.fromEntries(examples.map(nav => [nav, (children, { user, guild }) => {
        const id = (user ?? guild).id;
        children.push(C.h("MenuItem", { id: "keep", label: "Keep", action: () => changes.push("keep") }),
            C.h("MenuItem", { id: "apply", label: "Apply", freshNavAction: true, action: () => changes.push(id) }));
    }])) });
C.sync();
for (const nav of examples) {
    const earlier = menu(nav, "41"), now = menu(nav, "42");
    check(nav + " stable id and button", earlier.map(row => row.label), ["Keep", "Apply"]);
    check(nav + " unmarked id", now[0].id, "keep");
    // Built again while it is open: another id for the click, the same one for Phoenix
    check(nav + " the click's id is new", earlier[1].id !== now[1].id, true);
    check(nav + " the id Phoenix gets stays", [earlier, now].map(rows => rows.map(row => row.shown ?? row.id)), [["keep", "apply"], ["keep", "apply"]]);
    click(nav, earlier.slice(1));
    check(nav + " old apply discarded", changes.splice(0), []);
    click(nav, now);
    check(nav + " current clicks", changes.splice(0), ["keep", "42"]);
}

// A plugin can open its own menu. Its name is reused after eight slots.
function open(target) {
    C.openContextMenu(undefined, () => [
        C.h("MenuItem", { id: "stable", label: "Always", action: () => changes.push("always") }),
        C.h("MenuItem", { id: "play", label: "Play", freshNavAction: true, action: () => changes.push(target) }),
        C.h("MenuControlItem", { id: "vol", label: "Volume", freshNavAction: true, control: () =>
            C.h("MenuSliderControl", { minValue: 0, maxValue: 100, value: 50, onChange: v => changes.push([target, v]) }) }),
    ]);
    return opened.at(-1);
}
const actions = nav => menu(nav).filter(row => row.label === "Play" || row.label.startsWith("Raise"));
const initial = open(1), previous = actions(initial);
check("button and slider in the first menu", previous.length, 2);
open(2);
click(initial, previous);
check("opening in another slot retires old actions", changes.splice(0), []);
for (let i = 3; i <= 8; i++) open(i);
const last = open(9);
check("the slot was reused", last, initial);
const latest = actions(last);
click(initial, previous);
check("slot reuse does not redirect an old click", changes.splice(0), []);
click(last, latest);
check("button and slider on the current item", changes.splice(0), [9, [9, 60]]);
check("ordinary ids stay stable", menu(last)[0].id, "stable");
const pending = open(10);
login("300");
const late = actions(pending);
ok("account switched between open and display", late.length === 2 && late.every(row => row.disabled));
click(pending, late);
check("no cross-account plugin menu clicks", changes, []);
done();
