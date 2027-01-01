// Takes JavaScript apart without a parser: words, texts, signs, and a list for everything between brackets. It is enough to
// see which names a plugin uses, and small and quick enough for Cinder's own engine (tools/build_translator.mjs). For the
// output of the translator or of esbuild: TypeScript's types and JSX have to be gone. Nothing of it is ever run.

// Code can be written to be endless or bottomless. The biggest file of a real plugin has about 200,000 tokens and 40 levels.
export const MOST_TOKENS = 1000000, DEEPEST = 400;

const WORD = /[\w$\u0080-\uffff]+/y, QUOTED = /"(?:[^"\\\n]|\\[^])*"|'(?:[^'\\\n]|\\[^])*'/y;
const PATTERN = /\/(?![/*])(?:[^/\\[\n]|\\[^\n]|\[(?:[^\]\\\n]|\\[^\n])*\])+\/[\w$]*/y;
const SIGNS = /\.\.\.|=>|\?\.(?!\d)|\+\+|--|[^]/y, SPACE = /(?:\s+|\/\/[^\n]*|\/\*[^]*?\*\/)+/y;
const TEXT = /(?:[^`\\$]|\\[^]|\$(?!\{))*/y;
const BEFORE_VALUE = new Set(["return", "throw", "case", "typeof", "instanceof", "in", "of", "new", "delete", "void", "do", "else", "yield", "await"]);
const CONTROL = new Set(["if", "while", "for", "with"]);

// Whether a slash after `list` begins a pattern and is no division.
function valueNext(list) {
    const prev = list.at(-1), before = list.at(-2);
    if (prev === undefined) return true;
    if (typeof prev === "string") return /^[\w$\u0080-\uffff]/.test(prev) ? BEFORE_VALUE.has(prev) && before !== "." && before !== "?." : !/^(?:["'`]|\+\+$|--$|\/.)/.test(prev);
    if (prev.open === "(") return CONTROL.has(before);
    // After a block a new statement begins, after an object there can be a division.
    if (prev.open === "{") return before === undefined || before === ";" || before === "else" || before === "try" || before === "do" || before === "finally" || typeof before === "object" && before.open !== "[";
    return false;
}

// Every list of the code, the outermost first, or none when it can't be taken apart. A list is an array of texts and other
// lists; .open says what it stands in: "(", "[", "{", or "`" for a template text, whose expressions are lists with "${".
export function groups(code) {
    const all = [[]], stack = [all[0]];
    let i = code.startsWith("#!") ? (code + "\n").indexOf("\n") : 0, tokens = 0;
    const read = re => {
        re.lastIndex = i;
        if (!re.test(code)) return undefined;
        const text = code.slice(i, re.lastIndex);
        i = re.lastIndex;
        return text;
    };
    const down = open => {
        const group = Object.assign([], { open });
        stack.at(-1).push(group);
        all.push(group);
        stack.push(group);
    };
    // The text of a template up to its end or its next expression. One without expressions is a text like any other.
    const template = () => {
        const text = read(TEXT);
        if (i >= code.length) return false;
        const whole = stack.at(-1);
        if (code[i] === "`") {
            i++;
            stack.pop();
            if (!whole.length) { all.pop(); stack.at(-1).splice(-1, 1, "`" + text + "`"); }   // (nothing came after it yet)
        } else { i += 2; down("${"); }
        return true;
    };
    while (i < code.length) {
        if (read(SPACE) !== undefined) continue;
        if (++tokens > MOST_TOKENS || stack.length > DEEPEST) return [];
        const list = stack.at(-1), c = code[i];
        if (c === "/" && code[i + 1] === "*") return [];   // a comment without an end
        if (c === '"' || c === "'") {
            const text = read(QUOTED);
            if (!text) return [];
            list.push(text);
        } else if (c === "`") { i++; down("`"); if (!template()) return []; }
        else if (c === "(" || c === "[" || c === "{") { i++; down(c); }
        else if (c === ")" || c === "]" || c === "}") {
            i++;
            if (stack.length === 1 || list.open.at(-1) !== { ")": "(", "]": "[", "}": "{" }[c]) return [];
            stack.pop();
            if (list.open === "${" && !template()) return [];
        } else list.push(read(WORD) ?? (c === "/" && valueNext(list) ? read(PATTERN) : undefined) ?? read(SIGNS));
    }
    return stack.length === 1 ? all : [];
}

export function split(group, separator) {
    const out = [[]];
    for (const token of group) {
        if (token === separator) out.push([]);
        else out.at(-1).push(token);
    }
    return out;
}
export const quoted = t => typeof t === "string" && /^["'`]/.test(t);
export const word = t => typeof t === "string" && /^[A-Za-z_$\u0080-\uffff]/.test(t);
export const key = t => quoted(t) ? t.slice(1, -1) : t;
// The fields of an object: name -> what stands there. The name alone (a method, or one that is short for itself) has its
// brackets, or nothing. later: the method is async or a generator.
export const fields = object => new Map(split(object, ",").filter(row => row.length).map(row => {
    let later = false;
    while (row[1] !== ":" && row[1]?.open !== "(" && ["async", "*", "get", "set"].includes(row[0]) && row.length > 1) if (["async", "*"].includes(row.shift())) later = true;
    return [key(row[0]), Object.assign(row.slice(row[1] === ":" ? 2 : 1), later && { later })];
}));
