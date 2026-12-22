// Files, previews, stickers and buttons that plugins took out of a message, as Discord had them, to put them back.
//   sent    as the gateway sent them       shown   as Discord's client keeps them
// Only in memory, and only for the last few messages that plugins changed.
const LIMIT = 200;
const kept = new Map();   // message id -> { sent, shown }

export const keptOf = id => kept.get(id) || { sent: {}, shown: {} };
export function keep(id, form, fields) {
    const all = keptOf(id);
    kept.delete(id);
    kept.set(id, all);
    if (kept.size > LIMIT) kept.delete(kept.keys().next().value);
    for (const f of Object.keys(fields)) {
        // What is shown now is a plugin's after the first change. What Discord sends is always its own, and newer.
        if (form === "shown" && (f in all.shown || f in all.sent)) continue;
        all[form][f] = fields[f];
    }
}
