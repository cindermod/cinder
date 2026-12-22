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
done();
