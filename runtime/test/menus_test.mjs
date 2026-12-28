// Node test: AccountPanelServerProfile's and SpotifyControls' menus through the real cinder.js:
// openContextMenu -> navMenu (what native draws) -> menuAction (a click). Native, the current user
// and channel, and Spotify's request are faked. Run: node test/menus_test.mjs (needs tools/npm install).
import fs from "node:fs";
import { bootCinder, bundle, done, ok } from "./harness.mjs";

// AlbumContextMenu is not exported: export it.
const exportAlbumMenu = { name: "export-album-menu", setup(b) {
    b.onLoad({ filter: /PlayerComponent\.tsx$/ }, a => ({ contents: fs.readFileSync(a.path, "utf8") + "\nexport { AlbumContextMenu };\n", loader: "tsx" }));
} };

const opened = [];
let clock = 1000;   // Cinder's timers run off N.now() when the JS loop calls __cinder.tick()
const C = bootCinder({
    now: () => clock,
    contextMenuOpen: navId => { opened.push(navId); return true; },
    pluginEnabled: () => true, 
});
// The two plugins bundled with Cinder's own js/ modules ("@webpack/common", "cinder/ui", ...).
const [{ default: APSP }, { AlbumContextMenu }, { SpotifyStore }, common] = await bundle([
    "plugins/accountPanelServerProfile/index.tsx", "plugins/spotifyControls/PlayerComponent.tsx", "plugins/spotifyControls/SpotifyStore.ts", "@webpack/common",
], { plugins: [exportAlbumMenu] });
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
ok("outside a server: the menu opens", opened.length === 1, JSON.stringify(opened));
ok("outside a server: View Server Profile is there, disabled", it.length === 1 && it[0].label === "View Server Profile" && it[0].disabled === true, JSON.stringify(it));
C.menuAction("Cinder", `${opened.at(-1)}|${it[0].id}`);
ok("outside a server: clicking it does nothing (no error)", true);

channel = { id: "11", guild_id: "500" };
C.uiClick(0x7fff0001, 2);
it = items();
ok("in a server: enabled, with Phoenix's profile action", it.length === 1 && !it[0].disabled && it[0].phoenixAction?.type === "openUserProfile" && it[0].phoenixAction.guildId === "500", JSON.stringify(it));

const kids = [];
channel = { id: "10" };
APSP.contextMenus["user-profile-actions"](kids, { user: { id: "1" } });
ok("profile '...' menu: nothing outside a server (Vencord has no item there)", kids.length === 0, JSON.stringify(kids));
channel = { id: "11", guild_id: "500" };
APSP.contextMenus["user-profile-actions"](kids, { user: { id: "1" } });
ok("profile '...' menu: the item inside a server", kids.length === 1 && !kids[0].props.disabled);
APSP.stop();

// ---- SpotifyControls: the cover menu's volume slider -------------------------------------------
// The volume callback belongs to an active player with a confirmed login.
// Keep polling local, just as the volume change itself is recorded locally.
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, guilds: [] } }));
SpotifyStore.poll = async () => {};
SpotifyStore.start();
const sent = [];
SpotifyStore.setVolume = v => { sent.push(v); return Promise.resolve(); };
SpotifyStore.volume = 40;
const track = { album: { id: "alb", image: { url: "x", width: 1, height: 1 } } };
C.openContextMenu(undefined, () => AlbumContextMenu({ track }));
it = items();
const labels = it.map(i => `${i.label}${i.disabled ? " (off)" : ""}`);
ok("cover menu: Open Album, View Album Cover, then the volume rows", labels.join(" | ") === "Open Album | View Album Cover | Volume: 40 (off) | Lower to 30 | Raise to 50", labels.join(" | "));
const raise = it.find(i => /^Raise/.test(i.label));
C.menuAction("Cinder", `${opened.at(-1)}|${raise.id}`);
clock += 299; C.tick();
ok("Raise: nothing sent before the 300 ms wait", sent.length === 0, JSON.stringify(sent));
clock += 1; C.tick();
ok("Raise: one setVolume(50) after 300 ms", JSON.stringify(sent) === "[50]", JSON.stringify(sent));

SpotifyStore.volume = 100;
C.openContextMenu(undefined, () => AlbumContextMenu({ track }));
it = items();
ok("at 100: Raise disabled, Lower enabled", it.find(i => /^Raise/.test(i.label))?.disabled === true && it.find(i => /^Lower/.test(i.label))?.disabled === false, JSON.stringify(it.slice(2)));

const lower = it.find(i => /^Lower/.test(i.label));
SpotifyStore.stop();
C.menuAction("Cinder", `${opened.at(-1)}|${lower.id}`);
SpotifyStore.start();
clock += 300; C.tick();
ok("stopped player ignores a late volume click", JSON.stringify(sent) === "[50]", JSON.stringify(sent));
SpotifyStore.stop();

done();
