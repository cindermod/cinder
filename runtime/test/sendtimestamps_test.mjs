// Node test: SendTimestamps' window (plugins/sendTimestamps). While it is open and nobody touches it, it isn't sent to the
// native side every second: on Windows each time makes Discord draw its whole window again (ui/modal.cpp refresh_open_modal).
// Run: node runtime/test/sendtimestamps_test.mjs
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

let clock = Date.UTC(2026, 0, 5, 12, 0, 3);
const RealDate = Date;
globalThis.Date = class extends RealDate {
    constructor(...a) { a.length ? super(...a) : super(clock); }
    static now() { return clock; }
};
const sent = [], inserted = [], settingSlots = new Map();
let uncertain = false, closing;
const C = bootCinder({
    settingGet: (plugin, key) => plugin === "Cinder" && key === "welcomeSeen" ? "true" : undefined,
    pluginEnabled: () => true,
    changesHeld: () => uncertain,
    now: () => clock,
    uiSet: (slot, json) => { if (slot.startsWith("modal:")) sent.push(json); else settingSlots.set(slot, json); },
    modalOpen: () => true,
    appendDraftText: (text, destination) => { check("timestamp destination", destination, "200"); inserted.push(text); return true; },
    modalClose: key => { if (closing) closing.push(key); else C.modalClosed(key); return true; },
});
const pass = async ms => { for (const end = clock + ms; clock < end;) { clock += 50; C.tick(); await new Promise(setImmediate); } };
const [{ default: Plugin }, { clickOn }] = await bundle(["plugins/sendTimestamps/index.tsx", { ts: `
    // The click id of the element with this text.
    export const clickOn = (json, label) => {
        const find = n => n.t === "div" && n.click && n.c?.length === 1 && n.c[0].s === label ? n.click : (n.c ?? []).map(find).find(Boolean);
        return find(JSON.parse(json));
    };
` }], { imports: BOOT_IMPORTS });

C.sync();
const initial = {
    user: { id: "1", username: "test" },
    private_channels: [{ id: "200", type: 1, recipient_ids: ["8"] }, { id: "201", type: 1, recipient_ids: ["9"] }],
};
C.flux("READY", JSON.stringify({ d: initial }));
C.paneChannel("200");
const opened = Math.round(clock / 1000);
const click = async label => { C.uiClick(clickOn(sent.at(-1), label), 0); await pass(100); };
const button = Plugin.chatBarButton.render({ isAnyChat: true, channel: C.channelById("200") });
button.props.onClick({});
check("it opens with one description", sent.length, 1);
ok("... which has the relative time", sent[0].includes("less than a minute ago"));
const day = new Date(clock), date = `${day.getMonth() + 1}/${day.getDate()}/${day.getFullYear()}`;
ok("short dates have no zeros in front, as Phoenix shows them", sent[0].includes(`"${date}"`) && sent[0].includes(`"${date} `), date);
await pass(50_000);
check("50 s untouched: nothing new to draw", sent.length, 1);
await pass(130_000);
ok("3 minutes untouched: a new text for each minute at most", sent.length > 1 && sent.length <= 4, sent.length);
ok("... and it is right", sent.at(-1).includes("3 minutes ago"), sent.at(-1).match(/[^"]* ago/)?.[0]);

const before = sent.length;
await click("+");   // a day more
check("a click shows at once", sent.length, before + 1);
ok("... with the new relative time", sent.at(-1).includes("in a day"), sent.at(-1).match(/"in [^"]*/)?.[0]);

// What is inserted is the time that was chosen, to the second, however long the window was open.
await pass(200_000);
await click("in a day");   // the relative format
ok("the raw text has the exact time", sent.at(-1).includes(`<t:${opened + 86400}:R>`));
await click("Insert");
check("inserted: exactly that time", inserted, [`<t:${opened + 86400}:R> `]);
check("closed: its description goes", sent.at(-1), "");
const closed = sent.length;
await pass(120_000);
check("... and nothing comes after it", sent.length, closed);

// "Now" takes the time of the click, not one from before.
button.props.onClick({});
await pass(90_500);
const at = Math.round(clock / 1000);
await click("Now");
ok("Now: the relative time starts again", sent.at(-1).includes("less than a minute ago"), sent.at(-1).match(/[^"]* ago/)?.[0]);
await pass(45_000);
await click("Insert");
check("Now: the time of the click is inserted", inserted.at(-1), `<t:${at}:f> `);
button.props.onClick({});
await pass(100);
const inputId = n => n.t === "input" ? n.id : n.c?.map(inputId).find(Boolean);
const type = value => C.uiInput(inputId(JSON.parse(sent.at(-1))), value);
const count = inserted.length;
type("2027-01-01 12:");
await click("Insert");
check("an incomplete time cannot insert an earlier value", inserted.length, count);
type("2027-02-30 12:34");
await click("Insert");
check("an impossible date cannot roll into March", inserted.length, count);
type("2027-02-30T12:34:00Z");
await click("Insert");
check("a time zone cannot hide an impossible date", inserted.length, count);
type("2027-01-01 12:34");
await click("Insert");
check("a click without waiting for a repaint uses the last keystroke", inserted.at(-1),
    "<t:" + new Date(2027, 0, 1, 12, 34).getTime() / 1000 + ":f> ");
button.props.onClick({});
await pass(100);
C.uiClick(clickOn(sent.at(-1), "less than a minute ago"), 0);
type("2028-02-29T00:34:00+02:00");
await click("Insert");
check("a quick format change and a leap day with an offset are both kept", inserted.at(-1),
    "<t:" + Date.UTC(2028, 1, 28, 22, 34) / 1000 + ":R> ");
// The day buttons use the calendar. Do both directions over each change to
// summer time and back. Only this test process uses the selected time zone.
const oldZone = process.env.TZ;
process.env.TZ = "Europe/Stockholm";
for (const [from, direction, expected] of [
    ["2027-03-27 14:15:12", "+", "2027-03-28T12:15:12Z"],
    ["2027-03-28 14:15:12", "-", "2027-03-27T13:15:12Z"],
    ["2027-10-30 14:15:12", "+", "2027-10-31T13:15:12Z"],
    ["2027-10-31 14:15:12", "-", "2027-10-30T12:15:12Z"],
    ["2028-03-01 14:15:12", "-", "2028-02-29T13:15:12Z"],
]) {
    button.props.onClick({});
    type(from);
    await click(direction); // the first pair of buttons moves by one day
    const raw = "<t:" + Date.parse(expected) / 1000 + ":f>";
    ok(from + " " + direction + " day preview", sent.at(-1).includes(raw));
    await click("Insert");
    check(from + " " + direction + " day inserted", inserted.at(-1), raw + " ");
}
if (oldZone === undefined) delete process.env.TZ;
else process.env.TZ = oldZone;
const prior = inserted.length;
button.props.onClick({});
closing = [];
const insert = clickOn(sent.at(-1), "Insert");
C.uiClick(insert, 0);
C.uiClick(insert, 0);
check("two queued clicks insert only once", [inserted.length, closing.length], [prior + 1, 1]);
C.modalClosed(closing.shift());
button.props.onClick({});
const stale = clickOn(sent.at(-1), "Insert");
C.paneChannel("201");
C.uiClick(stale, 0);
check("changing chats cancels pending Insert", [inserted.length, closing.length], [prior + 1, 1]);
C.modalClosed(closing.shift());
closing = undefined;
C.paneChannel("200");
button.props.onClick({});
uncertain = true;
C.accountsChanged();
check("account uncertainty closes the picker", sent.at(-1), "");
uncertain = false;
C.flux("READY", JSON.stringify({ d: { ...initial, user: { id: "2", username: "other" } } }));
C.paneChannel("200");
button.props.onClick({});
check("an old button cannot reopen under another login", sent.at(-1), "");

// ---- the examples in the settings -----------------------------------------------------------------
const words = n => n?.t === "text" ? [n.s] : (n?.c ?? []).flatMap(words);
C.settingsExpanded("SendTimestamps", true);
await pass(400);
const examples = words(JSON.parse(settingSlots.get("setting:SendTimestamps:examples") || "null"));
check("the settings show Vencord's six examples", examples.filter(s => s.includes(" → ")).map(s => s.replaceAll("\u202f", " ")),
    ["`12:00` → 12:00 PM", "`3:51` → 3:51 AM", "`17:59` → 5:59 PM", "`24:00` → 12:00 AM", "`12:00 AM` → 12:00 AM", "`0:13PM` → 12:13 PM"]);
done();
