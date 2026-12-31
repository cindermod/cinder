const graphemeSegmenter = typeof globalThis.Intl?.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;
// A subset for QuickJS: keep accents, emoji modifiers, flags and joined emoji together.
const clusters = /\r\n|[\u{1F1E6}-\u{1F1FF}]{2}|.[\p{M}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]*(?:\u200D.[\p{M}\u{1F3FB}-\u{1F3FF}]*)*/gsu;

export function graphemes(text) {
    return graphemeSegmenter
        ? Array.from(graphemeSegmenter.segment(text), ({ segment }) => segment)
        : text.match(clusters) ?? [];
}

// Fit a UTF-16 limit without splitting a visible character. Look just past the cut
// for a combining mark, flag half or joiner and its next character.
export function graphemePrefix(text, max) {
    if (max <= 0) return "";
    if (text.length <= max) return text;
    let end = 0;
    for (const part of graphemes(text.slice(0, max + 4))) {
        if (end + part.length > max) break;
        end += part.length;
    }
    // A single cluster can exceed the whole budget. Keep what fits of it, down to a code point.
    return end ? text.slice(0, end) : text.slice(0, max).replace(/[\ud800-\udbff]$/, "");
}

// Keep Discord's markup together when a message is styled or reversed.
// Only the outer parentheses capture, so the odd entries are always intact tokens.
const messageToken = new RegExp("(" + [
    /```[\s\S]*?```/, /``(?:[^`\n]|`(?!`))+``/, /`[^`\n]+`/,
    /<a?:\w+:\d+>/, /<[@#][!&]?\d+>/, /<\/[\p{L}\p{N}_ -]+:\d+>/,
    /<t:-?\d+(?::[tdfrs])?>/,
    /<https?:\/\/[^\s<>]+>/,
    /\[(?:[^\[\]\\\n]|\\.)+\]\((?:<https?:\/\/[^\s<>]+>|https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)(?: +"[^"\n]*")?\)/,
    /https?:\/\/[^\s<>]+/,
    /:(?!\d+:)[\w~-]+:/, /(?<!\d):\d+:(?!\d)/,   // :100: is an emoji, the :30: in 12:30:45 is not
    /@everyone|@here/,
].map(pattern => pattern.source).join("|") + ")", "iu");

export function splitMessageTokens(text) {
    return text.split(messageToken);
}
