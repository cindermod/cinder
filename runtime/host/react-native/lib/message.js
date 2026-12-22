// A message as the client has it (MessageRecord), with the names Discord's API uses for its fields, which
// plugins expect. Only what is named here goes to the plugins: nothing of interactions, and no nonce. And while
// no plugin that is on reads messages, only its head (host/message.mjs).
import { head } from "../../message.mjs";

const when = v => v && typeof v.toISOString === "function" ? v.toISOString() : typeof v === "string" ? v : null;
const pick = (o, names) => {
    const out = {};
    for (const [name, ...others] of names) {
        const key = [name, ...others].find(k => o[k] !== undefined && typeof o[k] !== "function");
        if (key !== undefined) out[name] = o[key];
    }
    return out;
};
const list = (v, one) => Array.isArray(v) ? v.filter(Boolean).map(one) : [];

const user = u => u && pick(u, [["id"], ["username"], ["discriminator"], ["global_name", "globalName"], ["avatar"], ["bot"], ["system"], ["public_flags", "publicFlags"]]);
const media = m => m && pick(m, [["url"], ["proxy_url", "proxyURL"], ["width"], ["height"], ["content_type", "contentType"], ["placeholder"]]);
const attachment = a => pick(a, [["id"], ["filename"], ["title"], ["description"], ["size"], ["url"], ["proxy_url"], ["width"], ["height"], ["content_type"], ["flags"], ["duration_secs"], ["waveform"], ["ephemeral"]]);
const emoji = e => e && pick(e, [["id"], ["name"], ["animated"]]);
const embed = e => Object.assign(pick(e, [["type"], ["url"], ["title", "rawTitle"], ["description", "rawDescription"], ["color"], ["flags"], ["content_scan_version", "contentScanVersion"]]), {
    // The client keeps the text a second time, already parsed. The raw one is what Discord sent.
    ...e.rawTitle !== undefined ? { title: e.rawTitle } : null,
    ...e.rawDescription !== undefined ? { description: e.rawDescription } : null,
    ...when(e.timestamp) ? { timestamp: when(e.timestamp) } : null,
    ...e.image ? { image: media(e.image) } : null,
    ...e.video ? { video: media(e.video) } : null,
    ...e.thumbnail ? { thumbnail: media(e.thumbnail) } : null,
    ...e.author ? { author: pick(e.author, [["name"], ["url"], ["icon_url", "iconURL"], ["proxy_icon_url", "iconProxyURL"]]) } : null,
    ...e.provider ? { provider: pick(e.provider, [["name"], ["url"]]) } : null,
    ...e.footer ? { footer: pick(e.footer, [["text"], ["icon_url", "iconURL"], ["proxy_icon_url", "iconProxyURL"]]) } : null,
    fields: list(e.fields, f => pick(f, [["name", "rawName"], ["value", "rawValue"], ["inline"]])),
});
const sticker = s => pick(s, [["id"], ["name"], ["format_type"]]);
const reaction = r => Object.assign(pick(r, [["count"], ["count_details"], ["burst_count"], ["me"], ["me_burst"]]), { emoji: emoji(r.emoji) });
const reference = r => pick(r, [["type"], ["guild_id"], ["channel_id"], ["message_id"]]);

const body = m => Object.assign(pick(m, [["type"], ["content"], ["flags"], ["mention_roles", "mentionRoles"]]), {
    timestamp: when(m.timestamp), edited_timestamp: when(m.editedTimestamp),
    mentions: list(m.mentions, u => typeof u === "string" ? u : u.id),
    attachments: list(m.attachments, attachment), embeds: list(m.embeds, embed), sticker_items: list(m.stickerItems, sticker),
});

const whole = (m, channel) => Object.assign(body(m), pick(m, [["id"], ["channel_id"], ["pinned"], ["tts"], ["mention_everyone", "mentionEveryone"], ["webhook_id", "webhookId"]]), {
    author: user(m.author), reactions: list(m.reactions, reaction),
    ...channel && channel.guild_id ? { guild_id: channel.guild_id } : null,
    ...m.messageReference ? { message_reference: reference(m.messageReference) } : null,
    ...Array.isArray(m.messageSnapshots) && m.messageSnapshots.length ? { message_snapshots: list(m.messageSnapshots, s => ({ message: body(s.message) })) } : null,
});

export const messageOf = (cinder, m, channel) => cinder.contents() ? whole(m, channel) : head(whole(m, channel));
