// Files from plugins (Cinder only; Vencord plugins use Discord's upload UI, which Phoenix's
// renderer does not expose). Uploads follow Discord's own flow: ask for an upload slot over the
// API (through Phoenix's client, so its auth), PUT the bytes to the returned storage URL (a
// signed URL that needs no Discord auth), then send or edit a message that names the slot.
//
//   const file = await openFile({ title: "Choose a file" });   // { name, data } or null
//   await sendFiles(channelId, [file], "here you go");
//   await addFilesToMessage(channelId, messageId, [file]);      // your own message
// A file is { name, data: ArrayBuffer | Uint8Array | Blob | string, contentType? }, or a File.
import { RestAPI } from "cinder/rest";
import { onAccountsChange } from "cinder/accounts";
import { accountCertain, currentLogin } from "cinder/stores";

// A second account can connect and leave again while the file dialog is open.
let connection = {};
onAccountsChange(() => { if (!accountCertain()) connection = {}; });

export function uploadSession() {
    const login = currentLogin(), started = connection;
    const valid = accountCertain();
    return () => valid && login === currentLogin() && started === connection && accountCertain();
}

// Check on both success and failure. Neither messages nor errors belong to a later login.
function checkSession(current) {
    if (!current()) throw new Error("The upload stopped because the account changed, the login is uncertain or the edit was cancelled.");
}

const N = globalThis.__native;
const picks = new Map();
let seq = 0;

globalThis.__cinderFileDone = (id, name, error, bytes) => {
    const p = picks.get(id);
    if (!p) return;
    picks.delete(id);
    if (!p.current()) return p.resolve(null);
    if (error) p.reject(new Error(error));
    else p.resolve(name ? { name, data: bytes } : null);
};

/**
 * The system's "Open" dialog. Rejects when there is none. Resolves to { name, data: ArrayBuffer }, or null if cancelled or if
 * the login changed meanwhile. forUpload: false for a file that isn't sent to Discord: then the login doesn't matter.
 */
export function openFile({ title = "Choose a file", forUpload = true } = {}) {
    return new Promise((resolve, reject) => {
        const id = String(++seq);
        const current = forUpload ? uploadSession() : () => true;
        if (!current()) return resolve(null);
        picks.set(id, { resolve, reject, current });
        N.openFile(id, String(title));
    });
}

globalThis.__cinderFileSaved = (id, saved, error) => {
    const p = picks.get(id);
    if (!p) return;
    picks.delete(id);
    if (error) p.reject(new Error(error));
    else p.resolve(!!saved);
};

/** The system's "Save" dialog. Whether the file was saved: false if cancelled. */
export function saveFile({ name, data }, { title = "Save a file" } = {}) {
    return new Promise((resolve, reject) => {
        if (!N.saveFile) return reject(new Error("a file can't be saved from here"));
        const id = String(++seq);
        picks.set(id, { resolve, reject });
        N.saveFile(id, String(title), String(name), bytesOf(data));
    });
}

const TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", jfif: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", mp4: "video/mp4",
    webm: "video/webm", mov: "video/quicktime", mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav", txt: "text/plain", json: "application/json", pdf: "application/pdf" };

/** The content type for a file name, from its extension ("" when not known). */
export const contentTypeOf = name => {
    const ext = String(name).split(".").pop().toLowerCase();
    return Object.hasOwn(TYPES, ext) ? TYPES[ext] : "";
};

function bytesOf(data) {
    if (data instanceof Blob) return data._bytes;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return new TextEncoder().encode(String(data ?? ""));
}

/** Uploads files to a channel's storage. Returns the message attachment entries for them. */
export async function uploadFiles(channelId, files) {
    return uploadFilesWhile(channelId, files, uploadSession());
}

async function uploadFilesWhile(channelId, files, current) {
    try {
        checkSession(current);
        const list = files.map((f, i) => {
            if (f instanceof File) f = { name: f.name, data: f, contentType: f.type || undefined };
            return { f, bytes: bytesOf(f.data), id: String(i) };
        });
        const { body } = await RestAPI.post({
            url: `/channels/${channelId}/attachments`,
            body: { files: list.map(x => ({ id: x.id, filename: x.f.name, file_size: x.bytes.byteLength, is_clip: false })) },
        });
        checkSession(current);
        const slots = body?.attachments ?? [];
        if (slots.length !== list.length) throw new Error("Discord gave no upload slot for every file");
        await Promise.all(list.map(async (x, i) => {
            const ext = String(x.f.name).split(".").pop().toLowerCase();
            const r = await fetch(slots[i].upload_url, {
                method: "PUT",
                headers: { "content-type": x.f.contentType ?? TYPES[ext] ?? "application/octet-stream" },
                body: x.bytes,
            });
            if (!r.ok) throw new Error(`upload of ${x.f.name} failed (${r.status})`);
        }));
        return list.map((x, i) => ({
            id: x.id,
            filename: x.f.name,
            uploaded_filename: slots[i].upload_filename,
            ...(x.f.description ? { description: x.f.description } : {}),
            ...(x.f.extra ?? {}),
        }));
    } finally {
        checkSession(current);
    }
}

const nonce = () => String((BigInt(Date.now() - 1420070400000) << 22n));

/** Sends a message with files. `extra` is merged into the message body (e.g. { flags }). */
export async function sendFiles(channelId, files, content = "", extra = {}) {
    const current = uploadSession();
    try {
        const attachments = await uploadFiles(channelId, files);
        checkSession(current);
        const { body } = await RestAPI.post({
            url: `/channels/${channelId}/messages`,
            body: { content, nonce: nonce(), attachments, ...extra },
        });
        return body;
    } finally {
        checkSession(current);
    }
}

/**
 * Fetches one message from Discord. User accounts may not GET /channels/:id/messages/:id (that is
 * for bots: 403), so this asks for the message list around it and picks it out.
 */
export async function fetchMessage(channelId, messageId) {
    const { body } = await RestAPI.get({ url: `/channels/${channelId}/messages?around=${messageId}&limit=1` });
    const msg = Array.isArray(body) ? body.find(m => m?.id === messageId) : null;
    if (!msg) throw new Error("the message was not found");
    return msg;
}

const edits = new Map();
export const MAX_ATTACHMENTS = 10;

async function attachmentsForEdit(channelId, messageId, count, current) {
    checkSession(current);
    const msg = await fetchMessage(channelId, messageId);
    checkSession(current);
    if (msg.author?.id !== currentLogin().id) throw new Error("This message belongs to another account.");
    const { attachments } = msg;
    if (!Array.isArray(attachments) || attachments.some(a => !a?.id))
        throw new Error("Could not read the current attachments.");
    if (attachments.length + count > MAX_ATTACHMENTS)
        throw new RangeError("You cannot add more attachments to this message.");
    return attachments.map(a => ({ id: a.id }));
}

/** Adds files to one of your own messages, keeping its current attachments. */
export async function addFilesToMessage(channelId, messageId, files, canEdit) {
    const session = uploadSession();
    const current = () => session() && (!canEdit || canEdit());
    try {
        // Check ownership and capacity before sending any bytes.
        await attachmentsForEdit(channelId, messageId, files.length, current);
        checkSession(current);
        const added = await uploadFilesWhile(channelId, files, current);
        checkSession(current);

        // A PATCH replaces the whole list. Uploads can overlap, but read the latest list
        // and write it back in one turn per message, even if a previous edit failed.
        const key = `${channelId}/${messageId}`;
        const previous = edits.get(key);
        let release;
        const turn = new Promise(resolve => { release = resolve; });
        edits.set(key, turn);
        try {
            if (previous) await previous;
            const kept = await attachmentsForEdit(channelId, messageId, added.length, current);
            checkSession(current);
            const fresh = added.map((a, i) => ({ ...a, id: String(kept.length + 1 + i) }));
            const { body } = await RestAPI.patch({
                url: `/channels/${channelId}/messages/${messageId}`,
                body: { attachments: [...kept, ...fresh] },
            });
            return body;
        } finally {
            if (edits.get(key) === turn) edits.delete(key);
            release();
        }
    } finally {
        checkSession(current);
    }
}
