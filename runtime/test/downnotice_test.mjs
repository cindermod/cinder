// Node test: the notice for a protecting plugin that is on but not running (js/cinder.js downNotice). Each has an id of its
// own, a whole number from the one counter the Notices API (js/@api/Notices.js) takes its ids from, as core/notice_id.h wants
// them; clearing one leaves the other. Run: node runtime/test/downnotice_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done, noticeIdOk } from "./harness.mjs";

const notices = new Map(), shown = [], cleared = [], off = new Set();
let bar = true;
const C = bootCinder({
    pluginEnabled: n => !off.has(n),
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    noticeShow: (id, text) => { shown.push(id); if (bar) notices.set(id, String(text)); return bar; },
    noticeClear: id => { cleared.push(id); notices.delete(id); },
}, { allowErrors: /^Guard[AB] start: Error|bundle\.mjs/ });
globalThis.P = { fail: true };
const [, api] = await bundle([{ ts: `
import definePlugin from "@utils/types";
definePlugin({ name: "GuardA", description: "d", authors: [], protects: "a", start() { if (P.fail) throw new Error("boom: A"); } });
definePlugin({ name: "GuardB", description: "d", authors: [], protects: "b", start() { if (P.fail) throw new Error("boom: B"); } });
` }, { ts: `export { showNotice } from "@api/Notices";` }]);
C.sync();

const texts = () => [...notices.values()].map(t => t.split(" ")[0]).sort();
check("two plugins down: two notices", texts(), ["GuardA", "GuardB"]);
check("... each with an id the core takes, and not the same", [shown.every(noticeIdOk), new Set(shown).size], [true, 2]);
check("the fake takes what the core takes, nothing else", [globalThis.__native.noticeShow("cinder-down-GuardA", "t", "", 4), globalThis.__native.noticeShow(0, "t", "", 4), globalThis.__native.noticeShow(1.5, "t", "", 4)], [false, false, false]);
api.showNotice("a notice of a plugin's own");
check("a notice of the Notices API has another id again", [shown.length, new Set(shown).size, noticeIdOk(shown.at(-1))], [3, 3, true]);
notices.delete(shown.at(-1));

off.add("GuardA"); C.syncOne("GuardA");
check("GuardA switched off: its notice is gone, GuardB's stays", texts(), ["GuardB"]);
check("... only its own id was cleared", cleared, [shown[0]]);
off.add("GuardB"); C.syncOne("GuardB");
check("and GuardB's too", [texts(), cleared], [[], [shown[0], shown[1]]]);

// The bar turns out to be one Cinder can't use: the warning isn't lost
{
    const said = [], { notify } = globalThis.__native;
    globalThis.__native.notify = (title, body) => !!said.push(body.split(" ")[0]);
    off.clear(); C.syncOne("GuardA"); C.syncOne("GuardB");
    const [a, b] = shown.slice(-2);
    C.noticeOff(String(a)); C.noticeOff(String(a)); C.noticeOff("999999");
    check("the bar goes off: its warning comes as a notification, once", said, ["GuardA"]);
    const before = cleared.length;
    off.add("GuardA"); C.syncOne("GuardA");
    check("... and is not in the bar any more, the other one's is", [cleared.length - before, texts().includes("GuardB")], [0, true]);
    off.add("GuardB"); C.syncOne("GuardB");
    check("... which goes as before", cleared.splice(2), [b]);
    notices.clear();
    globalThis.__native.notify = notify;
}

bar = false;   // (no notice bar on this build, or it went off)
{
    const said = [], { notify, noticeShow } = globalThis.__native;
    globalThis.__native.notify = (title, body) => !!said.push([title, body]);
    off.delete("GuardA"); C.syncOne("GuardA");
    check("without the bar a warning comes as a notification", [said.length, said[0][0], said[0][1].startsWith("GuardA failed to start, so Cinder holds back")], [1, "Cinder", true]);
    off.add("GuardA"); C.syncOne("GuardA");
    check("... nothing was shown in the bar, so nothing is cleared", [cleared.length, noticeIdOk(shown.at(-1)), said.length], [2, true, 1]);
    delete globalThis.__native.noticeShow;
    off.delete("GuardA"); C.syncOne("GuardA");
    check("a host without the call: the same", [said.length, said[1][1] === said[0][1]], [2, true]);
    off.add("GuardA"); C.syncOne("GuardA");
    Object.assign(globalThis.__native, { notify, noticeShow });
}
done();
