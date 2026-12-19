// Discord's markdown for plugin elements (Vencord's Parser.parse from @webpack/common).
//
// Phoenix's plugin elements wrap a text run only as one run: a line made of runs in several styles
// is a row that doesn't wrap. So the blocks are drawn (code blocks, quotes, headings, -# subtext,
// lists) and a line takes a style only when all of it has that style (a line in **bold**);
// otherwise its markers are dropped and the words kept. Italic, underline, strikethrough and
// monospace have no style here, so they are text as well. Spoilers stay hidden as [spoiler], over
// several lines too. Quotes don't nest (as Discord's). Mentions, channels, roles (the guild from
// state.guildId or state.channelId), custom emoji, timestamps and masked links read as Discord
// shows them. Parser has Vencord's whole surface: every parse* (an array of nodes), the *ToAST ones
// (text nodes) and the rule tables (rules that never match: a port reads them without throwing).
import { ChannelStore, GuildStore, UserStore } from "cinder/stores";

const C = globalThis.__cinder;
const h = (...a) => C.h(...a);
const roleOf = (guildId, id) => GuildStore.getRole?.(guildId, id) ?? GuildStore.getGuild?.(guildId)?.roles?.[id];

const pad = n => String(n).padStart(2, "0");
const time = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
// Discord's <t:unix:style>: t, T, d, D, f (the default), F, R.
export function formatTimestamp(seconds, style = "f", now = Date.now()) {
    const d = new Date(seconds * 1000);
    if (isNaN(d)) return String(seconds);
    switch (style) {
        case "t": return time(d);
        case "T": return `${time(d)}:${pad(d.getSeconds())}`;
        case "d": return d.toLocaleDateString();
        case "D": return d.toDateString().slice(4);
        case "F": return `${d.toDateString()} ${time(d)}`;
        case "R": {
            const s = Math.round((d.getTime() - now) / 1000), a = Math.abs(s);
            if (!a) return "now";
            const [n, unit] = a < 60 ? [a, "second"] : a < 3600 ? [Math.round(a / 60), "minute"] : a < 86400 ? [Math.round(a / 3600), "hour"]
                : a < 2592000 ? [Math.round(a / 86400), "day"] : a < 31536000 ? [Math.round(a / 2592000), "month"] : [Math.round(a / 31536000), "year"];
            const amount = `${n} ${unit}${n === 1 ? "" : "s"}`;
            return s >= 0 ? `in ${amount}` : `${amount} ago`;
        }
        default: return `${d.toDateString().slice(4)} ${time(d)}`;
    }
}

// The words of a line: mentions and the like as Discord shows them, inline markers dropped.
// Kept pieces are marked with U+E000 (private use), which is taken out of the input first, so text
// can't fake a marker.
const MARK = "\uE000";
const guildOf = state => state?.guildId ?? (state?.channelId ? ChannelStore.getChannel(state.channelId)?.guild_id : undefined);
let missed = false;   // a mention, role or channel not known yet: that parse isn't cached
export function inlineText(text, state = {}) {
    const guildId = guildOf(state);
    const kept = [];   // inline code and escapes, put back after the markers are gone
    const keep = s => `${MARK}${kept.push(s) - 1}${MARK}`;
    let s = String(text).replaceAll(MARK, "\uFFFD")
        .replace(/`{1,2}([^`]+?)`{1,2}/g, (_, c) => keep(c))
        .replace(/\\([\\*_~`|<>#\[\]()-])/g, (_, c) => keep(c))
        .replace(/\|\|([\s\S]+?)\|\|/g, () => keep("[spoiler]"))
        .replace(/<@!?(\d+)>/g, (m, id) => { const u = UserStore.getUser(id); return ((u) || (missed = true), keep(u ? `@${u.globalName ?? u.global_name ?? u.username}` : "@unknown-user")); })
        .replace(/<@&(\d+)>/g, (m, id) => { const r = guildId && roleOf(guildId, id); return ((r) || (missed = true), keep(r ? `@${r.name}` : "@unknown-role")); })
        .replace(/<#(\d+)>/g, (m, id) => { const c = ChannelStore.getChannel(id); return ((c?.name) || (missed = true), keep(c?.name ? `#${c.name}` : "#unknown-channel")); })
        .replace(/<\/([\w -]+):\d+>/g, (_, name) => keep(`/${name}`))
        .replace(/<a?(:\w+:)\d+>/g, (_, name) => keep(name))
        .replace(/<t:(-?\d+)(?::([tTdDfFR]))?>/g, (_, sec, style) => keep(formatTimestamp(+sec, style)))
        .replace(/\[([^\]\n]+)\]\(<?(https?:\/\/[^\s)>]+)>?\)/g, (_, label) => label)
        .replace(/<(https?:\/\/[^\s>]+)>/g, (_, url) => keep(url))
        .replace(/@(everyone|here)\b/g, m => keep(m));
    // `_` and `__` only at word edges (a_b_ c stays), as Discord's; *, ** and ~~ anywhere.
    const markers = t => t
        .replace(/(\*\*\*|\*\*|~~|\*)(?=\S)([\s\S]*?\S)\1(?![\w*])/g, (_, m, body) => body)
        .replace(/(^|[^\w])(__|_)(?=\S)([\s\S]*?\S)\2(?!\w)/g, (_, pre, m, body) => pre + body);
    s = markers(markers(s));   // nested once
    return s.replace(new RegExp(`${MARK}(\\d+)${MARK}`, "g"), (_, i) => kept[+i]);
}

// A line wrapped in one style as a whole: that style, else none.
function lineStyle(line) {
    const m = line.match(/^(\*\*\*|\*\*)(?=\S)([\s\S]*\S)\1$/);
    if (m && !m[2].includes(m[1])) return { fontWeight: 700 };
    return undefined;
}

const MUTED = "var(--text-muted)";

// Spoilers over several lines (a line's own are hidden by inlineText): hidden before the text is cut
// into lines; code blocks keep their bars.
function hideSpoilers(text) {
    return text.split(/(```[\s\S]*?```)/).map((part, k) => k % 2 ? part
        : part.replace(/\|\|([^|]*\n[\s\S]*?)\|\|/g, "||spoiler||")).join("");
}

// Vencord's Parser.parse(content, inline?, state?): an array of nodes (one element: the blocks in a
// column, or the inline run). inline: one run of text, no blocks.
// Cards render often: a parse is kept (the last 256) unless it can change: a timestamp (relative
// ones count), or a mention, role or channel not known yet.
const cache = new Map();
export function parse(content, inline = false, state = {}) {
    const text = hideSpoilers(String(content ?? ""));
    const key = `${inline ? 1 : 0}|${guildOf(state) ?? ""}|${text}`;
    const hit = cache.get(key);
    if (hit) return hit;
    missed = false;
    const out = inline ? [h("span", {}, inlineText(text.replace(/\n+/g, " "), state))]
        : [h("div", { style: { display: "flex", flexDirection: "column", gap: 2 } }, blocks(text, state, false))];
    if (!missed && !/<t:-?\d/.test(text)) {
        if (cache.size >= 256) cache.delete(cache.keys().next().value);
        cache.set(key, out);
    }
    return out;
}

function blocks(text, state, inQuote) {
    const out = [];
    const lines = text.split("\n");
    let para = [];
    let list = null;   // the ordered list being read: { indent, next } (Discord numbers on from the first)
    const flush = () => {
        for (const l of para) {
            if (!l.trim()) continue;
            out.push(h("div", { style: lineStyle(l.trim()) ?? {} }, inlineText(l, state)));
        }
        para = [];
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let m;
        if ((m = line.match(/^\s*```(.*)$/))) {
            flush();
            list = null;
            let rest = m[1];
            const body = [];
            // A language only when the line ends after it (```js then a newline); else it is code.
            if (/^[\w+#.-]*\s*$/.test(rest)) rest = "";
            // The block ends at the next ``` anywhere; what follows it on that line goes on as text.
            for (;;) {
                const end = rest.indexOf("```");
                if (end >= 0) {
                    body.push(rest.slice(0, end));
                    const after = rest.slice(end + 3);
                    if (after.trim()) lines.splice(i + 1, 0, after);
                    break;
                }
                body.push(rest);
                if (++i >= lines.length) break;
                rest = lines[i];
            }
            out.push(codeBlock(body.join("\n")));
            continue;
        }
        // Quotes need the space ("> x"; ">:(" is text) and don't nest: inside one, > is text.
        if (!inQuote && (m = line.match(/^>>> (.*)$/))) {
            flush();
            list = null;
            out.push(quote([m[1], ...lines.slice(i + 1)], state));
            i = lines.length;
            continue;
        }
        if (!inQuote && (m = line.match(/^> (.*)$/))) {
            flush();
            list = null;
            const quoted = [m[1]];
            while (i + 1 < lines.length && /^> /.test(lines[i + 1])) quoted.push(lines[++i].slice(2));
            out.push(quote(quoted, state));
            continue;
        }
        if ((m = line.match(/^(#{1,3}) (.+)$/))) {
            flush();
            list = null;
            out.push(h("div", { style: { fontSize: [24, 20, 16][m[1].length - 1], fontWeight: 700 } }, inlineText(m[2], state)));
            continue;
        }
        if ((m = line.match(/^-# (.+)$/))) {
            flush();
            list = null;
            out.push(h("div", { style: { fontSize: 12, color: MUTED } }, inlineText(m[1], state)));
            continue;
        }
        if ((m = line.match(/^(\s*)[-*] (.+)$/))) {
            flush();
            out.push(h("div", { style: { paddingLeft: 8 + Math.min(m[1].length, 8) * 4 } }, "• " + inlineText(m[2], state)));
            continue;
        }
        if ((m = line.match(/^(\s*)(\d{1,9})\. (.+)$/))) {
            flush();
            if (!list || list.indent !== m[1].length) list = { indent: m[1].length, next: +m[2] };
            out.push(h("div", { style: { paddingLeft: 8 + Math.min(m[1].length, 8) * 4 } }, `${list.next++}. ` + inlineText(m[3], state)));
            continue;
        }
        list = null;
        para.push(line);
    }
    flush();
    return out;
}

const codeBlock = text => h("div", { style: { background: "var(--background-tertiary, #1e1f22)", padding: 8, borderRadius: 4, whiteSpace: "pre" } },
    text.replace(/^\n+|\n+$/g, "") || " ");

function quote(lines, state) {
    return h("div", { style: { display: "flex", flexDirection: "row", gap: 8 } },
        h("div", { style: { width: 4, borderRadius: 4, background: "var(--background-modifier-accent, #4e5058)" } }),
        h("div", { style: { display: "flex", flexDirection: "column", gap: 2 } }, blocks(lines.join("\n"), state, true)));
}

// Vencord's Parser surface. The variants Discord gives other rule sets render as parse does here;
// the one-line ones (topics, embed titles, replies, statuses) default to inline.
const inlineFirst = (c, inline, state) => parse(c, inline ?? true, state);
const blockFirst = (c, inline, state) => parse(c, inline ?? false, state);
// *ToAST: simple-markdown-like nodes; here one text node with the words.
const toAST = (c, inline, state) => [{ type: "text", content: inlineText(hideSpoilers(String(c ?? "")).replace(/\n+/g, inline === false ? "\n" : " "), state) }];
const RULE_NAMES = ["newline", "paragraph", "escape", "blockQuote", "link", "autolink", "url", "strong", "em", "u", "s", "inlineCode",
    "codeBlock", "spoiler", "text", "br", "heading", "subtext", "list", "mention", "roleMention", "channelMention", "emoji",
    "customEmoji", "timestamp", "commandMention", "highlight"];
// Rules a port can read and call: they never match, so nothing is parsed with them.
const rules = () => Object.freeze(Object.fromEntries(RULE_NAMES.map((name, order) => [name, Object.freeze({
    order, match: () => null, parse: capture => ({ content: capture?.[0] ?? "" }),
    react: node => String(node?.content ?? ""), html: node => String(node?.content ?? "").replace(/[&<>"]/g, ch => `&#${ch.charCodeAt(0)};`),
})])));

export const Parser = {
    parse, parseTopic: inlineFirst, parseEmbedTitle: inlineFirst, parseEmbedTitleWithoutLinks: inlineFirst,
    parseInlineReply: inlineFirst, parseVoiceChannelStatus: inlineFirst, parseForumPostMostRecentMessage: inlineFirst,
    parseGuildVerificationFormRule: blockFirst, parseGuildEventDescription: blockFirst,
    parseAutoModerationSystemMessage: blockFirst, parseForumPostGuidelines: blockFirst,
    parseToAST: toAST, parseTopicToAST: toAST, parseEmbedTitleToAST: toAST, parseEmbedTitleWithoutLinksToAST: toAST,
    parseInlineReplyToAST: toAST, parseAutoModerationSystemMessageToAST: toAST,
    defaultRules: rules(), guildEventRules: rules(), notifCenterV2MessagePreviewRules: rules(), lockscreenWidgetMessageRules: rules(),
    reactParserFor: () => (c, inline, state) => parse(c, inline, state),
    astParserFor: () => toAST,
    inlineText,
};
