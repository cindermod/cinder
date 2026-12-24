// Node test: every plugin that comes with Cinder says what it does for privacy and security, in sentences that fit
// the Plugins page, and names each host outside Discord that its code names. It can't prove a plugin harmless: an
// address can be put together while it runs, and what is kept or shown isn't looked for. A reviewer reads the code.
// Run: node runtime/test/plugin_notes_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { NATIVE_HELPERS, R, bootCinder, bundle, check, done, ok } from "./harness.mjs";
import { contactsOf, hostsIn, noteProblems } from "../tools/plugin_notes.mjs";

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
        "open.spotify.com", "github.com", "roblox.com", "www.ebay.com", "www.tiktok.com", "www.instagram.com", "letterboxd.com", "${}"].map(h => [h, LINK])),
    SpotifyControls: { "open.spotify.com": LINK },
    SpotifyShareCommands: { "open.spotify.com": "a link in the message that you send" },
};

// Contacts that a plugin reaches through another part of Cinder, and the file that names the host. Only these: a plugin's
// other contacts have to be in its own code.
const THROUGH = {
    SpotifyShareCommands: { "api.spotify.com": "runtime/js/cinder/stores.js" },   // SpotifyStore looks the song up
    Updater: { "cinder.inimi.dev": "launcher/updater.py" },   // the launcher checks for updates, the plugin only shows it
};

const { transform } = createRequire(path.join(R, "tools", "package.json"))("esbuild");
const C = bootCinder({ now: () => 1000, pluginEnabled: () => false, nativeHelpers: plugin => JSON.stringify(NATIVE_HELPERS[plugin] ?? []) });

// A plugin's own code without its comments, and without its notes (they name the hosts themselves).
async function codeOf(dir) {
    const js = [], native = [];
    for (const f of fs.readdirSync(dir, { recursive: true }).map(String).sort()) {
        if (/(^|[\\/])test[\\/]/.test(f)) continue;
        const loader = /\.([jt]sx?)$/.exec(f)?.[1], text = () => fs.readFileSync(path.join(dir, f), "utf8");
        if (loader) js.push((await transform(text().replace(/^ +contacts: \[[^\]]*\]/gm, ""), { loader, target: "esnext", minifyWhitespace: true, legalComments: "none", charset: "utf8" })).code);
        else if (/\.(cpp|h|mm|c)$/.test(f)) native.push(text().replace(/\/\*[^]*?\*\/|(?<=^|\s)\/\/.*$/gm, ""));
    }
    return { all: [...js, ...native].join("\n"), hosts: [...new Set([...hostsIn(js.join("\n")), ...hostsIn(native.join("\n"), true)])] };
}

const wrong = [], silent = [], idle = [], used = new Set();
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
    for (const h of contacts) if (THROUGH[name]?.[h]) {
        used.add(`${name} ${h}`);
        if (all.includes(h) || !fs.readFileSync(path.join(R, "..", THROUGH[name][h]), "utf8").includes(`//${h}/`)) idle.push(`${name}: ${h} isn't reached through ${THROUGH[name][h]}`);
    } else if (!all.replaceAll("\\.", ".").includes(h)) idle.push(`${name}: ${h}`);
}
check("every plugin has both lists, and every note is one short sentence", wrong, []);
check("a host in a plugin's code is one of its contacts, or NOT_CONTACTED says why not", silent, []);
check("a contact that no code names is out of date", idle, []);
check("the same goes for NOT_CONTACTED and THROUGH", [NOT_CONTACTED, THROUGH].flatMap(Object.entries).flatMap(([n, hosts]) => Object.keys(hosts).map(h => `${n} ${h}`)).filter(x => !used.has(x)), []);
ok(`${noted} plugins have a note`, noted > 20 && noted < dirs.length);
done();
