// Message menu availability and a simulated file dialog. No local files or uploads.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

let held = false, enabled = true;
const picks = [], calls = [], transfers = [];
const C = bootCinder({
    pluginEnabled: () => enabled, now: () => 1000, changesHeld: () => held,
    settingGet: (_, key) => key === "welcomeSeen" ? "true" : undefined,
    openFile: (id, title) => { picks.push({ id, title }); },
    rest: (id, method, url, body) => { calls.push({ id, method, url, body }); return true; },
});
const [{ default: plugin }, { ChannelStore, PermissionStore, PermissionsBits: P }] = await bundle(["plugins/addAttachments/index.tsx", "@webpack/common"], { imports: BOOT_IMPORTS });
C.sync();
ok("AddAttachments started", plugin.started);
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const channel = (id, deny = 0n) => ({
    id, type: 0, guild_id: "10", permission_overwrites: [{ id: "10", type: 0, allow: "0", deny: String(deny) }],
});
const ready = id => flux("READY", {
    user: { id }, private_channels: [{ id: "77", type: 1, recipient_ids: ["2"] }],
    guilds: [{
        id: "10", owner_id: "9", roles: [{ id: "10", permissions: String(P.VIEW_CHANNEL | P.ATTACH_FILES | P.SEND_MESSAGES | P.SEND_MESSAGES_IN_THREADS) }],
        channels: [channel("100"), channel("101", P.ATTACH_FILES), channel("102", P.SEND_MESSAGES), channel("103", P.SEND_MESSAGES_IN_THREADS), channel("104", P.VIEW_CHANNEL)],
        threads: ["100", "101", "102", "103", "104"].map(parent_id => ({ parent_id, id: parent_id + "1", type: 11 })),
    }],
});
const rows = (channel_id, extra = {}) => {
    const message = { id: "66", author: { id: "1" }, channel_id, attachments: [], type: 0, ...extra };
    const menus = JSON.parse(C.messageMenus(JSON.stringify(message)));
    return menus.find(m => m.plugin === "AddAttachments")?.add ?? [];
};
const click = row => C.menuAction("AddAttachments", row.id);
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
ready("1");
const available = id => rows(id).length;
check("private conversation and unknown channel", [available("77"), available("404")], [1, 0]);
check("the posting helper requires view permission, independent of attachments",
    ["100", "101", "102", "103", "104", "404"].map(id => PermissionStore.canSendMessages(ChannelStore.getChannel(id))),
    [true, true, false, true, false, false]);
check("text channels need view, post and attach", ["100", "101", "102", "103", "104"].map(available), [1, 0, 0, 1, 0]);
check("threads use the parent's overwrites and the thread posting bit", ["1001", "1011", "1021", "1031", "1041"].map(available), [1, 0, 1, 0, 0]);
for (const type of [10, 11, 12]) {
    flux("THREAD_CREATE", { id: "200", parent_id: "102", guild_id: "10", type });
    check("posting allowed only in thread " + type, available("200"), 1);
}
flux("CHANNEL_DELETE", { id: "102" });
check("missing parent", available("200"), 0);
check("only my own messages", rows("100", { author: { id: "2" } }), []);
check("system message", rows("100", { type: 7 }), []);
check("voice note", rows("100", { flags: 1 << 13 }), []);
check("reply with room", rows("100", { type: 19, attachments: Array(9).fill({}) }).length, 1);
check("attachment limit", rows("100", { attachments: Array(10).fill({}) }), []);
held = true;
check("ambiguous login", rows("100"), []);
held = false;

const old = rows("100")[0];
flux("CHANNEL_UPDATE", channel("100", P.ATTACH_FILES));
click(old);
check("lost permission while the menu was open", picks, []);
flux("CHANNEL_UPDATE", channel("100"));

const pick = () => {
    click(rows("100")[0]);
    const file = picks.shift();
    check("open the picker", file?.title, "Add an attachment");
    return async (name = "fixture.txt") => {
        globalThis.__cinderFileDone(file.id, name, "", new ArrayBuffer(4));
        await settle();
    };
};
const restart = () => { enabled = false; C.sync(); enabled = true; C.sync(); };
await pick()("");
const switched = pick();
ready("2");
await switched();
ready("1");
const disabled = pick();
restart();
await disabled();
const changed = pick();
flux("CHANNEL_UPDATE", channel("100", P.SEND_MESSAGES));
await changed();
check("cancel, login change, restart or lost permission discard the selection", calls, []);
flux("CHANNEL_UPDATE", channel("100"));

globalThis.fetch = async (url, opts) => { transfers.push([url, opts.method]); return { ok: true }; };
const answer = async (method, path, body) => {
    const req = calls.shift();
    check("request " + method, [req?.method, req?.url], [method, path]);
    C.restDone(req.id, 200, JSON.stringify(body), "");
    await settle();
    return req;
};
const path = "/channels/100/messages?around=66&limit=1";
const saved = [{ id: "66", author: { id: "1" }, attachments: [{ id: "7" }] }];
const slot = { attachments: [{ upload_url: "https://example.com/fixture", upload_filename: "example" }] };
await pick()();
restart();
await answer("GET", path, saved);
check("a restart while checking ownership stops before the slot request", calls, []);
await pick()();
await answer("GET", path, saved);
flux("CHANNEL_UPDATE", channel("100", P.ATTACH_FILES));
await answer("POST", "/channels/100/attachments", slot);
check("lost permission before upload", [calls, transfers], [[], []]);
flux("CHANNEL_UPDATE", channel("100"));
await pick()();
await answer("GET", path, saved);
await answer("POST", "/channels/100/attachments", slot);
check("the valid selection is transferred once", transfers, [["https://example.com/fixture", "PUT"]]);
await answer("GET", path, saved);
const edit = await answer("PATCH", "/channels/100/messages/66", {});
check("the current attachment remains first", JSON.parse(edit.body).attachments.map(a => a.id), ["7", "2"]);
check("no extra requests", calls, []);
await pick()();
await answer("GET", path, saved);
await answer("POST", "/channels/100/attachments", slot);
restart();
await answer("GET", path, saved);
check("a restart during the final recheck stops the edit", calls, []);
done();
