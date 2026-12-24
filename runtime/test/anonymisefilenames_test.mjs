// AnonymiseFileNames on the desktop: which part of a file's name is left in the requests that upload and send it.
// All names here are made up. What counts as an ending: fileTypes_test.mjs.
import { bootCinder, bundle, check, done } from "./harness.mjs";

const saved = new Map();
bootCinder({ now: () => 1000, settingGet: (p, k) => saved.get(`${p}.${k}`), settingSet: (p, k, v) => { saved.set(`${p}.${k}`, v); return true; } });
const { default: Plugin } = await bundle("plugins/anonymiseFileNames/index.ts");
const store = Plugin.settings.store;
store.method = 1;   // Consistent
store.consistent = "file";
const upload = names => Plugin.httpRequest["POST /channels/:id/attachments"]({ files: names.map((filename, id) => ({ id: String(id), filename, file_size: 1 })) }, { path: "/channels/1/attachments" }).files.map(f => f.filename);
const send = names => Plugin.httpRequest["POST /channels/:id/messages"]({ content: "Anna 12.05.90", attachments: names.map((filename, id) => ({ id: String(id), filename })) }, { path: "/channels/1/messages" });

const names = ["Arztbrief 03.12.24", "Anna 12.05.90", "J.Smith", "Report 1.2.3", "Anna Svensson", ".anna", "Anna 12.05.90.pdf", "J.Smith.tar.gz", "Anna.7z.001", "Anna.foo"];
const want = ["file", "file", "file", "file", "file", "file", "file.pdf", "file.tar.gz", "file.7z.001", "file"];
check("the upload has no part of a name, a date or a version", upload(names), want);
check("the message names them the same way, and its text stays", send(names), { content: "Anna 12.05.90", attachments: want.map((filename, id) => ({ id: String(id), filename })) });
store.method = 0;
const [random] = upload(["Anna 12.05.90"]);
check("random letters only", [/^[0-9a-z]{7}$/.test(random), send(["Anna 12.05.90"]).attachments[0].filename === random], [true, true]);
store.method = 2;
check("the time only", /^\d+$/.test(upload(["Arztbrief 03.12.24"])[0]), true);
// settings.json can hold anything (edited by hand, an import, a newer or older version): what isn't known is Random, never the file's own name.
const raw = (key, text) => text === undefined ? saved.delete(`AnonymiseFileNames.${key}`) : saved.set(`AnonymiseFileNames.${key}`, text);
const made = /^[0-9bdfhjkmnpqrstvwxz]{7}\.pdf$/;
let n = 0;
for (const [key, texts] of [
    ["method", ["3", "7", "-1", "0.5", "1e400", '"Random"', '"1"', '"2"', '""', "null", "true", "false", "[]", "[1]", "{}", undefined]],
    ["randomisedLength", ["0", "-5", '"many"', '""', "null", "false", "{}", undefined]],
    ["anonymiseByDefault", ["true", "0", "1", '""', '"false"', '"off"', "null", "[]", undefined]],
]) {
    raw("method", "0"); raw("randomisedLength", undefined); raw("anonymiseByDefault", undefined);
    for (const text of texts) {
        raw(key, text);
        const own = `Letter Alice ${n++}.pdf`, [up, marked] = upload([own, `SPOILER_${own}`]);
        const sent = send([own]).attachments[0].filename, held = Plugin.httpGuards["POST /channels/:id/attachments"]({ files: [{ filename: own }] });
        check(`${key} ${text ?? "missing"}: a random name, in the upload and in the message`, [made.test(up), marked.startsWith("SPOILER_") && made.test(marked.slice(8)), sent === up, held], [true, true, true, true]);
    }
    raw(key, undefined);
}
raw("method", "1");
for (const text of ["7", "{}", "true", '""']) {
    raw("consistent", text);
    check(`consistent ${text}: a random name`, made.test(upload([`Letter Alice ${n++}.pdf`])[0]), true);
}
raw("method", "0"); raw("randomisedLength", "1000000000");
check("a length nobody can want ends at 200", upload(["Letter Alice.txt"])[0].length, 204);
raw("randomisedLength", "3");
check("a length of 3 is kept", /^[0-9a-z]{3}\.txt$/.test(upload(["Letter Alice.txt"])[0]), true);
raw("anonymiseByDefault", "false");
check("switched off, the name stays", [upload(["Letter Alice.pdf"])[0], Plugin.httpGuards["POST /channels/:id/attachments"]({ files: [{ filename: "a" }] })], ["Letter Alice.pdf", false]);
done();
