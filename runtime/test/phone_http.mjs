// Discord's HTTPUtils for the phone tests, as far as Cinder touches it: get, post, put, patch and del, alone and
// in HTTP, with a callback or a promise. The sign-in is added inside, and the answers carry it like Discord's do.
import { setTimeout as sleep } from "node:timers/promises";   // the global one is the runtime's

export const PATH = "../discord_common/js/packages/http-utils/HTTPUtils.tsx";
export const SECRET = /SECRET/;
const copy = body => { try { return body && JSON.parse(JSON.stringify(body)); } catch { return "unreadable"; } };
// answer({ method, url, query, body }) -> { status, body }, a promise for it, or undefined: the network failed
export function api(answer = () => ({ status: 200, body: {} })) {
    const sent = [];
    const make = method => (options, callback) => {
        if (typeof options === "string") options = { url: options };
        const { url, query, body } = options;
        sent.push({ method, url, query, body: copy(body), options });
        const request = { url: `https://discord.com/api/v9${url}`, header: { Authorization: "SECRET-TOKEN", ...options.headers } };
        const result = (async () => {
            const a = await answer(sent.at(-1));
            if (!a) throw Object.assign(new Error("SECRET-TOKEN network"), { request });
            const r = { ok: a.status < 300, status: a.status, body: a.body, text: a.body === undefined ? "" : JSON.stringify(a.body), headers: { "set-cookie": "SECRET-COOKIE", ...a.headers }, request, retryAfter: a.body?.retry_after };
            if (callback) callback({ hasErr: false, ...r });
            if (!r.ok) throw r;
            return r;
        })();
        if (callback) result.catch(() => { });
        return result;
    };
    const modules = {
        [PATH]: () => {
            const HTTP = { get: make("GET"), post: make("POST"), put: make("PUT"), patch: make("PATCH"), del: make("DELETE") };
            return { ...HTTP, HTTP, getAPIBaseURL: () => "https://discord.com/api/v9" };
        },
    };
    return { modules, sent, urls: () => sent.map(s => `${s.method} ${s.url}${s.query ? `?${typeof s.query === "string" ? s.query : new URLSearchParams(s.query)}` : ""}`) };
}
// The functions as Discord calls them. Questions go back and forth between the two engines meanwhile.
const pump = async p => { for (let i = 0; i < 12; i++) await p.settle(); };
export const http = (p, exports = p.discord.r(PATH).HTTP) => Object.fromEntries(["get", "post", "put", "patch", "del"].map(m => [m, (...a) => { const r = exports[m](...a); pump(p); return r; }]));
// Everything that goes between Discord's engine and the runtime, as text.
export function watch(p) {
    const crossed = [];
    p.host.from = (from => (s, id, name, args) => { const out = from(s, id, name, args); crossed.push(`${id} ${name} ${args} ${out ?? ""}`); return out; })(p.host.from);
    return crossed;
}
export const isOpen = async promise => await Promise.race([promise.then(() => "done", () => "failed"), sleep(20, "open")]) === "open";

// How Discord sends files (359.0, lib/uploader/CloudUpload.tsx). An upload is an object with the file's name, which is
// set again from the device when the upload starts, after a picture was converted: also after plugins have renamed it.
// The request that asks for a place names the file, the place Discord gives ends with that name, and the message
// says both. early: uploaded as soon as it is chosen, before the message is sent. own: the message takes the name from
// another field, which nobody can change. renamed: Discord's functions for messages have another name.
export const placed = ({ url, body }) => ({ status: 200, body: /\/attachments$/.test(url) ? { attachments: body.files.map((f, id) => ({ id, upload_url: `https://discord-attachments-uploads-prd.storage.googleapis.com/x?upload_id=${id + 1}`, upload_filename: `0c5e/${f.filename.replace(/ /g, "_")}` })) } : {} });
export function uploader({ early = false, own = false, renamed = false } = {}) {
    let HTTP;
    const upload = async (channel, f) => {
        if (f.uploadedFilename) return;
        f.filename = f.converted ?? f.device;
        const r = await HTTP().post({ url: `/channels/${channel}/attachments`, body: { files: [{ filename: f.filename, file_size: 1, id: "0" }] } });
        f.uploadedFilename = r.body.attachments[0].upload_filename;
        f.filename = f.converted ?? f.device;
    };
    const payload = files => files.map((f, i) => ({ id: String(i), filename: own ? f.converted ?? f.device : f.filename, uploaded_filename: f.uploadedFilename }));
    return {
        file: (device, more) => ({ filename: device, device, ...more }),
        // The user chooses it.
        choose: async (channel, f) => { if (early) await upload(channel, f); },
        payload, upload,
        modules: { "actions/MessageActionCreators.tsx": r => {
            HTTP = () => r(PATH).HTTP;
            return { default: {
                async sendMessage(channel, message, wait, options) {
                    const files = options?.attachmentsToUpload ?? [];
                    for (const f of files) await upload(channel, f);
                    return HTTP().post({ url: `/channels/${channel}/messages`, body: { content: message.content, attachments: files.length ? payload(files) : undefined } });
                }, _sendMessage() { },
                editMessage: (channel, id, { content }) => HTTP().patch({ url: `/channels/${channel}/messages/${id}`, body: { content } }),
                [renamed ? "getOptions" : "getSendMessageOptions"]() { },
            } };
        } },
    };
}
