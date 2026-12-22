// What is left of a message when no plugin that is on reads messages (definePlugin({ readsMessages })): which one it
// is, when, and by whom. Not what is in it: no text, files, embeds, stickers, polls or reactions, nobody it mentions,
// and nothing of a message it answers or forwards but its id. A field that isn't here stays with Discord.
export const HEAD = ["id", "channel_id", "guild_id", "type", "flags", "timestamp", "edited_timestamp", "nonce", "pinned", "webhook_id", "author", "member", "message_reference"];
export function head(m) {
    const out = { bare: true };
    for (const k of HEAD) if (m[k] !== undefined) out[k] = m[k];
    return out;
}
// What a plugin's code looks like when it reads them. build.mjs asks its author when it finds this.
export const READS = /\.(content|embeds|attachments|sticker_items|stickerItems|message_snapshots|messageSnapshots|referenced_message|reactions|getDraft|draftText)\b/;
// Routes and events that carry whole messages. Who changes those has to have them.
const ROUTE = /^[A-Z]+ \/(channels|guilds)\/:id\/(messages(\/:id|\/search|\/pins)?|pins)$/;
const some = (o, methods) => Object.keys(o ?? {}).filter(r => methods.test(r) && ROUTE.test(r));
export const carries = p => [...some(p.httpRequest, /^(POST|PATCH) /), ...some(p.httpResponse, /^(GET|POST|PATCH) /),
    ...Object.keys(p.gateway ?? {}).filter(t => t === "MESSAGE_CREATE" || t === "MESSAGE_UPDATE")];
// Discord's answers with whole messages in them, by the path of the request.
export const MESSAGES = /^\/(channels|guilds)\/\d+\/(messages(\/search|\/pins)?|pins|messages\/\d+)(\?|$)/;
// The same answer with only the heads: a message, a list, or a search ({ messages: [[message]] }).
export function heads(v) {
    if (Array.isArray(v)) return v.map(heads);
    if (!v || typeof v !== "object") return v;
    if (typeof v.id === "string" && v.author) return head(v);
    const out = {};
    for (const k of ["messages", "items", "message", "total_results", "has_more"]) if (v[k] !== undefined) out[k] = typeof v[k] === "object" ? heads(v[k]) : v[k];
    return Object.keys(out).length ? out : v.code !== undefined ? v : {};
}
// Any other answer: a message is known by its shape, wherever it stands (/users/@me/mentions, the first messages of
// threads, what comes next). The rest stays the very same object.
const isMessage = v => typeof v.id === "string" && !!v.author && typeof v.author === "object" && (typeof v.content === "string" || Array.isArray(v.attachments) || Array.isArray(v.embeds));
export function strip(v) {
    if (!v || typeof v !== "object") return v;
    if (!Array.isArray(v) && isMessage(v)) return head(v);
    let out = v;
    for (const k of Object.keys(v)) {
        const now = strip(v[k]);
        if (now === v[k]) continue;
        if (out === v) out = Array.isArray(v) ? v.slice() : { ...v };
        out[k] = now;
    }
    return out;
}
