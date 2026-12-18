// Node test: AccountPanelServerProfile's and SpotifyControls' menus through the real cinder.js:
// openContextMenu -> navMenu (what native draws) -> menuAction (a click). Native, the current user
// and channel, and Spotify's request are faked. Run: node test/menus_test.mjs (needs tools/npm install).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

// The two plugins bundled with Cinder's own js/ modules ("@webpack/common", "cinder/ui", ...).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-menus-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, [
    `export { default as APSP } from ${JSON.stringify(path.join(R, "plugins/accountPanelServerProfile/index.tsx"))};`,
    `export { AlbumContextMenu } from ${JSON.stringify(path.join(R, "plugins/spotifyControls/PlayerComponent.tsx"))};`,
    `export { SpotifyStore } from ${JSON.stringify(path.join(R, "plugins/spotifyControls/SpotifyStore.ts"))};`,
    `export * as common from "@webpack/common";`,
].join("\n"));
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
    plugins: [{ name: "export-album-menu", setup(b) {   // AlbumContextMenu is not exported
        b.onLoad({ filter: /PlayerComponent\.tsx$/ }, a => ({ contents: fs.readFileSync(a.path, "utf8") + "\nexport { AlbumContextMenu };\n", loader: "tsx" }));
    } }],
});

const opened = [];
let clock = 1000;   // Cinder's timers run off N.now() when the JS loop calls __cinder.tick()
globalThis.__native = new Proxy({
    now: () => clock,
    contextMenuOpen: navId => { opened.push(navId); return true; },
    pluginEnabled: () => true, log: () => { },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { APSP, AlbumContextMenu, SpotifyStore, common } = await import(pathToFileURL(bundle).href);
let n = 0, bad = 0; const check = (name, ok, extra = "") => { n++; if (!ok) bad++; process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : "  " + extra) + "\n"); };
const items = () => JSON.parse(C.navMenu(opened.at(-1)));

// ---- AccountPanelServerProfile ----------------------------------------------------------------
common.UserStore.getCurrentUser = () => ({ id: "1", username: "me" });
let channel = null;
common.SelectedChannelStore.getChannelId = () => channel?.id;
common.ChannelStore.getChannel = id => (channel && id === channel.id ? channel : undefined);
APSP.start();

channel = { id: "10", guild_id: undefined };   // a DM
C.uiClick(0x7fff0001, 2);
let it = items();
check("outside a server: the menu opens", opened.length === 1, JSON.stringify(opened));
check("outside a server: View Server Profile is there, disabled", it.length === 1 && it[0].label === "View Server Profile" && it[0].disabled === true, JSON.stringify(it));
C.menuAction("Cinder", `${opened.at(-1)}|${it[0].id}`);
check("outside a server: clicking it does nothing (no error)", true);

channel = { id: "11", guild_id: "500" };
C.uiClick(0x7fff0001, 2);
it = items();
check("in a server: enabled, with Phoenix's profile action", it.length === 1 && !it[0].disabled && it[0].phoenixAction?.type === "openUserProfile" && it[0].phoenixAction.guildId === "500", JSON.stringify(it));

const kids = [];
channel = { id: "10" };
APSP.contextMenus["user-profile-actions"](kids, { user: { id: "1" } });
check("profile '...' menu: nothing outside a server (Vencord has no item there)", kids.length === 0, JSON.stringify(kids));
channel = { id: "11", guild_id: "500" };
APSP.contextMenus["user-profile-actions"](kids, { user: { id: "1" } });
check("profile '...' menu: the item inside a server", kids.length === 1 && !kids[0].props.disabled);
APSP.stop();

// ---- SpotifyControls: the cover menu's volume slider -------------------------------------------
const sent = [];
SpotifyStore.setVolume = v => { sent.push(v); return Promise.resolve(); };
SpotifyStore.volume = 40;
const track = { album: { id: "alb", image: { url: "x", width: 1, height: 1 } } };
C.openContextMenu(undefined, () => AlbumContextMenu({ track }));
it = items();
const labels = it.map(i => `${i.label}${i.disabled ? " (off)" : ""}`);
check("cover menu: Open Album, View Album Cover, then the volume rows", labels.join(" | ") === "Open Album | View Album Cover | Volume: 40 (off) | Lower to 30 | Raise to 50", labels.join(" | "));
const raise = it.find(i => /^Raise/.test(i.label));
C.menuAction("Cinder", `${opened.at(-1)}|${raise.id}`);
clock += 299; C.tick();
check("Raise: nothing sent before the 300 ms wait", sent.length === 0, JSON.stringify(sent));
clock += 1; C.tick();
check("Raise: one setVolume(50) after 300 ms", JSON.stringify(sent) === "[50]", JSON.stringify(sent));

SpotifyStore.volume = 100;
C.openContextMenu(undefined, () => AlbumContextMenu({ track }));
it = items();
check("at 100: Raise disabled, Lower enabled", it.find(i => /^Raise/.test(i.label))?.disabled === true && it.find(i => /^Lower/.test(i.label))?.disabled === false, JSON.stringify(it.slice(2)));

fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write(`${n} checks, ${bad} failing\n`);
process.exit(bad ? 1 : 0);
