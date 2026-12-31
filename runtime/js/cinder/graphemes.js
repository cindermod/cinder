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
