// Text with small pictures in it. The runtime puts a mark into the text (features/image.inline.js); a client
// gets the text in parts instead: { parts: ["12 ms ", { icon: {...} }, { image: {...} }], tip: "..." }
//   icon   { path, svg, color, size, tip }   path: a name of Discord's ("icons/PhoneIcon.svg"), or svg: its source.
//                                            color: 0xRRGGBBAA, 0 for the text's own. size: 0 for the text's own.
//   image  { url, width, height, radius }
// A client that can't draw pictures never gets one: then image.inline isn't "yes", and there are no marks.
const START = "\uE0C1", END = "\uE0C2";
const pictures = [], numbers = new Map();
const LIMIT = 2000;   // different pictures; more would be a plugin that makes a new one each time
let shown = true;

// What a plugin says for a place that shows only words: every picture is its label there, as on a desktop
// build that can't draw icons.
export function inWords(make) {
    const before = shown;
    shown = false;
    try { return make(); } finally { shown = before; }
}

export function mark(picture) {
    if (!shown) return "";
    const text = JSON.stringify(picture);
    if (!numbers.has(text)) {
        if (pictures.length >= LIMIT) return "";
        numbers.set(text, pictures.push(picture) - 1);
    }
    return START + numbers.get(text) + END;
}

// text: what an entry of cinder.js gives: "" for nothing, "\x01" when it isn't known yet; what comes after
// "\x1e" is a tooltip.
export function parts(text) {
    if (text === "\x01") return undefined;
    if (!text) return null;
    const [shown, tip] = String(text).split("\x1e");
    const out = [];
    for (const piece of shown.split(new RegExp(`(${START}\\d+${END})`))) {
        const n = piece[0] === START ? /^\D(\d+)\D$/.exec(piece)?.[1] : undefined;
        // A cut off mark is no text.
        const part = n !== undefined ? pictures[n] : piece.replace(new RegExp(`${START}.*|${END}`, "g"), "");
        if (part) out.push(part);
    }
    return out.length ? { parts: out, ...(tip ? { tip } : {}) } : null;
}

// The same for an element tree (js/cinder/ui.js): a text node with pictures in it gets parts instead of s.
const MARKED = new RegExp(`[${START}${END}]`);
export function readable(node) {
    if (!node) return node;
    if (node.t === "text") return MARKED.test(node.s) ? { ...node, s: "", parts: parts(node.s)?.parts ?? [] } : node;
    return node.c ? { ...node, c: node.c.map(readable) } : node;
}
