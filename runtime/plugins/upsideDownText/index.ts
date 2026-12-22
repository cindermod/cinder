// By smokeygigabit, licensed under the GNU GPL version 3 (the same text as LICENSE in this repository).
// Adapted for Cinder on 2026-12-22 to handle engines without Intl.Segmenter.
// https://github.com/egreidanus/vencord-upsidedowntext/blob/6918a07b226806f0dee52a277bc54848c1d52cd2/index.ts
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    flipMessages: {
        type: OptionType.BOOLEAN,
        description: "Flip outgoing messages upside down",
        default: true
    },
    flipEdits: {
        type: OptionType.BOOLEAN,
        description: "Flip messages when editing them",
        default: false
    }
});

const FLIPPED_CHARACTERS: Readonly<Record<string, string>> = {
    a: "ɐ", b: "q", c: "ɔ", d: "p", e: "ǝ", f: "ɟ", g: "ƃ", h: "ɥ", i: "ᴉ", j: "ɾ", k: "ʞ", l: "l", m: "ɯ",
    n: "u", o: "o", p: "d", q: "b", r: "ɹ", s: "s", t: "ʇ", u: "n", v: "ʌ", w: "ʍ", x: "x", y: "ʎ", z: "z",
    A: "∀", B: "ᗺ", C: "Ɔ", D: "ᗡ", E: "Ǝ", F: "Ⅎ", G: "⅁", H: "H", I: "I", J: "ſ", K: "ꓘ", L: "˥", M: "W",
    N: "N", O: "O", P: "Ԁ", Q: "Ό", R: "ᴚ", S: "S", T: "⊥", U: "∩", V: "Λ", W: "M", X: "X", Y: "⅄", Z: "Z",
    0: "0", 1: "Ɩ", 2: "ᄅ", 3: "Ɛ", 4: "ㄣ", 5: "ϛ", 6: "9", 7: "ㄥ", 8: "8", 9: "6",
    ".": "˙", ",": "'", "'": ",", "\"": "„", "?": "¿", "!": "¡", "&": "⅋", "_": "‾", ";": "؛",
    "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<"
};

const PROTECTED_SEGMENT = new RegExp(
    "(" + [
        "```[\\s\\S]*?```",
        "`[^`\\n]+`",
        "<a?:\\w+:\\d+>",
        "<[@#][!&]?\\d+>",
        "</[\\w -]+:\\d+>",
        "<t:\\d+(?::[tTdDfFR])?>",
        "https?://\\S+",
        ":[\\w~-]+:",
        "@everyone",
        "@here"
    ].join("|") + ")"
);

const graphemeSegmenter = typeof globalThis.Intl?.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;
// A subset for QuickJS: keep accents, emoji modifiers, flags and joined emoji together.
const clusters = /\r\n|[\u{1F1E6}-\u{1F1FF}]{2}|.[\p{M}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]*(?:\u200D.[\p{M}\u{1F3FB}-\u{1F3FF}]*)*/gsu;

function flipSegment(text: string): string {
    const parts = graphemeSegmenter
        ? Array.from(graphemeSegmenter.segment(text), ({ segment }) => segment)
        : text.match(clusters) ?? [];
    return parts.map(segment => FLIPPED_CHARACTERS[segment] ?? segment)
        .reverse()
        .join("");
}

function flipMessage(content: string): string {
    return content
        .split(PROTECTED_SEGMENT)
        .map((segment, index) => index % 2 === 1 ? segment : flipSegment(segment))
        .reverse()
        .join("");
}

export default definePlugin({
    name: "UpsideDownText",
    description: "Flips your messages upside down before they are sent",
    authors: [{ name: "smokeygigabit", id: 0n }],
    tags: ["Chat", "Fun"],
    settings,

    onBeforeMessageSend(_channelId, message) {
        if (!settings.store.flipMessages || !message.content) return;

        message.content = flipMessage(message.content);
    },

    onBeforeMessageEdit(_channelId, _messageId, message) {
        if (!settings.store.flipMessages || !settings.store.flipEdits || !message.content) return;

        message.content = flipMessage(message.content);
    }
});
