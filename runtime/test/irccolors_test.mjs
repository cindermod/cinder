// Node test: IrcColors and the "author" kind of userColor it answers (js/cinder.js, asked by
// ui/message_header.cpp). The native side runs in test/authorcolor_native_test.cpp.
// Run: node runtime/test/irccolors_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const enabled = { IrcColors: false };
const stored = new Map();
let changed = 0;
const C = bootCinder({
    decorationsChanged: () => { changed++; },
    pluginEnabled: n => enabled[n] ?? false, dataLoad: () => "{}", dataSave: () => {},
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const [{ default: Plugin }, { hash }] = await bundle(["plugins/ircColors/index.ts", "plugins/ircColors/xxhash64.ts"]);
C.sync();

// XXH64's published values, and one over 32 bytes.
check("xxhash64: empty", hash("").toString(16), "ef46db3751d8e999");
check("xxhash64: a", hash("a").toString(16), "d24ec4f1a98c6e5b");
check("xxhash64: abc", hash("abc").toString(16), "44bc2cf5ad770999");
check("xxhash64: 39 bytes", hash("Nobody inspects the spammish repetition").toString(16), "fbcea83c8a378bf1");

const msg = (author, guild) => JSON.stringify({ id: "5", channel_id: "20", guild_id: guild, author: author && { id: author } });
const ask = (author = "123456789012345678", guild = "10", colored = "") => C.authorColor(msg(author, guild), "alice", colored);
const rgb = s => [16, 8, 0].map(n => Number(s) >> n & 255);

check("named as Vencord's", Plugin.name, "IrcColors");
check("off: Phoenix's colour", ask(), "");
enabled.IrcColors = true;
C.sync();
const one = ask();
check("on: a colour, always the same", [/^\d+$/.test(one), ask()], [true, one]);
check("hsl(h, 100%, 70%)", [Math.max(...rgb(one)), Math.min(...rgb(one))], [255, 102]);
check("another user, another colour", ask("223456789012345678") !== one, true);
check("the hue is the hash's", [...Array(20).keys()].every(i => {
    const id = String(300000000000000000n + BigInt(i) * 7919n), [r, g, b] = rgb(ask(id)), hue = Number(hash(id) % 360n);
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    const h = 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
    return Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue)) < 1;
}), true);

const S = Plugin.settings.store;
const before = changed;
S.seed = "x";
check("a setting drops the kept colours", changed > before, true);
check("another seed, other colours", ask() !== one, true);
S.seed = "";
S.saturation = 0;
check("no saturation: grey", new Set(rgb(ask())).size, 1);
S.saturation = 100;
S.lightness = 0;
check("lightness 0 is still a colour", ask(), String(0x010101));
S.lightness = 500;
check("lightness is at most 100", ask(), String(0xffffff));
S.lightness = 70;

S.applyColorOnlyToUsersWithoutColor = true;
check("only users without a colour", [ask(undefined, "10", "1"), ask()], ["", one]);
S.applyColorOnlyToUsersWithoutColor = false;
check("else a role colour is replaced", ask(undefined, "10", "1"), one);
S.applyColorOnlyInDms = true;
check("only in DMs", [ask(), ask(undefined, null)], ["", one]);
S.applyColorOnlyInDms = false;

check("an author not known yet", ask(null), "\x01");
check("other places keep Phoenix's colour", ["voice", "mention", "roleHeader", "typing"].map(k => C.userColor(k, "10", "1", "alice")), ["", "", "", ""]);
enabled.IrcColors = false;
C.sync();
check("off again", ask(), "");
done();
