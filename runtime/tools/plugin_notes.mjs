// What a plugin says about privacy and security (docs/writing-plugins.md, "Privacy and security notes"):
//   privacy: [{ text: "Sends the text you translate to Google.", contacts: ["translate.googleapis.com"] }],
//   security: [],
// Both lists have to be there; an empty one says that there is nothing to say. test/plugin_notes_test.mjs checks
// Cinder's plugins with this, tools/check-plugin.mjs asks for the lists.
export const FIELDS = ["privacy", "security"];

// What is wrong with a plugin's lists, a line each.
export function noteProblems(plugin) {
    const out = [];
    for (const field of FIELDS) {
        const notes = plugin[field];
        if (!Array.isArray(notes)) { out.push(`${field}: the list is missing (an empty one says that there is nothing to say)`); continue; }
        notes.forEach((note, i) => {
            const at = `${field}[${i}]`, text = note?.text;
            if (typeof text !== "string") { out.push(`${at}: no text`); return; }
            if (text !== text.trim() || /\s\s|[\r\n]/.test(text)) out.push(`${at}: one line, without extra spaces`);
            if (text.length < 10 || text.length > 140) out.push(`${at}: ${text.length} characters, 10 to 140 are allowed`);
            if (!text.endsWith(".")) out.push(`${at}: ends with a full stop`);
            if (/[.!?]\s/.test(text)) out.push(`${at}: one sentence`);
            if (/\b(may|might)\b/i.test(text)) out.push(`${at}: say what it does, not what it may do`);
            for (const key of Object.keys(note)) if (key !== "text" && !(key === "contacts" && field === "privacy")) out.push(`${at}: ${key} is not a field here`);
            if ("contacts" in note && !(Array.isArray(note.contacts) && note.contacts.length && note.contacts.every(h => typeof h === "string" && /^[a-z0-9.-]+$/.test(h))))
                out.push(`${at}: contacts are host names, such as "api.example.com"`);
        });
    }
    return out;
}

export const contactsOf = plugin => [...new Set((plugin.privacy ?? []).flatMap(n => n?.contacts ?? []))];

// Discord's own: a plugin runs in Discord, which talks to them anyway.
const DISCORD = /(^|\.)(discord\.(com|gg|gift|new|dev|media)|discordapp\.(com|net)|discordstatus\.com)$/;

// The hosts that code names. Only what is written out: an address that is put together while the plugin runs
// can't be found like this. "${}": an address whose host is put in.
// native: C++, where a host also stands alone (WinHttpConnect).
export function hostsIn(code, native = false) {
    const hosts = [...code.matchAll(/\b(?:https?|wss?):\/\/(\$\{|[a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)].map(m => m[1] === "${" ? "${}" : m[1].toLowerCase());
    if (native) hosts.push(...[...code.matchAll(/"([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|dev|app|io|tv|me))"/gi)].map(m => m[1].toLowerCase()));
    return [...new Set(hosts)].filter(h => !DISCORD.test(h));
}
