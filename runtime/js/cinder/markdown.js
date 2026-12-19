// Discord's markdown for plugin elements (Vencord's Parser.parse from @webpack/common).
//
// Phoenix's plugin elements wrap a text run only as one run: a line made of runs in several styles
// is a row that doesn't wrap. So the blocks are drawn (code blocks, quotes, headings, -# subtext,
// lists) and a line takes a style only when all of it has that style (a line in **bold**);
// otherwise its markers are dropped and the words kept. Italic, underline, strikethrough and
// monospace have no style here, so they are text as well. Spoilers stay hidden as [spoiler].
// Mentions, channels, roles, custom emoji, timestamps and masked links read as Discord shows them.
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
export function inlineText(text, { guildId } = {}) {
    const kept = [];   // inline code and escapes, put back after the markers are gone
    const keep = s => `\u0000${kept.push(s) - 1}\u0000`;
    let s = String(text)
        .replace(/`{1,2}([^`]+?)`{1,2}/g, (_, c) => keep(c))
        .replace(/\\([\\*_~`|<>#\[\]()-])/g, (_, c) => keep(c))
        .replace(/\|\|([\s\S]+?)\|\|/g, () => keep("[spoiler]"))
        .replace(/<@!?(\d+)>/g, (m, id) => { const u = UserStore.getUser(id); return keep(u ? `@${u.globalName ?? u.global_name ?? u.username}` : "@unknown-user"); })
        .replace(/<@&(\d+)>/g, (m, id) => { const r = guildId && roleOf(guildId, id); return keep(r ? `@${r.name}` : "@unknown-role"); })
        .replace(/<#(\d+)>/g, (m, id) => { const c = ChannelStore.getChannel(id); return keep(c?.name ? `#${c.name}` : "#unknown-channel"); })
        .replace(/<\/([\w -]+):\d+>/g, (_, name) => keep(`/${name}`))
        .replace(/<a?(:\w+:)\d+>/g, (_, name) => keep(name))
        .replace(/<t:(-?\d+)(?::([tTdDfFR]))?>/g, (_, sec, style) => keep(formatTimestamp(+sec, style)))
        .replace(/\[([^\]\n]+)\]\(<?(https?:\/\/[^\s)>]+)>?\)/g, (_, label) => label)
        .replace(/<(https?:\/\/[^\s>]+)>/g, (_, url) => keep(url))
        .replace(/@(everyone|here)\b/g, m => keep(m));
    s = s.replace(/(\*\*\*|\*\*|__|~~|\*|_)(?=\S)([\s\S]*?\S)\1(?![\w*])/g, (_, m, body) => body);
    s = s.replace(/(\*\*\*|\*\*|__|~~|\*|_)(?=\S)([\s\S]*?\S)\1(?![\w*])/g, (_, m, body) => body);   // nested once
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[+i]);
}

// A line wrapped in one style as a whole: that style, else none.
function lineStyle(line) {
    const m = line.match(/^(\*\*\*|\*\*)(?=\S)([\s\S]*\S)\1$/);
    if (m && !m[2].includes(m[1])) return { fontWeight: 700 };
    return undefined;
}

const MUTED = "var(--text-muted)";

// Vencord's Parser.parse(content, inline?, state?): an element. inline: one run of text, no blocks.
export function parse(content, inline = false, state = {}) {
    const text = String(content ?? "");
    if (inline) return h("span", {}, inlineText(text.replace(/\n+/g, " "), state));
    const out = [];
    const lines = text.split("\n");
    let para = [];
    const flush = () => {
        for (const l of para) {
            if (!l.trim()) continue;
            out.push(h("div", { style: lineStyle(l.trim()) ?? {} }, inlineText(l, state)));
        }
        para = [];
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const single = line.match(/^\s*```(.+?)```\s*$/);
        if (single) {   // ```one line```: no language
            flush();
            out.push(codeBlock(single[1]));
            continue;
        }
        const fence = line.match(/^\s*```(\w*)\s*(.*)$/);
        if (fence) {
            flush();
            const body = [];
            if (fence[2]) body.push(fence[2]);
            while (++i < lines.length && !/```\s*$/.test(lines[i])) body.push(lines[i]);
            if (i < lines.length) { const end = lines[i].replace(/```\s*$/, ""); if (end) body.push(end); }
            out.push(codeBlock(body.join("\n")));
            continue;
        }
        let m;
        if ((m = line.match(/^>>> ?(.*)$/))) {
            flush();
            const quoted = [m[1], ...lines.slice(i + 1)];
            i = lines.length;
            out.push(quote(quoted, state));
            continue;
        }
        if ((m = line.match(/^> ?(.*)$/))) {
            flush();
            const quoted = [m[1]];
            while (i + 1 < lines.length && /^> ?/.test(lines[i + 1])) quoted.push(lines[++i].replace(/^> ?/, ""));
            out.push(quote(quoted, state));
            continue;
        }
        if ((m = line.match(/^(#{1,3}) (.+)$/))) {
            flush();
            out.push(h("div", { style: { fontSize: [24, 20, 16][m[1].length - 1], fontWeight: 700 } }, inlineText(m[2], state)));
            continue;
        }
        if ((m = line.match(/^-# (.+)$/))) {
            flush();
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
            out.push(h("div", { style: { paddingLeft: 8 + Math.min(m[1].length, 8) * 4 } }, `${m[2]}. ` + inlineText(m[3], state)));
            continue;
        }
        para.push(line);
    }
    flush();
    return h("div", { style: { display: "flex", flexDirection: "column", gap: 2 } }, out);
}

const codeBlock = text => h("div", { style: { background: "var(--background-tertiary, #1e1f22)", padding: 8, borderRadius: 4, whiteSpace: "pre" } },
    text.replace(/^\n+|\n+$/g, "") || " ");

function quote(lines, state) {
    return h("div", { style: { display: "flex", flexDirection: "row", gap: 8 } },
        h("div", { style: { width: 4, borderRadius: 4, background: "var(--background-modifier-accent, #4e5058)" } }),
        parse(lines.join("\n"), false, state));
}

export const Parser = { parse, parseTopic: (c, inline, state) => parse(c, inline ?? true, state), inlineText };
