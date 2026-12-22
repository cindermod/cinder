// The values plugins chose, for the hook.*.js files:
//   choice("gifs.tap")        "insert", or undefined: as Discord does it. Costs nothing, so ask where Discord decides.
//   onChoice("name", f)       f(value) now and whenever it changes, where something has to be set once
let values = {};
const listeners = [];

export const choice = name => values[name];
export function onChoice(name, f) {
    listeners.push([name, f]);
    f(values[name]);
}
export function set(next) {
    const before = values;
    values = next;
    for (const [name, f] of listeners) if (before[name] !== next[name]) f(next[name]);
}
