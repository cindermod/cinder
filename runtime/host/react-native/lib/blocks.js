// An element tree of a plugin (js/cinder/ui.js) as a message row can show it. A row can't hold views, only
// what a message has:
//   lines   text above or below the message's own, as nodes of Discord's markup. Small text is subtext ("-# ").
//   cards   a box with a background is an embed. A line in it that begins with a small picture is the embed's
//           author if it is bold, or its footer; the other pictures come below the text.
// Sizes, colours and distances of the desktop layout are left out: rows have Discord's own. So are text
// fields, and icons that a plugin draws itself.
const SMALL_TEXT = 14, SMALL_PICTURE = 32, BOLD = 600;
const HTTPS = /^https:\/\//;

const text = content => ({ type: "text", content });
// Markup that ends its line by itself.
const OWN_LINE = new Set(["subtext", "heading", "list", "blockQuote", "codeBlock"]);

// link(id): what a tap on a text with onClick is to give back (see slot.message.js).
export function blocks(tree, link) {
    const lines = [], cards = [];
    let line, into = lines, card, loose;
    const newLine = () => { line = undefined; };
    const current = () => { if (!line) into.push(line = { nodes: [], words: "", small: true, bold: false, links: false }); return line; };

    function write(s, font, id) {
        if (!s) return;
        const l = current();
        if (font.upper) s = s.toUpperCase();
        let node = text(s);
        if (font.weight >= BOLD) node = { type: "strong", content: [node] };
        if (id) node = { type: "link", content: [node], target: link(id) };
        l.nodes.push(node);
        l.words += s;
        if (!(font.size < SMALL_TEXT)) l.small = false;
        if (font.weight >= BOLD) l.bold = true;
        if (id) l.links = true;
    }
    function picture(url, width, height) {
        if (!HTTPS.test(url)) return;
        if (width <= SMALL_PICTURE && height <= SMALL_PICTURE) { const l = current(); if (!l.icon && !l.words) l.icon = url; } else
            (card || loose || (loose = newCard())).pictures.push({ url, proxyURL: url, width: width || 400, height: height || 300 });
    }
    function newCard() {
        const made = { lines: [], pictures: [] };
        cards.push(made);
        return made;
    }
    function walk(n, font, id) {
        const st = n.st || {};
        if (n.t !== "text" && n.t !== "div") return;
        font = Object.assign({}, font);
        for (const k of ["size", "weight", "upper"]) if (st[k]) font[k] = st[k];
        if (n.t === "text") {
            for (const p of n.parts || [n.s]) if (typeof p === "string") write(p, font, id); else if (p.image) picture(p.image.url, p.image.width, p.image.height);
            return;
        }
        if (n.click && n.ptr) id = n.click;
        if (n.img) return picture(n.img, st.w, st.h);
        const kids = n.c || [];
        if (st.bg && !card && kids.length) {
            card = newCard();
            into = card.lines;
            newLine();
            inside(n, kids, st, font, id);
            card = undefined;
            into = lines;
            newLine();
        } else inside(n, kids, st, font, id);
    }
    function inside(n, kids, st, font, id) {
        const row = n.dir === "row";
        if (!row) newLine();
        kids.forEach((kid, i) => {
            // A space where the desktop layout has a distance.
            if (row && i && st.gap && line && line.words && !/\s$/.test(line.words)) { line.nodes.push(text(" ")); line.words += " "; }
            walk(kid, font, id);
            if (!row) newLine();
        });
    }
    if (tree) walk(tree, {});
    const said = l => l.words.trim();
    return {
        lines: lines.filter(said),
        cards: cards.map(c => ({ lines: c.lines.filter(said), pictures: c.pictures })).filter(c => c.lines.length || c.pictures.length),
    };
}

const nodesOf = content => Array.isArray(content) ? content : typeof content === "string" && content ? [text(content)] : [];
// Markup below each other. Always a new list: Discord keeps the one of a message for the next time.
function below(above, more) {
    if (!above.length || !more.length) return above.concat(more);
    return OWN_LINE.has(above[above.length - 1].type) ? above.concat(more) : above.concat([text("\n")], more);
}
const markup = lines => lines.reduce((all, l) => below(all, l.small ? [{ type: "subtext", content: l.nodes }] : l.nodes), []);

// The content of a message with lines above and below it.
export const around = (content, above, under) => below(below(markup(above), nodesOf(content)), markup(under));

// A card as the data of an embed, with the fields and colours Discord's transformEmbeds gives a rich one.
export function embedOf({ lines, pictures }, id, colors) {
    let author, footer;
    const rest = [];
    for (const l of lines) {
        const words = l.words.trim();
        if (l.icon && !l.links && l.bold && !author) author = { name: words, iconURL: l.icon };
        else if (l.icon && !l.links && !footer) footer = { text: words, content: words, iconURL: l.icon };
        else rest.push(l);
    }
    const description = markup(rest);
    return {
        id, type: "rich", spoiler: "", obscure: "", fields: [], author, footer,
        description: description.length ? description : undefined, image: pictures[0], images: pictures.length ? pictures : undefined,
        borderLeftColor: colors.embedBorderLeftColor, providerColor: colors.embedProviderColor, headerTextColor: colors.embedHeaderTextColor,
        bodyTextColor: colors.embedBodyTextColor, backgroundColor: colors.embedBackgroundColor,
    };
}
