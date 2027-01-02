// A plugin's window while it closes, and when its plugin is taken away (@utils/modal). Phoenix says up to 250 ms later
// that a window is gone: here it does when the test calls gone().
// Run: node runtime/test/modal_state_test.mjs
import fs from "node:fs";
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

let clock = 1000;
const on = new Set(["Hello"]), asked = [], ui = {}, said = globalThis.said = [], fetched = [];
const C = bootCinder({
    now: () => clock,
    hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64" }),
    settingGet: (p, k) => p === "Cinder" && k === "welcomeSeen" ? "true" : undefined,
    pluginEnabled: p => on.has(p),
    modalOpen: key => { asked.push("open " + key); return true; },
    modalClose: key => { asked.push("close " + key); return true; },
    uiSet: (slot, json) => { ui[slot] = json; },
    userPluginFetch: (url, name) => { fetched.push(name); return ""; },
});
const pass = async ms => { for (const end = clock + ms; clock < end;) { clock += 50; C.tick(); await new Promise(setImmediate); } };
const news = () => [asked.splice(0), said.splice(0)];
const gone = key => C.modalClosed(key);
const shows = key => ui["modal:" + key] || "";
await bundle({ ts: `
    import definePlugin from "@utils/types";
    import * as modal from "@utils/modal";
    globalThis.modal = modal;
    definePlugin({ name: "Hello", description: "d", authors: [] });
` }, { imports: BOOT_IMPORTS });
const { openModal, openModalWhenReady, closeModal, closeAllModals, hasModalOpen } = globalThis.modal;
C.sync();
const window = (text, modalKey, more) => C.runAs("Hello", () => openModal(() => text, { modalKey, onCloseCallback: () => said.push(text + " closed"), ...more }));

// ---- opened again while it closes
window("one", "k");
C.modalDrawn("k");
check("opens", [news(), hasModalOpen("k")], [[["open k"], []], true]);
window("two", "k");
check("open already: nothing", news(), [[], []]);
closeModal("k");
check("closing: not open any more, and it says so once it is gone", [news(), hasModalOpen("k")], [[["close k"], []], false]);
window("two", "k");
window("three", "k");
check("another one meanwhile waits, the next isn't a second one", [news(), hasModalOpen("k")], [[[], []], true]);
gone("k");
check("... and comes when the first is gone", [news(), hasModalOpen("k"), shows("k").includes("two")], [[["open k"], ["one closed"]], true, true]);
C.modalDrawn("k");
closeModal("k");
window("four", "k");
closeModal("k");
check("closed before it came: its callback runs, as if it had been there", [news(), hasModalOpen("k")], [[["close k", "close k"], ["four closed"]], false]);
gone("k");
await pass(300);
check("... and it doesn't come", news(), [[], ["two closed"]]);

// ---- the same for one that opens by itself
C.runAs("Hello", () => openModalWhenReady(() => "early", { modalKey: "k", onOpen: () => said.push("early opens"), onCloseCallback: () => said.push("early closed") }));
C.modalDrawn("k");
closeModal("k");
news();
C.runAs("Hello", () => openModalWhenReady(() => "late", { modalKey: "k", onOpen: () => said.push("late opens"), onCloseCallback: () => said.push("late closed") }));
check("one that opens by itself waits too", news(), [[], []]);
gone("k");
check("... and comes", news(), [["open k"], ["early closed", "late opens"]]);
closeAllModals();
gone("k");
news();

// ---- "Add from a Link": the click comes while the window of before closes
const LINK = "cinder-plugin-link";
C.askLink("", "");
C.modalDrawn(LINK);
await pass(300);
const find = (n, t) => n?.click && JSON.stringify(n).includes(t) ? (n.c ?? []).map(k => find(k, t)).find(Boolean) ?? n.click : (n?.c ?? []).map(k => find(k, t)).find(Boolean);
C.uiClick(String(find(JSON.parse(shows(LINK)), '"Cancel"')), "0");
check("the link window is cancelled", news(), [[`open ${LINK}`, `close ${LINK}`], []]);
C.askLink("Hello", "Hello");
check("... and asked for again at once", [news(), fetched.splice(0)], [[[], []], []]);
gone(LINK);
check("it comes", news(), [[`open ${LINK}`], []]);
C.modalDrawn(LINK);
await pass(300);
check("... and is the new one, which looks for the update", [shows(LINK).includes("Update Hello?"), fetched.splice(0)], [true, ["", "Hello"]]);
closeModal(LINK);
gone(LINK);
news();

// ---- its plugin is taken away, or its file changed
for (const replacing of [false, true]) {
    const how = replacing ? "another file" : "removed";
    window("mine", "k");
    C.modalDrawn("k");
    C.runAs(null, () => openModal(() => "Cinder's", { modalKey: "other" }));
    C.modalDrawn("other");
    await pass(300);
    news();
    for (const f of C.removed) f("Hello", replacing);
    check(`${how}: its window closes, and only that`, news(), [["close k"], []]);
    if (replacing) window("new", "k");
    gone("k");
    await pass(300);
    check(`${how}: nothing of the old one runs`, [news(), shows("k").includes("new")], replacing ? [[["open k"], []], true] : [[[], []], false]);
    closeAllModals();
    gone("k");
    gone("other");
    news();
}

// ---- Phoenix closed it (a click beside it) and Cinder hasn't noticed: a click looks first
const source = f => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8").replace(/\r/g, "");
check("a click on Cinder's pages looks first", /void __fastcall on_click\(Capture\* self, void\* event, void\* window, void\* app\) \{\n    modal_look\(\);/.test(source("ui/native_page.cpp")), true);
check("... and one on a plugin's element", /ui_inject_set_click_listener\(\[\]\(uint64_t id, int button\) \{\n\s+modal_look\(\);/.test(source("core/js.cpp")), true);
done();
