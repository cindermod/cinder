// Node test: the icon of a toast. The host's toast knows three kinds, as numbers (core/toast.h: 0 message, 1 success,
// 2 failure). Plugins and Cinder's own code name them in words: each word must arrive as its number, whoever says it.
// Run: node runtime/test/toastkinds_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const N_OF = { success: 1, failure: 2, critical: 2, error: 2 };   // every other word: 0, a message without an icon
const toasts = [];
const last = () => toasts.at(-1);
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, toast: (text, kind) => { toasts.push([text, kind]); return true; },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }), composerAtEnter: () => true,
}, { allowErrors: /Listener encountered|listener failed|boom/ });
const [{ Toasts, showToast }] = await bundle(["js/@webpack/common.js", { ts: `
    import definePlugin from "@utils/types";
    export const Guard = definePlugin({ name: "Guard", description: "d", authors: [], protects: "secrets",
        onBeforeMessageSend() { throw new Error("boom"); }, onBeforeMessageEdit() { throw new Error("boom"); } });
` }], { imports: BOOT_IMPORTS });
C.sync();

// ---- plugins: every type and variant Vencord has -------------------------------------------------
check("Vencord's types", Object.values(Toasts.Type), ["message", "success", "failure", "custom", "clip", "link", "forward", "bookmark", "clock"]);
for (const type of [...Object.values(Toasts.Type), "error", "critical", "default", "info", "warning", "toString", "constructor", ""]) {
    const want = N_OF[type] === undefined || !Object.hasOwn(N_OF, type) ? 0 : N_OF[type];
    showToast("a", type);
    check(`showToast(text, "${type}")`, last(), ["a", want]);
    showToast({ text: "b", variant: type });
    check(`showToast({ variant: "${type}" })`, last(), ["b", want]);
    Toasts.show(Toasts.create("c", type));
    check(`Toasts.show(create(text, "${type}"))`, last(), ["c", want]);
    globalThis.__native.toast("d", type);
    check(`__native.toast(text, "${type}")`, last(), ["d", want]);
}
showToast("plain");
check("without a type: a message", last(), ["plain", 0]);
Toasts.show("only text");
check("Toasts.show with only a text", last(), ["only text", 0]);
for (const kind of [0, 1, 2]) {
    globalThis.__native.toast("n", kind);
    check(`the number ${kind} stays`, last(), ["n", kind]);
}
for (const kind of [undefined, null, {}, true]) {
    globalThis.__native.toast("n", kind);
    check(`${JSON.stringify(kind)}: a message`, last(), ["n", 0]);
}
check("the host's answer comes back", globalThis.__native.toast("x"), true);

// ---- Cinder's own notes: what couldn't be sent has the failure icon -------------------------------
const body = JSON.stringify({ content: "hello", nonce: "1" });
toasts.length = 0;
check("a protecting plugin fails at Enter: kept", C.preSend("hello", "1") !== "", true);
check("... one note, with the failure icon", [toasts.length, /^Not sent/.test(toasts[0]?.[0]), toasts[0]?.[1]], [1, true, 2]);
toasts.length = 0;
C.http("req:POST /channels/:id/messages", "/channels/1/messages", 0, body);
check("... on the request: the same", [toasts.length, /^Not sent/.test(toasts[0]?.[0]), toasts[0]?.[1]], [1, true, 2]);
toasts.length = 0;
C.http("req:PATCH /channels/:id/messages/:id", "/channels/1/messages/2", 0, body);
check("... an edit: the same", [toasts.length, /^Edit not saved/.test(toasts[0]?.[0]), toasts[0]?.[1]], [1, true, 2]);

// ---- copying: "Copied" only when it was ------------------------------------------------------------
const [clip, discord] = await bundle(["js/@utils/clipboard.js", "js/@utils/discord.js"]);
for (const m of [clip, discord]) for (const done of [true, undefined, false]) {
    toasts.length = 0;
    globalThis.__native.copy = () => done;
    m.copyWithToast("text", "Copied!");
    check(`copied: ${done}`, toasts.map(t => [t[0].split(".")[0], t[1]]), [done === false ? ["Could not copy the text", 2] : ["Copied!", 1]]);
}

// ---- a host without toasts still has none ----------------------------------------------------------
const D = bootCinder({ now: () => 1000, pluginEnabled: () => true }, { without: ["toast"] });
check("a host without toasts: the feature stays off", D.host.has("toast"), false);
done();
