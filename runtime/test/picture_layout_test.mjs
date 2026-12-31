// Node test: what the comparison pictures showed wrong in Cinder's own windows and buttons: a long subtitle pushed the
// X out of the window, a list opened without its chosen entry, and chat bar buttons gave no sign under the mouse.
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const slots = new Map();
let now = 1000;
const C = bootCinder({ now: () => now, uiSet: (slot, json) => { slots.set(slot, json); }, modalOpen: () => true });
const [{ Modal, SearchableSelect, openModal }, { ChatBarButton }, { Divider }] =
    await bundle(["@webpack/common", "@api/ChatButtons", "@components/Divider"], { imports: BOOT_IMPORTS });

const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const text = t => nodes(t).map(x => x.s ?? "").join("");
const modal = () => JSON.parse([...slots].findLast(([k]) => k.startsWith("modal:"))[1]);
const settle = async () => { for (let i = 0; i < 3; i++) { now += 300; C.tick(); await new Promise(r => setImmediate(r)); } };
const click = async label => { C.uiClick(nodes(modal()).find(x => x.click && text(x).startsWith(label)).click, 0); await settle(); };

const long = "A subtitle that is much longer than one line of the window. ".repeat(4).trim();
const options = ["Afrikaans", "Albanian", "Amharic", "Arabic", "English", "French"].map(label => ({ label, value: label }));
let closed = 0;
openModal(() => C.h(Modal, { title: "Title", subtitle: long, onClose: () => closed++ },
    C.h(Divider), C.h(SearchableSelect, { options, value: "English", maxVisibleItems: 3 }),
    C.h(ChatBarButton, { tooltip: "Send", onClick() {} }, "S")));
await settle();

const row = nodes(modal()).find(x => x.dir === "row" && x.c?.some(c => text(c) === "✕"));
check("the title and the X share a row, the subtitle isn't in it", text(row), "Title✕");
check("the X keeps its size", nodes(row).find(x => x.click && text(x) === "✕").st.fixed, 1);
check("the subtitle is shown", text(modal()).includes(long), true);
check("a line keeps its height in a window that scrolls", nodes(modal()).find(x => x.st?.h === 1).st.fixed, 1);
check("a chat bar button has a colour under the mouse", nodes(modal()).find(x => x.al === "Send").hbg > 0, true);

await click("English");
const list = () => nodes(modal()).filter(x => x.click && options.some(o => o.label === text(x)) && x.st?.radius === 4).map(text);
check("the open list starts with the chosen entry when it would be left out", list(), ["English", "Afrikaans", "Albanian"]);
await click("✕");
check("the X closes", closed, 1);
done();
