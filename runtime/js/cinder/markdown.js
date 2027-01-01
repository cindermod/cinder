// Discord's markdown for plugin elements (Vencord's Parser.parse from @webpack/common).
//
// Phoenix's plugin elements wrap a text run only as one run: a line made of runs in several styles
// is a row that doesn't wrap. So the blocks are drawn (code blocks, quotes, headings, -# subtext,
// lists) and a line takes a style only when all of it has that style (a line in **bold**);
// otherwise its markers are dropped and the words kept. Italic, underline, strikethrough and
// monospace have no style here, so they are text as well. Spoilers stay hidden as [spoiler], over
// several lines and around code blocks too; an unclosed ``` is typed text. Quotes don't nest (as
// Discord's). Mentions, channels, roles (the guild from
// state.guildId or state.channelId), custom emoji, timestamps and masked links read as Discord
// shows them. Parser has Vencord's whole surface: every parse* (an array of nodes), the *ToAST ones
// (text nodes) and the rule tables (rules that never match: a port reads them without throwing).
import { graphemePrefix } from "cinder/graphemes";
import { ChannelStore, GuildStore, UserStore } from "cinder/stores";

const C = globalThis.__cinder;
const h = (...a) => C.h(...a);
const roleOf = (guildId, id) => GuildStore.getRole?.(guildId, id) ?? GuildStore.getGuild?.(guildId)?.roles?.[id];

const pad = n => String(n).padStart(2, "0");
const time = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
// Discord's <t:unix:style>: t, T, d, D, f (the default), F, s, S, R.
export function formatTimestamp(seconds, style = "f", now = Date.now()) {
    const d = new Date(seconds * 1000);
    if (isNaN(d)) return String(seconds);
    switch (style) {
        case "t": return time(d);
        case "T": return `${time(d)}:${pad(d.getSeconds())}`;
        case "d": return d.toLocaleDateString();
        case "s": return `${d.toLocaleDateString()} ${time(d)}`;
        case "S": return `${d.toLocaleDateString()} ${time(d)}:${pad(d.getSeconds())}`;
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
// One left-to-right pass picks the pieces that are kept as they are (inline code, escapes, <links>,
// spoilers, mentions, ...): where two could start, the leftmost wins, as in Discord's parser, so a
// <https://a\_b> link is shown as typed and `<@1>` stays code. Kept pieces are marked with U+E000
// (private use), taken out of the input first, so text can't fake a marker; then the style markers
// go. Every pattern's body stops at the next character that could end or restart it, so a line
// costs linear time however its markers are arranged (test/markdown_test.mjs times it).
const MARK = "";
const guildOf = state => state?.guildId ?? (state?.channelId ? ChannelStore.getChannel(state.channelId)?.guild_id : undefined);
let missed = false;   // a mention, role or channel not known yet: that parse isn't cached
const TOKEN = new RegExp([
    /`{1,2}([^`]+?)`{1,2}/.source,                       // 1 inline code
    /\\([\\*_~`|<>#\[\]()-])/.source,                    // 2 escape
    /<(https?:\/\/[^\s<>]+)>/.source,                    // 3 a link shown as typed
    /\|\|([\s\S]+?)\|\|/.source,                         // 4 spoiler
    /\[([^\[\]\n]+)\]\(<?https?:\/\/[^\s()<>\[\]]+>?\)/.source,   // 5 masked link: its label
    /<@!?(\d+)>/.source,                                 // 6 user
    /<@&(\d+)>/.source,                                  // 7 role
    /<#(\d+)>/.source,                                   // 8 channel
    /<\/([\w -]+):\d+>/.source,                          // 9 slash command
    /<a?(:\w+:)\d+>/.source,                             // 10 custom emoji
    /<t:(-?\d+)(?::([tTdDfFRsS]))?>/.source,               // 11, 12 timestamp
    /@(?:everyone|here)\b/.source,                       // @everyone / @here
].join("|"), "g");
function tokens(text, state, kept) {
    const keep = s => `${MARK}${kept.push(s) - 1}${MARK}`;
    const guildId = guildOf(state);
    return text.replace(TOKEN, (m, code, esc, link, spoiler, label, user, role, channel, command, emoji, sec, style) => {
        if (code !== undefined) return keep(code);
        if (esc !== undefined) return keep(esc);
        if (link !== undefined) return keep(link);
        if (spoiler !== undefined) return keep("[spoiler]");
        if (label !== undefined) return tokens(label, state, kept);   // the label's own markdown, not a link
        if (user !== undefined) {
            const u = UserStore.getUser(user);
            if (!u) missed = true;
            return keep(u ? `@${u.globalName ?? u.global_name ?? u.username}` : "@unknown-user");
        }
        if (role !== undefined) {
            const r = guildId && roleOf(guildId, role);
            if (!r) missed = true;
            return keep(r ? `@${r.name}` : "@unknown-role");
        }
        if (channel !== undefined) {
            const c = ChannelStore.getChannel(channel);
            if (!c?.name) missed = true;
            return keep(c?.name ? `#${c.name}` : "#unknown-channel");
        }
        if (command !== undefined) return keep(`/${command}`);
        if (emoji !== undefined) return keep(emoji);
        if (sec !== undefined) return keep(formatTimestamp(+sec, style));
        return keep(m);   // @everyone, @here
    });
}
// Style markers: the body can't hold its own marker (`**` in `**`, `*` in `*`), so it ends at the
// first one, which keeps the scan linear; nested styles come off on the second pass.
// As Discord's: *, **, *** and ~~ anywhere (a*b*c), not followed by another *; __ (underline)
// anywhere, not followed by another _; _ (italics) only at word edges (a_b_ c and snake_case stay).
const STARS = /(\*\*\*|\*\*|~~|\*)(?=\S)((?:(?!\1)[\s\S])*?(?!\1)\S)\1(?!\*)/g;
const UNDERLINE = /__((?:(?!__)[\s\S])+?)__(?!_)/g;
const ITALIC = /(^|[^\w])_(?=\S)((?:(?!_)[\s\S])*?(?!_)\S)_(?!\w)/g;
const markers = t => t.replace(STARS, (_, m, body) => body).replace(UNDERLINE, (_, body) => body).replace(ITALIC, (_, pre, body) => pre + body);
export function inlineText(text, state = {}) {
    const kept = [];
    const s = markers(markers(tokens(hideSpoilers(String(text).replaceAll(MARK, "�")), state, kept)));
    return s.replace(new RegExp(`${MARK}(\\d+)${MARK}`, "g"), (_, i) => kept[+i]);
}

// A line wrapped in one style as a whole: that style, else none.
function lineStyle(line) {
    const m = line.match(/^(\*\*\*|\*\*)(?=\S)([\s\S]*\S)\1$/);
    if (m && !m[2].includes(m[1])) return { fontWeight: 700 };
    return undefined;
}

const MUTED = "var(--text-muted)";

// Spoilers are hidden before the text is cut into lines (and by inlineText, for a direct call): each
// becomes ||spoiler||, which inlineText shows as [spoiler]. A scan, not a pattern: code blocks, inline code and
// escapes are stepped over (a || in them is text, for both ends of a spoiler), a spoiler may hold
// them, and an unclosed ``` or ` is just text.
const fenceEnd = (text, i) => { const e = text.indexOf("```", i + 3); return e < 0 ? -1 : e + 3; };
// Where the piece of text at i that can't hold a spoiler mark ends (a code block, inline code as
// inlineText reads it, an escape), or -1 when none starts there.
function skipAt(text, i) {
    if (text.startsWith("```", i)) { const e = fenceEnd(text, i); return e < 0 ? i + 3 : e; }
    if (text[i] === "\\") return Math.min(i + 2, text.length);
    if (text[i] === "`") {
        CODE_AT.lastIndex = i;
        const m = CODE_AT.exec(text);
        return m ? i + m[0].length : i + 1;
    }
    return -1;
}
const CODE_AT = /`{1,2}[^`]+?`{1,2}/y;   // inlineText's inline code, anchored
// Where the spoiler opened before `from` closes (the index of its ||), or -1.
function spoilerEnd(text, from) {
    for (let j = from; j < text.length;) {
        const e = skipAt(text, j);
        if (e >= 0) { j = e; continue; }
        if (text.startsWith("||", j)) return j;
        j++;
    }
    return -1;
}
// The first `max` characters. A spoiler that doesn't fit becomes ||spoiler||: cut in the middle it would
// have no end any more, and its beginning would be shown.
export function cutText(text, max) {
    let prefix;
    for (let i = 0; i < Math.min(max, text.length);) {
        const skip = skipAt(text, i);
        if (skip >= 0) { i = skip; continue; }
        if (!text.startsWith("||", i)) { i++; continue; }
        const e = spoilerEnd(text, i + 2);
        if (e < 0) break;
        // A combining mark after the closing bars can pull the last bar past the cut too.
        if (e + 2 > max || e + 2 > (prefix ??= graphemePrefix(text, max)).length) return text.slice(0, i) + "||spoiler||";
        i = e + 2;
    }
    return prefix ?? graphemePrefix(text, max);
}
// Discord marks an attachment by its flag or by the start of its file name.
export function isSpoilerAttachment(file) {
    return ((file?.flags ?? 0) & (1 << 3)) !== 0 || String(file?.filename ?? "").startsWith("SPOILER_");
}

export function hideSpoilers(text, replacement = "||spoiler||") {
    if (!text.includes("||")) return text;
    let out = "";
    for (let i = 0; i < text.length;) {
        const skip = skipAt(text, i);
        if (skip >= 0) {
            out += text.slice(i, skip);
            i = skip;
            continue;
        }
        if (text.startsWith("||", i)) {
            const e = spoilerEnd(text, i + 2);
            if (e < 0) { out += text.slice(i); break; }   // no closer outside code: nothing after opens one
            // Every spoiler, one-line ones too: its words are hidden anyway, and handed on as typed a
            // || in its code or escapes would end it early in inlineText.
            out += typeof replacement === "function" ? replacement() : replacement;
            i = e + 2;
            continue;
        }
        out += text[i++];
    }
    return out;
}

// Compare the URL Discord put on the embed with the one that was typed.
// A second, visible copy of the same address still gets its own preview.
export function spoilerLinkTest(text) {
    const visible = hideSpoilers(text, " ");
    if (text === visible) return () => false;
    const href = url => {
        try { return new URL(url).href; } catch { return url; }
    };
    const normalize = s => s.replace(/https?:\/\/[^\s<>|)]+/gi, href);
    const all = normalize(text), open = normalize(visible);
    return url => {
        if (!url) return false;
        const key = href(url);
        return (text.includes(url) || all.includes(key)) && !visible.includes(url) && !open.includes(key);
    };
}

// Vencord's Parser.parse(content, inline?, state?): an array of nodes (one element: the blocks in a
// column, or the inline run). inline: one run of text, no blocks.
// Cards render often: a parse is kept unless it can change: a timestamp (relative ones count), or
// a mention, role or channel not known yet. A known name changing (a rename, a deleted role) drops
// them all (the stores' namesVersion). The least recently used go first, past 256 parses or 512K
// characters of text; a text over 16K characters isn't kept. Each call gets its own array (the
// elements are shared: Cinder never changes an element once made).
const cache = new Map();   // key -> nodes, oldest use first
const CACHE_ITEMS = 256, CACHE_CHARS = 512 * 1024, CACHE_ONE = 16 * 1024;
let cacheNames = -1, cacheChars = 0;
const forget = key => { cacheChars -= key.length; cache.delete(key); };
export function parse(content, inline = false, state = {}) {
    const names = C.namesVersion?.() ?? 0;
    if (names !== cacheNames) { cache.clear(); cacheChars = 0; cacheNames = names; }
    const text = hideSpoilers(String(content ?? ""));
    const key = `${inline ? 1 : 0}|${guildOf(state) ?? ""}|${text}`;
    const hit = cache.get(key);
    if (hit) {
        cache.delete(key);   // to the back: just used
        cache.set(key, hit);
        return hit.slice();
    }
    missed = false;
    const out = inline ? [h("span", {}, inlineText(text.replace(/\n+/g, " "), state))]
        : [h("div", { style: { display: "flex", flexDirection: "column", gap: 2 } }, blocks(text, state, false))];
    if (!missed && !/<t:-?\d/.test(text) && key.length <= CACHE_ONE) {
        while (cache.size && (cache.size >= CACHE_ITEMS || cacheChars + key.length > CACHE_CHARS)) forget(cache.keys().next().value);
        cache.set(key, out);
        cacheChars += key.length;
    }
    return out.slice();
}
export const cacheStats = () => ({ items: cache.size, chars: cacheChars });

function blocks(text, state, inQuote) {
    const out = [];
    const lines = text.split("\n");
    let para = [];
    let list = null;   // the ordered list being read: { indent, next } (Discord numbers on from the first)
    // The last line with a ``` in it: a fence after it never closes, so it is typed text (Discord's).
    let lastFence = -1;
    for (let k = lines.length - 1; k >= 0; k--) if (lines[k].includes("```")) { lastFence = k; break; }
    const flush = () => {
        for (const l of para) {
            if (!l.trim()) continue;
            out.push(h("div", { style: lineStyle(l.trim()) ?? {} }, inlineText(l, state)));
        }
        para = [];
    };
    // Whether a ``` at `k` in `line` (line i) is closed: later on that line, or on a later line.
    const closes = (line, k) => line.indexOf("```", k + 3) >= 0 || lastFence > i;
    // A code block from the text after its opening ``` (on line i): read up to the next ``` (moving
    // i on), pushed; what follows the closing ``` on its line is returned.
    const fence = rest => {
        flush();
        list = null;
        const body = [];
        // A language only when the line ends right after it (```js then a newline); else it is code.
        if (/^[\w+#.-]*$/.test(rest)) rest = "";
        for (;;) {
            const end = rest.indexOf("```");
            if (end >= 0) {
                body.push(rest.slice(0, end));
                out.push(codeBlock(body.join("\n")));
                return rest.slice(end + 3);
            }
            body.push(rest);
            if (++i >= lines.length) break;
            rest = lines[i];
        }
        out.push(codeBlock(body.join("\n")));
        return "";
    };
    let i = 0;
    // Text where no block starts: after a closing ``` on the same line (Discord's block rules need a
    // line start). A ``` in it that closes still makes a code block, mid-line too.
    const textOnly = line => {
        for (let k; (k = line.indexOf("```")) >= 0 && closes(line, k);) {
            if (line.slice(0, k).trim()) para.push(line.slice(0, k));
            line = fence(line.slice(k + 3));
        }
        if (line.trim()) para.push(line);
    };
    for (; i < lines.length; i++) {
        const line = lines[i];
        let m;
        if ((m = line.match(/^\s*```(.*)$/)) && closes(line, line.indexOf("```"))) {
            textOnly(fence(m[1]));
            continue;
        }
        // Quotes need the space ("> x"; ">:(" is text), may be indented, and don't nest: inside one,
        // > is text.
        if (!inQuote && (m = line.match(/^ *>>> (.*)$/))) {
            flush();
            list = null;
            out.push(quote([m[1], ...lines.slice(i + 1)], state));
            i = lines.length;
            continue;
        }
        if (!inQuote && (m = line.match(/^ *> (.*)$/))) {
            flush();
            list = null;
            const quoted = [m[1]];
            for (let q; i + 1 < lines.length && (q = lines[i + 1].match(/^ *> (.*)$/)) && !/^ *>>> /.test(lines[i + 1]); i++) quoted.push(q[1]);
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
        textOnly(line);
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
// Rules a port can read, call and change (Discord's tables are plain objects): they never match, so
// nothing is parsed with them. Each table is its own copy.
const rules = () => Object.fromEntries(RULE_NAMES.map((name, order) => [name, {
    order, match: () => null, parse: capture => ({ content: capture?.[0] ?? "" }),
    react: node => String(node?.content ?? ""), html: node => String(node?.content ?? "").replace(/[&<>"]/g, ch => `&#${ch.charCodeAt(0)};`),
}]));

export const Parser = {
    parse, parseTopic: inlineFirst, parseEmbedTitle: inlineFirst, parseEmbedTitleWithoutLinks: inlineFirst,
    parseInlineReply: inlineFirst, parseVoiceChannelStatus: inlineFirst, parseForumPostMostRecentMessage: inlineFirst,
    parseGuildVerificationFormRule: blockFirst, parseGuildEventDescription: blockFirst,
    parseAutoModerationSystemMessage: blockFirst, parseForumPostGuidelines: blockFirst,
    parseToAST: toAST, parseTopicToAST: toAST, parseEmbedTitleToAST: toAST, parseEmbedTitleWithoutLinksToAST: toAST,
    parseInlineReplyToAST: toAST, parseAutoModerationSystemMessageToAST: toAST,
    defaultRules: rules(), guildEventRules: rules(), notifCenterV2MessagePreviewRules: rules(), lockscreenWidgetMessageRules: rules(),
    // Rule-table builders (Vencord's types): they give tables of the same never-matching rules, so a
    // port that builds its own parser from them gets one that renders as parse does.
    createReactRules: () => rules(),
    defaultReactRuleOptions: {},
    // One rule (it has match) goes in as `mention`; a table of rules is merged in.
    combineAndInjectMentionRule: (table, mention) => ({ ...(table ?? {}), ...(typeof mention?.match === "function" ? { mention } : mention ?? {}) }),
    reactParserFor: () => (c, inline, state) => parse(c, inline, state),
    astParserFor: () => toAST,
    inlineText,
};
