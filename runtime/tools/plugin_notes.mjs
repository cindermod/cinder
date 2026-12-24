// What a plugin says about privacy and security (docs/writing-plugins.md, "Privacy and security notes"):
//   privacy: [{ text: "Sends the text you translate to Google.", contacts: ["translate.googleapis.com"] }],
//   security: [],
// Both lists have to be there; an empty one says that there is nothing to say. test/plugin_notes_test.mjs checks
// Cinder's plugins with this, tools/check-plugin.mjs asks for the lists.
export const FIELDS = ["privacy", "security"];

// The page shows no more than this of a list (js/cinder.js and core/plugin_notes.h have the same numbers).
export const MOST = 5, LONGEST = 140;

// What is wrong with a plugin's lists, a line each.
export function noteProblems(plugin) {
    const out = [];
    for (const field of FIELDS) {
        const notes = plugin[field];
        if (!Array.isArray(notes)) { out.push(`${field}: the list is missing (an empty one says that there is nothing to say)`); continue; }
        if (notes.length > MOST) out.push(`${field}: ${notes.length} notes, the page shows ${MOST}`);
        notes.forEach((note, i) => {
            const at = `${field}[${i}]`, text = note?.text;
            if (typeof text !== "string") { out.push(`${at}: no text`); return; }
            if (text !== text.trim() || /\s\s|[\r\n]/.test(text)) out.push(`${at}: one line, without extra spaces`);
            if (/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u.test(text)) out.push(`${at}: has invisible characters`);
            if ((text.match(/\p{L}/gu) ?? []).length < 5) out.push(`${at}: no sentence`);
            if (text.length < 10 || text.length > LONGEST) out.push(`${at}: ${text.length} characters, 10 to ${LONGEST} are allowed`);
            if (!text.endsWith(".")) out.push(`${at}: ends with a full stop`);
            if (text.split(/[.!?]\s/).length > 2) out.push(`${at}: at most two sentences`);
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

// The hosts that code names. Only what is written out: an address that is put together in another way while the plugin
// runs can't be found like this. Where a host is put in, `https://${site.host}/` or "https://" + site.host, the
// answer is what stands there: "${site.host}".
// native: C++, where a host also stands alone (WinHttpConnect).
const ADDRESS = /\b(?:https?|wss?|ftp):\/\/(?:[^\s\/?#"'`@$]*@)?(\$\{[^}]*\}|\[[0-9a-f:.]+\]|["'`]\s*\+\s*[\w$.]+|[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*)/giu;
const FILE = /\.(?:cpp|cc|c|h|hpp|mm|m|js|mjs|ts|tsx|jsx|json|jsonl|dll|exe|so|dylib|lib|txt|log|css|png|gif|svg|wav|mp3|ini|html?)$/i;
// Where C++ names a feature of Cinder's, "text.typing": NativePatch (core/plugins.h) and cinder_feature (core/health.h).
const FEATURES = /\bNativePatch \w+\{[^}]*\}|\bcinder_feature\([^)]*\)/g;
export function hostsIn(source, native = false) {
    const code = source.replace(/\\+\./g, ".");   // (an address in a regular expression)
    const hosts = [...code.matchAll(ADDRESS)].map(([, h]) => /^["'`]/.test(h) ? "${" + h.replace(/^["'`]\s*\+\s*/, "") + "}" : h.startsWith("$") ? h : h.toLowerCase());
    if (native) hosts.push(...[...code.replace(FEATURES, "").matchAll(/"([a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.[a-z]{2,})"/gi)].map(m => m[1].toLowerCase()).filter(h => !FILE.test(h)));
    return [...new Set(hosts)].filter(h => !DISCORD.test(h));
}

// Whether code can talk to something by itself, whatever the address is.
export const talks = code => /\bfetch\(|\bWebSocket\(|\bXMLHttpRequest\b|\bWinHttp|\bInternetOpen|\bURLDownload|\bcurl_easy|\bNSURL(?:Session|Connection)|\bconnect\(|\bsendto\(/.test(code);
