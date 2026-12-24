// Node test: hooks in message accessories (@api/MessageAccessories, js/cinder.js withHooks): each message and each
// accessory has a state of its own, which stays with its message. Run: node runtime/test/accessory_state_test.mjs
// (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const slots = new Map();
const C = bootCinder({ now: () => 1000, pluginEnabled: () => true, uiSet: (slot, json) => slots.set(slot, json) });
const [{ renderAll }, { addMessageAccessory, removeMessageAccessory }] = await bundle(["cinder/ui", "@api/MessageAccessories"]);
const { h, useState, useEffect } = C;
const gateway = (type, d) => C.flux(type, JSON.stringify({ op: 0, t: type, d }));
const message = id => ({ id, channel_id: "c1", content: "x", type: 0, timestamp: "2026-01-01T00:00:00Z", author: { id: "2", username: "u" } });

gateway("READY", { user: { id: "1", username: "me" }, users: [], guilds: [{ id: "g1", channels: [{ id: "c1", type: 0 }] }] });
C.setSelected("c1", "g1");
for (const id of ["101", "102"]) gateway("MESSAGE_CREATE", message(id));

const set = {}, gone = [];
function Hover({ id }) {
    const [over, setOver] = useState(false);
    set[id] = setOver;
    useEffect(() => () => gone.push(id), []);
    return h("div", {}, `${id} ${over ? "hovered" : "plain"}`);
}
addMessageAccessory("first", ({ message }) => h(Hover, { id: `a${message.id}` }), 1);
addMessageAccessory("second", ({ message }) => {   // hooks of the accessory itself, as Vencord allows
    const [n, setN] = useState(0);
    set[`b${message.id}`] = setN;
    return h("span", {}, `b${message.id} n${n}`);
}, 2);
const shown = () => { renderAll(); return ["101", "102", "103"].map(id => (slots.get(`message:${id}`) || "").match(/[ab]\d+ \w+/g)); };

check("both accessories on both messages", shown(), [["a101 plain", "b101 n0"], ["a102 plain", "b102 n0"], null]);
set.a102(true);
set.b101(n => n + 1);
check("a change stays, and is that message's and that accessory's", shown(), [["a101 plain", "b101 n1"], ["a102 hovered", "b102 n0"], null]);
gateway("MESSAGE_CREATE", message("103"));
check("a new message starts anew, the others keep theirs", shown(), [["a101 plain", "b101 n1"], ["a102 hovered", "b102 n0"], ["a103 plain", "b103 n0"]]);
removeMessageAccessory("first");
renderAll();
check("an accessory that goes takes its state along, and no other", [gone.splice(0), shown()[0]], [["a101", "a102", "a103"], ["b101 n1"]]);
C.setSelected("c2", "g1");
renderAll();
C.setSelected("c1", "g1");
check("so does a channel you leave", shown()[0], ["b101 n0"]);
removeMessageAccessory("second");
addMessageAccessory("second", ({ message }) => h("span", {}, `b${message.id} n${useState(7)[0]}`), 2);
check("the last one removed: nothing is left for the next one", shown()[1], ["b102 n7"]);
done();
