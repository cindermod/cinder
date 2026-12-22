// The choices of the plugins that are on (features/choices.js), and which plugin decides each.
//   known   contract.json's "choices": { "gifs.tap": { name, values: ["insert"] } }, see checked()
//   run(plugin, f)   calls a function of a plugin
// Returns values: { "gifs.tap": "insert" }, by: { "gifs.tap": "GifPaste" },
//   overruled: [{ plugin, choice, by }]: one that wanted something else, wrong: [{ plugin, text }].
// The order is that of the settings list: by name. The order in which plugins were loaded says nothing.
import { said } from "../../said.mjs";

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const byName = (a, b) => { const x = a.name.toLowerCase(), y = b.name.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; };

// A value as the contract allows it, or undefined. known has either values, a list, or range { min, max, step }
// for a number: that is brought to the nearest step inside the range. Used on both sides.
export function checked(known, value) {
    if (known.values) return known.values.includes(value) ? value : undefined;
    if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
    const { min, max, step } = known.range;
    const near = min + Math.round((Math.min(max, Math.max(min, value)) - min) / step) * step;
    return Number(Math.min(max, near).toFixed(6));   // no 0.30000000000000004
}

export function choose(plugins, known, run) {
    const values = {}, by = {}, overruled = [], wrong = [];
    for (const p of plugins.filter(p => p.started && p.choices && typeof p.choices === "object").sort(byName)) {
        for (const choice of Object.keys(p.choices)) {
            if (!has(known, choice)) { wrong.push({ plugin: p.name, text: `there is no choice ${choice}` }); continue; }
            const make = p.choices[choice];
            let value;
            try { value = typeof make === "function" ? run(p, make) : make; } catch (e) { wrong.push({ plugin: p.name, text: `${choice} failed: ${said(e).split("\n")[0]}` }); continue; }
            // This plugin leaves it to the others, or to Discord.
            if (value === undefined || value === null || value === false) continue;
            value = checked(known[choice], value);
            if (value === undefined) { wrong.push({ plugin: p.name, text: `${choice} can't be that` }); continue; }
            if (!has(values, choice)) { values[choice] = value; by[choice] = p.name; } else if (values[choice] !== value) overruled.push({ plugin: p.name, choice, by: by[choice] });
        }
    }
    return { values, by, overruled, wrong };
}
