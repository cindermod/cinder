// Node test: a "copied" toast comes only after the copy worked, everywhere it is said. The host answers a
// copy with true, false or null (Linux: __cinder.copyDone says it later); older hosts answer nothing.
// Run: node runtime/test/copy_toast_test.mjs (needs npm install in runtime/tools).
import { setImmediate } from "node:timers/promises";   // (cinder.js puts its own timers in place of Node's)
import { bootCinder, bundle, check, done } from "./harness.mjs";

let answer = true, canToast = true;
const copied = [], toasts = [], notes = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, settingGet: () => undefined, settingSet: () => {},
    copy: (t, id) => { copied.push([t, id]); return answer; },
    toast: (t, kind) => { if (!canToast) return false; toasts.push([t, kind]); return true; },
    notify: (title, body) => { notes.push([title, body]); },
    appendDraftText: () => false,
});
const [U, D, W, { default: FileCopy }] = await bundle(["@utils/clipboard", "@utils/discord", "@webpack/common", "plugins/copyFileContents/index.tsx"]);
const M = { copyWithToast: U.copyWithToast, copyOld: D.copyWithToast, insertTextIntoChatInputBox: D.insertTextIntoChatInputBox, Clipboard: W.Clipboard };
const tick = () => setImmediate();
const taken = list => list.splice(0);

M.copyWithToast("a");
check("copied at once: the toast is there at once", taken(toasts), [["Copied to clipboard!", 1]]);
check("the text went to the host", copied.at(-1)[0], "a");
answer = undefined;
M.copyWithToast("a", "Done!");
check("a host that answers nothing counts as copied, as before", taken(toasts), [["Done!", 1]]);

answer = false;
for (const [name, fn] of [["copyWithToast", M.copyWithToast], ["@utils/discord copyWithToast", M.copyOld], ["insertTextIntoChatInputBox", M.insertTextIntoChatInputBox]]) {
    await fn("a");
    check(`${name}: a failed copy says so and nothing else`, taken(toasts), [["Couldn't copy to the clipboard", 2]]);
}

answer = null;
const p = M.copyWithToast("later");
await tick();
check("copied in a moment: no toast yet", taken(toasts), []);
C.copyDone(copied.at(-1)[1], "1", "");
await p;
check("... and then the toast", taken(toasts), [["Copied to clipboard!", 1]]);

const first = M.Clipboard.copy("1"), second = M.Clipboard.copy("2");
const [one, two] = copied.slice(-2).map(c => c[1]);
C.copyDone(two, "", "install xclip");
C.copyDone(one, "1", "");
check("each answer reaches its own copy", [await first, await second], [true, false]);
check("the failure says why", taken(toasts), [["Couldn't copy: install xclip", 2]]);
C.copyDone(one, "", "twice");
C.copyDone("999", "", "nobody");
check("an answer nobody waits for is ignored", taken(toasts), []);

// A slow attachment must not overwrite a later choice, even when its body
// is still being read after the response arrived.
{
    const pending = [];
    globalThis.fetch = () => new Promise(resolve => pending.push(resolve));
    const pick = name => {
        const children = [];
        FileCopy.contextMenus.message(children, { message: { attachments: [
            { filename: name + ".txt", url: "https://example.com/" + name, size: 2 },
        ] } });
        return children[0].props.action;
    };
    const login = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "test" }, guilds: [] } }));
    answer = true;
    taken(copied);
    login("1");
    const a = pick("first")();
    let finish;
    pending.shift()({ ok: true, text: () => new Promise(resolve => { finish = resolve; }) });
    await tick();
    const b = pick("second")();
    pending.shift()({ ok: true, text: () => "B" });
    await b;
    finish("A");
    await a;
    check("only the chosen file is copied", [taken(copied).map(c => c[0]), taken(toasts).length], [["B"], 1]);

    const old = pick("before");
    const next = old();
    login("2");
    pending.shift()({ ok: true, text: () => "old" });
    await next;
    old();
    check("a previous login cannot finish or start a copy", [taken(copied), pending.length], [[], 0]);

    const stopped = pick("last")();
    FileCopy.stop();
    pending.shift()({ ok: false, status: 404 });
    await stopped;
    check("no late copy or error after stopping", [taken(copied), taken(toasts), taken(notes)], [[], [], []]);
}

canToast = false;
answer = false;
await M.copyWithToast("a");
check("no toasts on this system: the failure is a notification", taken(notes), [["Cinder", "Couldn't copy to the clipboard"]]);

done();
