// Node test: ShowConnections' message menu through the real cinder.js: connections from a profile
// Phoenix loaded, labelled and opened as Discord's platforms module does (getPlatformUserUrl), or
// copied when a platform has no link. Run: node runtime/test/showconnections_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), opened = [], copied = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    openUrl: url => { opened.push(url); return true; }, copy: text => { copied.push(text); return true; },
});
const { default: Plugin } = await bundle("plugins/showConnections");
C.sync();

const accounts = [
    { type: "twitch", id: "t1", name: "some streamer" },
    { type: "youtube", id: "UC_x/y", name: "Chan" },
    { type: "bluesky", id: "did:plc:abc123", name: "me.bsky.social", verified: true },
    { type: "skype", id: "live:me", name: "me" },
    { type: "steam", id: "7656", name: "gamer" },
    { type: "twitter_legacy", id: "1", name: "old_handle" },
    { type: "twitter", id: "2", name: "new_handle" },
    { type: "spotify", id: "sp user", name: "Spot" },
    { type: "roblox", id: "42", name: "rob" },
    { type: "letterboxd", id: "9", name: "film fan" },
    { type: "mastodon", id: "https://mastodon.social/@me", name: "@me@mastodon.social" },
    { type: "domain", id: "example.com", name: "example.com" },
    { type: "amazon-music", id: "a", name: "amz" },
    { type: "battlenet", id: "b", name: "Hero#1234" },
];
C.http("res:GET /users/:id/profile", "/users/8/profile", 200, JSON.stringify({ user: { id: "8" }, connected_accounts: accounts }));
const menu = JSON.parse(C.messageMenu("ShowConnections", JSON.stringify({ id: "5", channel_id: "c", content: "x", author: { id: "8" } })));
const items = menu.add.filter(i => i.id.startsWith("vc-sc-") && i.id !== "vc-sc-connections");   // submenu items come as "Connections: ..."
check("labels: Discord's platform names", items.map(i => i.label.replace(/^Connections: /, "")), [
    "Twitch: some streamer", "YouTube: Chan", "Bluesky: me.bsky.social \u2713", "Skype: me", "Steam: gamer", "Twitter: old_handle",
    "X: new_handle", "Spotify: Spot", "Roblox: rob", "Letterboxd: film fan", "Mastodon: @me@mastodon.social", "Domain: example.com",
    "Amazon Music: amz", "Battle.net: Hero#1234",
]);
for (const it of items) C.menuAction("ShowConnections", it.id);
check("links: Discord's getPlatformUserUrl", opened, [
    "https://www.twitch.tv/some%20streamer", "https://www.youtube.com/channel/UC_x%2Fy", "https://bsky.app/profile/did:plc:abc123",
    "skype:live%3Ame?userinfo", "https://steamcommunity.com/profiles/7656", "https://twitter.com/old_handle", "https://x.com/new_handle",
    "https://open.spotify.com/user/sp%20user", "https://roblox.com/users/42/profile", "https://letterboxd.com/film%20fan/",
    "https://mastodon.social/@me", "https://example.com/",
]);
check("no link: the name is copied", copied, ["amz", "Hero#1234"]);

done();
