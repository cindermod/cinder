// Files and pictures on the phone: the runtime's halves (runtime/host/features/files.pick.js, image.decode.js)
// against a stand-in for the system.
import { startPhone } from "./phone.mjs";
import { others } from "./phone_discord.mjs";
import { check, done } from "./harness.mjs";

const b64 = a => Buffer.from(a).toString("base64");
{   // ---- choosing a file ----
    const asked = [];
    const p = await startPhone({ system: others({ "files.pick": { open(...a) { asked.push(a); return true; } } }) });
    const { openFile } = p.shim("@api/Upload"), answer = (...a) => p.host.from(0, "files.pick", "done", JSON.stringify(a));
    const one = openFile({ title: "Pick one" }), two = openFile(), three = openFile();
    check("asks the system", asked.map(a => a[1]), ["Pick one", "Choose a file", "Choose a file"]);
    answer(asked[0][0], "a.bin", "", b64([0, 255, 128, 10]));
    answer(asked[1][0], "", "", "");
    answer(asked[2][0], "", "too large", "");
    const file = await one;
    check("the file, byte for byte", [file.name, [...new Uint8Array(file.data)]], ["a.bin", [0, 255, 128, 10]]);
    check("nothing chosen", await two, null);
    check("an error", await three.catch(e => e.message), "too large");
    const told = [];
    p.C.fileDone = (...a) => told.push(a);
    answer(asked[0][0], "again", "", "");
    answer("7", "never asked", "", "");
    check("a second answer is dropped, and one to no question", told, []);
}
{   // ---- the pixels of a picture ----
    let answer = { width: 1, height: 2, data: b64([1, 2, 3, 4, 5, 6, 7, 8]) }, got;
    const p = await startPhone({ system: others({ "image.decode": { decode(text) { got = [...Buffer.from(text, "base64")]; return answer; } } }) });
    const { decodeImage, loadImage } = p.shim("cinder/canvas"), bytes = new Uint8Array([9, 8, 7]);
    const image = decodeImage(bytes);
    check("the picture goes there, the pixels come back", [got, image.width, image.height, [...image.data]], [[9, 8, 7], 1, 2, [1, 2, 3, 4, 5, 6, 7, 8]]);
    check("a part of a larger buffer", (decodeImage(new Uint8Array([1, 2, 3, 4]).subarray(1, 3)), got), [2, 3]);
    check("a chosen file", (await loadImage({ data: bytes.buffer })).width, 1);
    const fails = value => { answer = value; try { decodeImage(bytes); return "decoded"; } catch { return "refused"; } };
    check("no picture, or pixels that don't fit it", [fails(null), fails({ width: 9, height: 9, data: b64([1]) }), fails({ width: 1, height: 1 })], ["refused", "refused", "refused"]);
}
{   // ---- petpet, from its normal file, needs both ----
    const system = without => others({ ...Object.fromEntries(["commands", "files.pick", "image.decode"].filter(f => f !== without).map(f => [f, new Proxy({}, { get: () => () => undefined })])) });
    const all = system();
    const p = await startPhone({ plugins: ["petpet"], system: all });
    check("runs where the system has both", p.status("petpet").state, "yes");
    delete all["image.decode"];
    const q = await startPhone({ plugins: ["petpet"], system: all });
    check("not where one is missing, and it says which", [q.status("petpet").state, q.status("petpet").missing], ["no", ["image.decode"]]);
}
{   // ---- VcNarrator, from its normal file, with the system's voices ----
    const said = [], voices = [{ name: "Samantha", voiceURI: "a", lang: "en-US", default: true }];
    const system = others({ speech: { voices: () => voices, speak(...a) { said.push(a); return true; }, stop() { said.push("stop"); return true; } } });
    const p = await startPhone({ plugins: ["vcNarrator"], system });
    check("it runs", [p.status("VcNarrator").state, p.status("VcNarrator").started], ["yes", true]);
    const native = globalThis.VencordNative.pluginHelpers.VcNarrator;
    check("the helpers of its native code", [Object.keys(native).sort(), native.voices(), native.speak("hello", null, 0.5, 2)], [["speak", "stop", "voices"], voices, true]);
    check("said", said, [["hello", null, 0.5, 2]]);
    p.setPlugin("VcNarrator", false);
    check("switched off: silence", said.at(-1), "stop");
    check("no other plugin has them", Object.keys(globalThis.VencordNative.pluginHelpers.TextReplace), []);
    delete system.speech;
    const q = await startPhone({ plugins: ["vcNarrator"], system });
    check("without it", [q.status("VcNarrator").state, q.status("VcNarrator").missing], ["no", ["speech"]]);
}
done();
