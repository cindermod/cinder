// String.prototype.localeCompare and Intl.Collator close to what Vencord gets in Chromium.
//
// QuickJS has no Intl, and its localeCompare compares UTF-16 code units, so "Zebra" sorts before
// "apple" and "~/server" after every letter. Plugins sort server, channel and user names with
// localeCompare (ExpressionManager's server list, for one), and in Discord those come out the way
// ICU's root collation orders them. This follows that order for the cases that matter in names:
//   1. compare without case or accents: spaces, then punctuation and symbols, then digits, then
//      letters (a-z by code point after removing accents);
//   2. if still equal, accents decide (unaccented first);
//   3. then case: lowercase before uppercase, at the first character that differs.
// Options as in Intl: sensitivity "base" stops after 1, "accent" after 2, "case" skips 2;
// numeric: true compares runs of digits by value ("item 2" before "item 10"). Locales are ignored.
// Installed only where there is no Intl (QuickJS); Node and browsers keep their own.

const MARKS = /\p{M}/gu;
const rank = c => /\s/u.test(c) ? 0 : /\p{N}/u.test(c) ? 2 : /\p{L}/u.test(c) ? 3 : 1;
const strip = s => s.normalize("NFD").replace(MARKS, "");
const sign = n => n < 0 ? -1 : n > 0 ? 1 : 0;

function comparePrimary(a, b, numeric) {
    const x = [...a], y = [...b];
    let i = 0, j = 0;
    while (i < x.length && j < y.length) {
        if (numeric && /[0-9]/.test(x[i]) && /[0-9]/.test(y[j])) {
            let ei = i, ej = j;
            while (ei < x.length && /[0-9]/.test(x[ei])) ei++;
            while (ej < y.length && /[0-9]/.test(y[ej])) ej++;
            const na = x.slice(i, ei).join("").replace(/^0+(?=.)/, ""), nb = y.slice(j, ej).join("").replace(/^0+(?=.)/, "");
            if (na.length !== nb.length) return sign(na.length - nb.length);
            if (na !== nb) return na < nb ? -1 : 1;
            i = ei; j = ej;
            continue;
        }
        const c = x[i], d = y[j];
        if (c !== d) {
            const r = rank(c) - rank(d);
            if (r) return sign(r);
            return c < d ? -1 : 1;
        }
        i++; j++;
    }
    return sign((x.length - i) - (y.length - j));
}

// A string as base characters, each with the accent marks that follow it (after NFD).
function split(s) {
    const out = [];
    for (const ch of s.normalize("NFD")) {
        if (out.length && /\p{M}/u.test(ch)) out[out.length - 1].marks += ch;
        else out.push({ base: ch, marks: "" });
    }
    return out;
}

export function compare(a, b, options) {
    a = String(a); b = String(b);
    if (a === b) return 0;
    const sensitivity = options?.sensitivity ?? "variant", numeric = !!options?.numeric;
    const r = comparePrimary(strip(a.toLowerCase()), strip(b.toLowerCase()), numeric);
    if (r || sensitivity === "base") return r;
    const x = split(a), y = split(b);
    if (x.length !== y.length) return 0;   // equal numbers written differently ("2", "02")
    if (sensitivity !== "case") {
        // Accents: at the first character whose marks differ, no mark comes first.
        for (let i = 0; i < x.length; i++) {
            const m = x[i].marks, n = y[i].marks;
            if (m !== n) return !m ? -1 : !n ? 1 : m < n ? -1 : 1;
        }
        if (sensitivity === "accent") return 0;
    }
    // Case: at the first character whose case differs, lowercase comes first.
    for (let i = 0; i < x.length; i++) {
        const lx = x[i].base === x[i].base.toLowerCase(), ly = y[i].base === y[i].base.toLowerCase();
        if (lx !== ly) return lx ? -1 : 1;
    }
    return 0;
}

export class Collator {
    constructor(locales, options) { this._options = { ...options }; }
    compare = (a, b) => compare(a, b, this._options);
    resolvedOptions() {
        return { locale: "en", usage: "sort", sensitivity: this._options.sensitivity ?? "variant",
            ignorePunctuation: false, collation: "default", numeric: !!this._options.numeric, caseFirst: "false" };
    }
    static supportedLocalesOf(locales) { return [].concat(locales ?? []).filter(Boolean); }
}

if (typeof globalThis.Intl === "undefined") {
    Object.defineProperty(String.prototype, "localeCompare", {
        value: function localeCompare(that, locales, options) { return compare(this, that, options); },
        writable: true, configurable: true,
    });
    globalThis.Intl = { Collator };
} else if (!globalThis.Intl.Collator) {
    globalThis.Intl.Collator = Collator;
}
