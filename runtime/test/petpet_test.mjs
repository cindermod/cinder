// Node test: petpet's options, as Vencord's: "image" (an attachment) is asked for with the system
// Open dialog when the command runs (@api/Commands) and read from UploadAttachmentStore as Vencord
// does; a file that is not an image gives Vencord's "Upload is not an image"; a cancelled dialog
// falls through to url / user and then "No Image specified!"; url, user, delay and resolution work
// as before. The GIF is drawn from the picked file's bytes and sent as petpet.gif; the upload is
// cleared afterwards. Run: node runtime/test/petpet_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const dialogs = [];        // Open dialog titles
let pick = null;           // what the next dialog answers: { name, bytes } or null (cancelled)
const decoded = [];        // first byte of every image decoded (frames: 0xf0, the picked file: its own)
const fetched = [];        // URLs fetched (GET)
const posts = [];          // REST requests
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)); };

const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    openFile: (id, title) => {
        dialogs.push(title);
        const p = pick;
        setImmediate(() => globalThis.__cinderFileDone(id, p ? p.name : "", "", p ? new Uint8Array(p.bytes).buffer : undefined));
    },
    fetch: (id, method, url) => {
        if (method === "GET") fetched.push(url);
        // The petpet frames (and avatars): an image whose first byte is 0xf0; storage PUTs: 200.
        setImmediate(() => globalThis.__cinderFetchDone(id, "200", "", "HTTP/1.1 200 OK", new Uint8Array([0xf0, 1, 2, 3]).buffer));
        return true;
    },
    decodeImage: buf => {
        decoded.push(new Uint8Array(buf)[0]);
        return { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4).fill(200).buffer };
    },
    rest: (id, method, url, body) => {
        posts.push({ method, url, body: body ? JSON.parse(body) : undefined });
        const answer = url.endsWith("/attachments")
            ? { attachments: [{ id: 0, upload_url: "https://storage.example/up", upload_filename: "up/petpet.gif" }] }
            : { id: "99" };
        setImmediate(() => globalThis.__cinderRestDone(id, 200, JSON.stringify(answer), ""));
        return true;
    },
});
const [{ default: Plugin }, { FluxDispatcher, UploadAttachmentStore, DraftType }] = await bundle(["plugins/petpet/index.ts", "@webpack/common"]);
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "5", username: "me" }, users: [{ id: "222222222222222222", username: "alice", avatar: "abc" }] } }));
C.sync();

const bot = [];
FluxDispatcher.subscribe("MESSAGE_CREATE", a => { if (a.message?.author?.id === "1" && a.message.flags === 64) bot.push(a.message.content); });
const run = async text => {
    dialogs.length = 0; decoded.length = 0; fetched.length = 0; posts.length = 0; bot.length = 0;
    const handled = C.runCommand(text, "10");
    await settle();
    return handled;
};
const sentGif = () => posts.find(p => p.url === "/channels/10/messages")?.body?.attachments?.map(a => a.filename);

check("Vencord's six options, image an attachment", Plugin.commands[0].options.map(o => [o.name, o.type]),
    [["delay", 4], ["resolution", 4], ["image", 11], ["url", 3], ["user", 6], ["no-server-pfp", 5]]);

pick = { name: "cat.png", bytes: [0xaa, 1, 2, 3] };
check("/petpet image is handled", await run("/petpet image"), true);
check("the Open dialog asks for the image", dialogs, ["/petpet image: Image attachment to use"]);
check("the picked file is drawn (frames and the file decoded)", decoded.filter(b => b === 0xaa).length, 1);
check("the GIF is sent as petpet.gif", sentGif(), ["petpet.gif"]);
check("no bot message", bot, []);
check("the upload is cleared afterwards", UploadAttachmentStore.getUploads("10", DraftType.SlashCommand), []);

await run("/petpet image: delay:40");
check("image: with a colon works too", [dialogs.length, sentGif()], [1, ["petpet.gif"]]);

pick = { name: "photo.JFIF", bytes: [0xaa, 9] };
await run("/petpet image");
check("a .jfif (JPEG, as browsers save them) is an image", [bot, sentGif()], [[], ["petpet.gif"]]);

pick = { name: "notes.txt", bytes: [0x41] };
await run("/petpet image");
check("not an image: Vencord's message, nothing sent", [bot, sentGif()], [["Upload is not an image"], undefined]);
check("not an image: the upload is cleared", UploadAttachmentStore.getUploads("10", DraftType.SlashCommand), []);

pick = null;
await run("/petpet image");
check("dialog cancelled, nothing else: Vencord's message", [bot, sentGif()], [["No Image specified!"], undefined]);
await run("/petpet image url:https://example.com/x.png");
check("dialog cancelled: falls through to url", [fetched.includes("https://example.com/x.png"), sentGif()], [true, ["petpet.gif"]]);

await run("/petpet url:https://example.com/y.png");
check("url: no dialog", [dialogs, fetched.includes("https://example.com/y.png"), sentGif()], [[], true, ["petpet.gif"]]);
await run("/petpet user:<@222222222222222222>");
check("user: their avatar as PNG at 2048", fetched.filter(u => u.includes("/avatars/222222222222222222/")), ["https://cdn.discordapp.com/avatars/222222222222222222/abc.png?size=2048"]);
await run("/petpet url:https://example.com/y.png delay:10");
check("delay below 20: Vencord's message", bot, ["Delay must be at least 20."]);
await run("/petpet");
check("no image option at all", [dialogs, bot], [[], ["No Image specified!"]]);

done();
