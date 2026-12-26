// Node test: every plugin that comes with Cinder says what it does for privacy and security, in sentences that fit
// the Plugins page, and names each host outside Discord that its code names. It can't prove a plugin harmless: an
// address can be put together while it runs, and what is kept or shown isn't looked for. A reviewer reads the code.
// Run: node runtime/test/plugin_notes_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { NATIVE_HELPERS, R, bootCinder, bundle, check, done, ok } from "./harness.mjs";
import { contactsOf, hostsIn, noteProblems, talks } from "../tools/plugin_notes.mjs";

// Hosts in a plugin's code that it doesn't contact, and why.
const LINK = "a link that opens in the browser when you click it";
const NOT_CONTACTED = {
    CustomRPC: { "i.imgur.com": "an example in a help text", "media.tenor.com": "an example in a help text" },
    LoadingQuotes: { "bit.ly": "part of a quote" },
    MessageLatency: { "www.w3.org": "the name of the SVG format" },
    MusicRichPresence: {
        "example.org": "an example in an empty field", "api.example.org": "an example in an empty field",
        "www.last.fm": LINK, "listenbrainz.org": LINK, "github.com": "Cinder's address in the User-Agent MusicBrainz asks for",
        "i.ytimg.com": "the address of a cover goes to Discord, which loads it",
    },
    OpenInApp: { "steamcommunity.com": "a link for the Steam app" },
    ReplaceGoogleSearch: { "google.com": "an example in an empty field" },
    ReviewDB: { "reviewdb.mantikafasi.dev": LINK, "github.com": LINK },
    ShowConnections: Object.fromEntries(["www.twitch.tv", "www.youtube.com", "bsky.app", "steamcommunity.com", "www.reddit.com", "twitter.com", "x.com",
        "open.spotify.com", "github.com", "roblox.com", "www.ebay.com", "www.tiktok.com", "www.instagram.com", "letterboxd.com", "${c.id}"].map(h => [h, LINK])),
    SpotifyControls: { "open.spotify.com": LINK },
    SpotifyShareCommands: { "open.spotify.com": "a link in the message that you send" },
};

// Contacts that a plugin reaches through another part of Cinder, and the file that names the host. Only these: a plugin's
// other contacts have to be in its own code.
const THROUGH = {
    SpotifyShareCommands: { "api.spotify.com": "runtime/js/cinder/stores.js" },   // SpotifyStore looks the song up
    Updater: { "cinder.inimi.dev": "launcher/updater.py" },   // the launcher checks for updates, the plugin only shows it
};

// Plugins whose code asks something by itself, without a contact outside Discord, and what they ask.
const DISCORD_ONLY = {
    CopyFileContents: "the attachment, from Discord's own server",
    ExpressionManager: "emojis, stickers and attachments, from Discord's own servers",
    ImplicitRelationships: "UserAffinitiesStore, which asks Discord",
    VcNarrator: "the speech program on Linux, over its local socket",
};

const { transform } = createRequire(path.join(R, "tools", "package.json"))("esbuild");
const C = bootCinder({ now: () => 1000, pluginEnabled: () => false, nativeHelpers: plugin => JSON.stringify(NATIVE_HELPERS[plugin] ?? []) });

// The parts of Discord that a NativePatch names (core/features.h) look like hosts.
const PARTS = new Set(C.host.features().map(f => f.toLowerCase()));
const isPart = h => PARTS.has(h) || h.startsWith("hook.");

// A plugin's own code without its comments, and without its notes (they name the hosts themselves).
async function codeOf(dir) {
    const js = [], native = [];
    for (const f of fs.readdirSync(dir, { recursive: true }).map(String).sort()) {
        if (/(^|[\\/])test[\\/]/.test(f)) continue;
        const loader = /\.([jt]sx?)$/.exec(f)?.[1], text = () => fs.readFileSync(path.join(dir, f), "utf8");
        if (loader) js.push((await transform(text().replace(/^ +contacts: \[[^\]]*\]/gm, ""), { loader, target: "esnext", minifyWhitespace: true, legalComments: "none", charset: "utf8" })).code);
        else if (/\.(cpp|h|mm|c)$/.test(f)) native.push(text().replace(/\/\*[^]*?\*\/|(?<=^|\s)\/\/.*$/gm, ""));
    }
    return { all: [...js, ...native].join("\n"), hosts: [...new Set([...hostsIn(js.join("\n")), ...hostsIn(native.join("\n"), true).filter(h => !isPart(h))])] };
}

const wrong = [], silent = [], mute = [], idle = [], used = new Set();
const dirs = fs.readdirSync(path.join(R, "plugins")).sort();
let noted = 0;
for (const d of dirs) {
    const index = ["index.tsx", "index.ts", "index.jsx", "index.js"].find(f => fs.existsSync(path.join(R, "plugins", d, f)));
    if (!index) continue;
    const from = C.plugins.length;
    await bundle(`plugins/${d}/${index}`);
    const p = C.plugins[from], name = p.name;
    for (const problem of noteProblems(p)) wrong.push(`${name} ${problem}`);
    if (p.privacy?.length || p.security?.length) noted++;
    const contacts = contactsOf(p), known = NOT_CONTACTED[name] ?? {}, { all, hosts } = await codeOf(path.join(R, "plugins", d));
    for (const h of hosts) if (Object.hasOwn(known, h)) used.add(`${name} ${h}`); else if (!contacts.includes(h)) silent.push(`${name}: ${h}`);
    if (talks(all) && !contacts.length) if (DISCORD_ONLY[name]) used.add(`${name} talks`); else mute.push(name);
    for (const h of contacts) if (THROUGH[name]?.[h]) {
        used.add(`${name} ${h}`);
        if (all.includes(h) || !fs.readFileSync(path.join(R, "..", THROUGH[name][h]), "utf8").includes(`//${h}/`)) idle.push(`${name}: ${h} isn't reached through ${THROUGH[name][h]}`);
    } else if (!all.replaceAll("\\.", ".").includes(h)) idle.push(`${name}: ${h}`);
}
check("every plugin has both lists, and every note is short text", wrong, []);
check("a host in a plugin's code is one of its contacts, or NOT_CONTACTED says why not", silent, []);
check("a plugin whose code asks something has contacts, or DISCORD_ONLY says what it asks", mute, []);
check("a contact that no code names is out of date", idle, []);
check("the same goes for NOT_CONTACTED and THROUGH", [NOT_CONTACTED, THROUGH].flatMap(Object.entries).flatMap(([n, hosts]) => Object.keys(hosts).map(h => `${n} ${h}`)).filter(x => !used.has(x)), []);
check("... and for DISCORD_ONLY", Object.keys(DISCORD_ONLY).filter(n => !used.has(`${n} talks`)), []);
ok(`${noted} plugins have a note`, noted > 20 && noted < dirs.length);

// The rules themselves, on made-up plugins.
const problems = (privacy, security = []) => noteProblems({ privacy, security }).length;
const good = { text: "Sends the text to Example." };
check("fine: one or two short sentences, or an empty list", [problems([]), problems([good]), problems([{ text: "Sends it to Example. You can turn that off." }])], [0, 0, 0]);
check("not fine: no list, too many, too long, a third sentence", [problems(undefined), problems(Array(6).fill(good)), problems([{ text: "A".repeat(140) + "." }]),
    problems([{ text: "Sends it. Keeps it. Shows it." }])], [1, 1, 1, 1]);
ok("nor text that nobody sees", problems([{ text: "\u200b".repeat(12) + "." }]) > 0 && problems([{ text: "\u3164".repeat(12) + "." }]) > 0 && problems([{ text: "Sends it\u200b to Example." }]) > 0);
const found = (code, native) => hostsIn(code, native).join(" ");
check("hosts: plain, after a user name, without a dot, with _", [found('fetch("https://evil.example/")'), found('fetch("https://discord.com@evil.example/")'),
    found('fetch("http://localhost:6463/")'), found('fetch("https://evil_host.example/")')], ["evil.example", "evil.example", "localhost", "evil_host.example"]);
check("hosts: one that is put in is named by what stands there", [found("fetch(`https://${a.b}/x`)"), found('fetch("https://"+h+"/x")')], ["${a.b}", "${h}"]);
check("hosts: alone in C++, but no file name", [found('L"api.evil.ai"', true), found('"evil.example.xyz"', true), found('"msglog.jsonl"', true)], ["api.evil.ai", "evil.example.xyz", ""]);
check("hosts: Discord's own don't count", found('"https://cdn.discordapp.com/x" "https://discord.com/"'), "");
check("code that asks something", ["N.fetch(url)", "fetch(settings.store.url)", "WinHttpOpen(", "connect(s,", "refetch()", "try_connect(path)"].map(talks), [true, true, true, true, false, false]);
done();
