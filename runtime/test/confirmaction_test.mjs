// Node test: confirmAction (@utils/discord) asks before it runs anything, as Vencord's does, and
// answers no where Cinder can't open a window. Run: node runtime/test/confirmaction_test.mjs
import { bootCinder, bundle, check, done } from "./harness.mjs";

const uiSlots = new Map(), toasts = [];
let now = 1000, windows = true;
const C = bootCinder({
    now: () => now, toast: msg => { toasts.push(msg); return true; },
    uiSet: (slot, json) => uiSlots.set(slot, json),
    modalOpen: () => windows, modalClose: key => C.modalClosed(key),
});
const [{ confirmAction }, { renderAll }] = await bundle(["@utils/discord", "cinder/ui"]);

const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); now += 300; C.tick?.(); renderAll(); };
const tree = () => JSON.parse([...uiSlots].filter(([k, v]) => k.startsWith("modal:") && v).map(([, v]) => v).pop() ?? "null");
const press = async t => { C.uiClick(nodes(tree()).find(x => x.click && text(x).trim() === t).click, 0); await settle(); };

let ran = [], answer;
const ask = async (extra = {}) => {
    ran = []; answer = "waiting";
    confirmAction({ title: "Delete it", subtitle: "Are you sure?", confirmText: "Do it", onConfirm: () => { ran.push("confirm"); }, onCancel: () => { ran.push("cancel"); }, ...extra })
        .then(v => { answer = v; }, e => { answer = `threw ${e.message}`; });
    await settle();
};

await ask();
check("asks first", [ran, answer, text(tree()).includes("Are you sure?")], [[], "waiting", true]);
await press("Do it");
check("yes", [ran, answer, tree()], [["confirm"], true, null]);
await ask();
await press("Cancel");
check("no", [ran, answer, tree()], [["cancel"], false, null]);
await ask();
await press("\u2715");
check("closing it is a no", [ran, answer], [[], false]);
await ask({ onConfirm() { throw new Error("broken"); } });
await press("Do it");
check("an action that fails rejects", answer, "threw broken");
windows = false;
await ask();
check("without windows nothing runs, and it says so", [ran, answer, toasts.length], [[], false, 1]);
done();
