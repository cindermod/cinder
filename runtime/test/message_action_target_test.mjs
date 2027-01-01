// The native caller keeps only the plugin name and click ID. Exercise that route,
// including a new message with the same menu layout and a changed attachment.
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const copies = [], opened = [];
let held = false;
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    changesHeld: () => held,
    copy: text => { copies.push(text); return true; },
    openUrl: url => { opened.push(url); return true; },
    toast: () => true,
});
await bundle(["plugins/viewRaw/index.tsx", "plugins/voiceDownload/index.tsx"], { imports: ["cinder/stores"] });
C.sync();
const login = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id }, guilds: [] } }));
login("100");
function menu(id, clip) {
    const message = {
        id, channel_id: "9", author: { id: "8" }, content: "message " + id,
        attachments: clip ? [{ waveform: "wave", url: "https://example.com/" + clip }] : []
    };
    const menus = JSON.parse(C.messageMenus(JSON.stringify(message)));
    const find = (name, label) => menus.find(item => item.plugin === name)?.add.find(row => row.label === label)?.id;
    return { copy: find("ViewRaw", "Copy Raw"), sound: find("VoiceDownload", "Download Voice Message") };
}
const click = row => {
    C.menuAction("ViewRaw", row.copy);
    C.menuAction("VoiceDownload", row.sound);
};

const first = menu("1", "one"), second = menu("2", "two");
ok("both actions exist", first.copy && first.sound && second.copy && second.sound);
click(first);
check("an old click cannot act on a different message", [copies, opened], [[], []]);
click(second);
check("the current message still works", [copies, opened], [["message 2"], ["https://example.com/two"]]);
// What Phoenix gets as the id stays the same while the menu is open (built again every quarter of a second). A new one
// made Discord place the open menu again, 66 pixels lower.
const rows = clip => JSON.parse(C.messageMenus(JSON.stringify({
    id: "2", channel_id: "9", author: { id: "8" }, content: "message 2", attachments: [{ waveform: "wave", url: "https://example.com/" + clip }],
}))).flatMap(m => m.add);
const once = rows("two"), again = rows("two");
check("the same ids for Phoenix each time", again.map(r => r.shown), once.map(r => r.shown));
check("they are the plugins' own", again.map(r => r.shown).includes("vc-voice-download"), true);
ok("and a new one for each click", again.every((r, i) => r.id !== once[i].id));
copies.length = opened.length = 0;
const forwarded = JSON.parse(C.messageMenus(JSON.stringify({
    id: "5", channel_id: "9", author: { id: "8" }, content: "", attachments: [],
    message_snapshots: [{ message: { flags: 1 << 13, attachments: [{ url: "https://example.com/forwarded" }] } }],
}))).find(item => item.plugin === "VoiceDownload")?.add[0]?.id;
copies.length = opened.length = 0;
C.menuAction("VoiceDownload", forwarded);
check("a forwarded voice message", opened.splice(0), ["https://example.com/forwarded"]);

const before = menu("2", "two"), changed = menu("2", "new");
click(before);
check("same message, different attachment", [copies, opened], [[], []]);
click(changed);
check("replacement link works", opened, ["https://example.com/new"]);
const absent = menu("3");
check("no download in the new menu", absent.sound, undefined);
C.menuAction("VoiceDownload", changed.sound);
check("an omitted action expires", opened.length, 1);

copies.length = opened.length = 0;
const prior = menu("4", "four");
login("101");
click(prior);
check("an account switch without a menu rebuild", [copies, opened], [[], []]);
const latest = menu("5", "five");
held = true;
click(latest);
const uncertain = menu("55", "uncertain");
held = false;
click(uncertain);
check("no action during an uncertain login", [copies, opened], [[], []]);
const active = menu("6", "six");
click(active);
check("a new login can use its own menu", [copies, opened], [["message 6"], ["https://example.com/six"]]);
C.intercept("send:2", JSON.stringify({ op: 2, d: {} }));
click(active);
check("identifying cancels the last menu", [copies.length, opened.length], [1, 1]);
done();
