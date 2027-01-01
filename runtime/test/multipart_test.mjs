// Node test: multipart bodies through the real cinder.js and RestAPI, __native faked. Blob, File and
// FormData behave like the browser's; RestAPI sends a FormData (or a Blob, or Discord's
// `attachments` option) as multipart/form-data bytes with a content type core/rest.h accepts, and
// JSON as before; fetch takes a FormData or Blob body; ExpressionManager clones a sticker as
// Vencord does (the largest size under 512 KiB, one multipart POST). Run:
// node runtime/test/multipart_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

// Native side faked: rest requests are recorded and answered by `answer`, fetches likewise.
const rests = [], fetches = [], toasts = [];
let answer = () => [200, "{}", ""];
let fetchAnswer = () => [200, {}, new ArrayBuffer(0)];
const stored = new Map();
// QuickJS has no Blob, File or FormData: cinder.js brings its own.
delete globalThis.Blob; delete globalThis.File; delete globalThis.FormData;
let held = false, pickedAudio, holdEdit, holdUpload;
const C = bootCinder({
    openFile: id => queueMicrotask(() => globalThis.__cinderFileDone(id, "recording.ogg", "", pickedAudio.buffer)),
    changesHeld: () => held,
    now: () => Date.now(), pluginEnabled: () => true, toast: msg => { toasts.push(msg); },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url, body, contentType) => {
        rests.push({ method, url, body, contentType });
        const [st, b, err] = answer(method, url, body);
        const finish = () => queueMicrotask(() => globalThis.__cinderRestDone(id, String(st), b, err));
        if (holdEdit && method === "PATCH") holdEdit(finish);
        else finish();
        return true;
    },
    fetch: (id, method, url, headers, body) => {
        fetches.push({ method, url, headers: JSON.parse(headers), body });
        const [st, h, b] = fetchAnswer(method, url);
        const raw = "HTTP/1.1 " + st + "\r\n" + Object.entries(h).map(([k, v]) => `${k}: ${v}`).join("\r\n");
        const finish = () => queueMicrotask(() => globalThis.__cinderFetchDone(id, String(st), "", raw, b));
        if (holdUpload && method === "PUT") holdUpload(url, finish);
        else finish();
        return true;
    },
});
const [{ RestAPI }, { uploadFiles, sendFiles, addFilesToMessage, uploadSession }, { doClone }, { default: voice }] = await bundle(["js/cinder/rest.js", "js/@api/Upload.js", "plugins/expressionManager/index.tsx", "plugins/voiceMessages/index.ts"]);
const login = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "me" }, guilds: [] } }));
login("5");
C.sync?.();

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const latin1 = b => Buffer.from(b instanceof ArrayBuffer ? new Uint8Array(b) : b).toString("latin1");

// core/rest.h's rest_content_type_ok, for the content types RestAPI produces.
const typeOk = ct => /^multipart\/form-data; boundary=[0-9A-Za-z'()+_,\-./:=?]{1,70}$/.test(ct);

// A multipart body split into its parts: [{ headers, body }].
function parts(bytes, contentType) {
    const boundary = contentType.split("boundary=")[1];
    const text = latin1(bytes);
    const chunks = text.split(`--${boundary}`);
    const out = [];
    check("multipart: ends with the closing boundary", chunks[chunks.length - 1], "--\r\n");
    for (const c of chunks.slice(1, -1)) {
        const i = c.indexOf("\r\n\r\n");
        out.push({ headers: c.slice(2, i).split("\r\n"), body: c.slice(i + 4, -2) });
    }
    return out;
}

// ---- Blob, File, FormData
{
    const b = new Blob(["ab", new Uint8Array([0, 255]), new Blob(["c"])], { type: "Image/PNG" });
    check("Blob: size and type", [b.size, b.type], [5, "image/png"]);
    check("Blob: bytes", [...new Uint8Array(await b.arrayBuffer())], [97, 98, 0, 255, 99]);
    check("Blob: slice", await b.slice(1, -1).text(), "b\u0000\ufffd");
    check("Blob: bad type dropped", new Blob([], { type: "a\u0001" }).type, "");
    const f = new File(["x"], "a.txt", { type: "text/plain" });
    check("File: name, type, a Blob", [f.name, f.type, f instanceof Blob], ["a.txt", "text/plain", true]);
    const fd = new FormData();
    fd.append("a", "1");
    fd.append("a", "2");
    fd.append("f", b);
    fd.append("g", f, "renamed.txt");
    check("FormData: getAll", fd.getAll("a"), ["1", "2"]);
    check("FormData: a Blob becomes a File named blob", [fd.get("f") instanceof File, fd.get("f").name, fd.get("f").type], [true, "blob", "image/png"]);
    check("FormData: filename renames", fd.get("g").name, "renamed.txt");
    fd.set("a", "3");
    check("FormData: set keeps one", [...fd.keys()], ["a", "f", "g"]);
    check("FormData: set value", fd.get("a"), "3");
    fd.delete("f");
    check("FormData: delete", fd.has("f"), false);
}

// ---- RestAPI: JSON unchanged
{
    rests.length = 0;
    answer = () => [200, `{"id":"1"}`, ""];
    const r = await RestAPI.post({ url: "/channels/1/typing", body: { a: 1 } });
    check("RestAPI JSON: body text, no content type", [rests[0].body, rests[0].contentType], [`{"a":1}`, undefined]);
    check("RestAPI JSON: result", r.body, { id: "1" });
}

// ---- RestAPI: FormData (Vencord's sticker clone)
{
    rests.length = 0;
    answer = () => [201, `{"id":"9","name":"wave"}`, ""];
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 0xff]);
    const data = new FormData();
    data.append("name", "wave");
    data.append("file", new Blob([png], { type: "image/png" }));
    data.append("tags", "\u{1F47B}");
    data.append("description", "line1\nline2");
    const r = await RestAPI.post({ url: "/guilds/5/stickers", body: data });
    const q = rests[0];
    check("RestAPI form: POST to the path", [q.method, q.url], ["POST", "/guilds/5/stickers"]);
    check("RestAPI form: body is bytes", q.body instanceof Uint8Array, true);
    check("RestAPI form: content type allowed by core/rest.h", typeOk(q.contentType), true);
    check("RestAPI form: reqwest-shaped boundary", /boundary=[0-9a-f]{16}(-[0-9a-f]{16}){3}$/.test(q.contentType), true);
    const p = parts(q.body, q.contentType);
    check("RestAPI form: part headers", p.map(x => x.headers), [
        ['Content-Disposition: form-data; name="name"'],
        ['Content-Disposition: form-data; name="file"; filename="blob"', "Content-Type: image/png"],
        ['Content-Disposition: form-data; name="tags"'],
        ['Content-Disposition: form-data; name="description"'],
    ]);
    check("RestAPI form: file bytes exact", p[1].body, latin1(png));
    check("RestAPI form: text is UTF-8", Buffer.from(p[2].body, "latin1").toString("utf8"), "\u{1F47B}");
    check("RestAPI form: line breaks become CRLF", p[3].body, "line1\r\nline2");
    check("RestAPI form: result", r.body, { id: "9", name: "wave" });
}

// ---- RestAPI: names are escaped as browsers do
{
    rests.length = 0;
    const data = new FormData();
    data.append('a"b\nc', new File(["x"], 'q"\r.txt'));
    await RestAPI.post({ url: "/x", body: data });
    check("RestAPI form: quotes and line breaks escaped", parts(rests[0].body, rests[0].contentType)[0].headers[0],
        'Content-Disposition: form-data; name="a%22b%0D%0Ac"; filename="q%22%0D%0A.txt"');
}

// ---- RestAPI: Discord's attachments option (body becomes payload_json)
{
    rests.length = 0;
    await RestAPI.post({
        url: "/channels/7/messages",
        attachments: [{ name: "files[0]", file: new Blob(["hi"], { type: "text/plain" }), filename: "a.txt" }],
        body: { content: "cinder upload test" },
    });
    const p = parts(rests[0].body, rests[0].contentType);
    check("RestAPI attachments: file then payload_json", p.map(x => x.headers[0]), [
        'Content-Disposition: form-data; name="files[0]"; filename="a.txt"',
        'Content-Disposition: form-data; name="payload_json"',
    ]);
    check("RestAPI attachments: payload", JSON.parse(p[1].body), { content: "cinder upload test" });
}

// ---- RestAPI: a failed multipart request rejects like any other
{
    answer = () => [400, `{"code":50035,"message":"Invalid Form Body"}`, "HTTP 400"];
    const data = new FormData();
    data.append("name", "x");
    let err;
    try { await RestAPI.post({ url: "/guilds/5/stickers", body: data }); } catch (e) { err = e; }
    check("RestAPI form: error rejects with Discord's body", [err?.status, err?.body?.code], [400, 50035]);
}

// ---- fetch: FormData and Blob bodies
{
    fetches.length = 0;
    fetchAnswer = () => [200, {}, new ArrayBuffer(0)];
    const data = new FormData();
    data.append("k", "v");
    await fetch("https://example.com/up", { method: "POST", body: data });
    const f = fetches[0];
    check("fetch form: multipart content type", typeOk(f.headers["content-type"]), true);
    check("fetch form: body", parts(f.body, f.headers["content-type"]).map(x => x.body), ["v"]);
    await fetch("https://example.com/up", { method: "PUT", body: new Blob([new Uint8Array([1, 2])], { type: "image/gif" }) });
    check("fetch Blob: bytes and type", [[...fetches[1].body], fetches[1].headers["content-type"]], [[1, 2], "image/gif"]);
    fetchAnswer = () => [200, { "content-type": "image/png" }, new Uint8Array([5, 6, 7]).buffer];
    const blob = await (await fetch("https://example.com/a.png")).blob();
    check("fetch: blob() is a Blob", [blob instanceof Blob, blob.size, blob.type], [true, 3, "image/png"]);
}

// ---- @api/Upload takes File and Blob data
{
    rests.length = 0; fetches.length = 0;
    answer = () => [200, `{"attachments":[{"upload_url":"https://storage.example/u?sig=x","upload_filename":"up/1/a.png"}]}`, ""];
    fetchAnswer = () => [200, {}, new ArrayBuffer(0)];
    const out = await uploadFiles("7", [new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" })]);
    check("Upload: slot request names the file", JSON.parse(rests[0].body).files, [{ id: "0", filename: "a.png", file_size: 3, is_clip: false }]);
    check("Upload: PUT bytes with the File's type", [fetches[0].method, [...fetches[0].body], fetches[0].headers["content-type"]], ["PUT", [1, 2, 3], "image/png"]);
    check("Upload: attachment entry", out, [{ id: "0", filename: "a.png", uploaded_filename: "up/1/a.png" }]);
}

// A slot, PUT or message lookup can finish after a switch, even back to the same account.
{
    const files = [{ name: "a.png", data: new Uint8Array([1]) }];
    const stopped = promise => promise.then(() => false, e => /account/.test(e.message));
    const reset = () => { rests.length = 0; fetches.length = 0; };
    const slot = () => [200, JSON.stringify({ attachments: [{ upload_url: "https://storage.example/u", upload_filename: "up/a.png" }] }), ""];
    reset();
    const before = uploadSession();
    const pending = sendFiles("7", files);
    held = true; C.accountsChanged();
    held = false; C.accountsChanged();
    check("temporary overlap stops the slot", [await stopped(pending), before(), fetches.length, rests.length], [true, false, 0, 1]);

    reset();
    answer = slot;
    fetchAnswer = () => {
        queueMicrotask(() => { login("6"); login("5"); });
        return [200, {}, new ArrayBuffer(0)];
    };
    check("switch during PUT prevents the message", [await stopped(sendFiles("7", files)), fetches.length, rests.length], [true, 1, 1]);

    reset();
    answer = () => [200, JSON.stringify([{ id: "17", author: { id: "5" }, attachments: [] }]), ""];
    const editing = addFilesToMessage("7", "17", files);
    login("6");
    check("switch during lookup stops the edit", [await stopped(editing), fetches.length, rests.length], [true, 0, 1]);
    reset();
    check("another author's message cannot receive the file", [await stopped(addFilesToMessage("7", "17", files)), fetches.length, rests.length], [true, 0, 1]);
    login("5");
    fetchAnswer = () => [200, {}, new ArrayBuffer(0)];
    for (const edit of [false, true]) for (const status of [200, 400]) {
        reset();
        answer = (method, url) => {
            if (method === "GET") return [200, JSON.stringify([{ id: "17", author: { id: "5" }, attachments: [] }]), ""];
            if (url.endsWith("/attachments")) return slot();
            queueMicrotask(() => login("6"));
            return [status, JSON.stringify({ message: "old response" }), ""];
        };
        const result = edit ? addFilesToMessage("7", "17", files) : sendFiles("7", files);
        check(`drop stale ${edit ? "edit" : "send"} response (${status})`,
            [await stopped(result), rests.at(-1).method, fetches.length], [true, edit ? "PATCH" : "POST", 1]);
        login("5");
    }
    answer = () => [200, "{}", ""];
}

// The last step of an edit replaces every attachment. Finish the second upload
// first, keep its edit in flight, then let the first upload finish as well.
{
    const pending = [], writes = [];
    let saved = [{ id: "50" }], reads = 0, finishEdit;
    const upload = name => addFilesToMessage("7", "17", [{ name, data: "one" }]);
    const failed = p => p.then(() => false, () => true);
    const reply = data => [200, JSON.stringify(data), ""];
    answer = (method, url, body) => {
        if (method === "GET") {
            reads++;
            return reply([{ id: "17", author: { id: "5" }, attachments: saved }]);
        }
        if (method === "POST") {
            const name = JSON.parse(body).files[0].filename;
            return reply({ attachments: [{ upload_url: "https://storage.example/" + name, upload_filename: "up/" + name }] });
        }
        const { attachments } = JSON.parse(body);
        writes.push(attachments.map(a => a.filename ?? a.id));
        return reply({});
    };
    holdUpload = (url, finish) => pending.push({ url, finish });
    holdEdit = finish => { finishEdit = finish; };
    const a = upload("a.png"), b = upload("b.png");
    await settle();
    const finish = name => pending.find(p => p.url.endsWith(name)).finish();
    saved = [{ id: "51" }]; // another edit during upload
    finish("b.png");
    await settle();
    finish("a.png");
    await settle();
    check("only the first writer has read the new list", [reads, writes], [3, [["51", "b.png"]]]);
    saved.push({ id: "52" });
    holdEdit = holdUpload = null;
    finishEdit();
    await Promise.all([a, b]);
    check("the later edit keeps both previous attachments", writes[1], ["51", "52", "a.png"]);

    holdUpload = (url, finish) => { saved = Array.from({ length: 10 }, (_, i) => ({ id: String(i + 10) })); finish(); };
    check("the last free slot was taken during upload", [await failed(upload("c.png")), writes.length], [true, 2]);
    holdUpload = null;
    saved = undefined;
    const before = fetches.length;
    check("unknown list is not an empty list", [await failed(upload("d.png")), fetches.length, writes.length], [true, before, 2]);
    saved = [];
    await upload("e.png");
    check("another edit can follow a failed one", writes[2], ["e.png"]);
    answer = () => [200, "{}", ""];
}

// A recording interrupted before its first audio packet contains just the two headers.
{
    const head = [...Buffer.from("OpusHead"), 1, 1, 0, 0, 128, 187, 0, 0, 0, 0, 0];
    const tags = [...Buffer.from("OpusTags"), ...Array(8).fill(0)];
    const page = (data, sequence, flags) => {
        const bytes = new Uint8Array(28 + data.length);
        bytes.set(Buffer.from("OggS"));
        bytes[5] = flags;
        bytes[18] = sequence;
        bytes[26] = 1;
        bytes[27] = data.length;
        bytes.set(data, 28);
        return bytes;
    };
    pickedAudio = new Uint8Array([...page(head, 0, 2), ...page(tags, 1, 4)]);
    const before = [rests.length, fetches.length];
    const msg = await voice.commands[0].execute([], { channel: { id: "7" } });
    check("header-only recording gives local feedback", msg?.content.includes("audio"), true);
    check("header-only recording is never uploaded", [rests.length, fetches.length], before);
}

// ---- ExpressionManager: sticker clone as Vencord's doClone
{
    rests.length = 0; fetches.length = 0; toasts.length = 0;
    answer = () => [201, `{"id":"43","name":"wave"}`, ""];
    // 4096 and 2048 are too large (one by header, one by size), 1024 fits.
    fetchAnswer = (method, url) => {
        if (url.includes("size=4096")) return [200, { "content-type": "image/png", "content-length": String(600 * 1024) }, new ArrayBuffer(0)];
        if (url.includes("size=2048")) return [200, { "content-type": "image/png" }, new ArrayBuffer(513 * 1024)];
        return [200, { "content-type": "image/png" }, new Uint8Array([1, 2, 3, 4]).buffer];
    };
    // (the sticker as the clone dialog has it: fetched, with tags and description)
    await doClone("5", { id: "42", name: "wave", tags: "wave", description: "hi", format_type: 1 });
    await settle();
    check("clone: sizes tried", fetches.map(f => f.url.match(/size=(\d+)/)[1]), ["4096", "2048", "1024"]);
    const post = rests.find(r => r.method === "POST");
    check("clone: POST to the guild's stickers", post?.url, "/guilds/5/stickers");
    const p = parts(post.body, post.contentType);
    check("clone: fields as Vencord", p.map(x => x.headers[0]), [
        'Content-Disposition: form-data; name="name"',
        'Content-Disposition: form-data; name="file"; filename="blob"',
        'Content-Disposition: form-data; name="tags"',
        'Content-Disposition: form-data; name="description"',
    ]);
    check("clone: values", [p[0].body, [...Buffer.from(p[1].body, "latin1")], p[1].headers[1], p[2].body, p[3].body],
        ["wave", [1, 2, 3, 4], "Content-Type: image/png", "wave", "hi"]);
    check("clone: success toast", toasts.length > 0 && String(toasts.at(-1)).includes("Successfully cloned wave to your server!"), true);
}

done();
