// Old plugin and option names in Vencord exports and in settings left from a previous installation.
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const entries = ["alwaysExpandRoles", "fullSearchContext", "gifProviderSwitcher", "noBlockedMessages", "musicRichPresence", "shikiCodeblocks"];
const aliases = [
    ["ShowAllRoles", "AlwaysExpandRoles"],
    ["SearchReply", "FullSearchContext"],
    ["TenorGifSearch", "GifProviderSwitcher"],
];
const fields = [
    ["NoBlockedMessages", "ignoreBlockedMessages", "ignoreMessages", false, false],
    ["MusicRichPresence", "showLastFmLogo", "showLogo", false, false],
    ["ShikiCodeblocks", "tryHljs", "tryDiscordHighlighter", "ALWAYS", 3],
];

async function load(data = {}) {
    const writes = [];
    bootCinder({
        now: () => 1000, pluginEnabled: () => false,
        pluginSettings: p => JSON.stringify(data[p]),
        settingGet: (p, k) => JSON.stringify(data[p]?.[k]),
        settingSet: (p, k, v) => {
            writes.push([p, k]);
            (data[p] ??= {})[k] = JSON.parse(v);
            return true;
        },
    });
    const [{ planImport }] = await bundle(["cinder/vencordImport", ...entries.map(n => "plugins/" + n)], { imports: BOOT_IMPORTS });
    const plan = plugins => planImport(JSON.stringify({ settings: { plugins } }));
    return { plan, writes };
}

const { plan, writes } = await load();
const changes = p => [p.on, p.options.map(o => [o.plugin, o.key, o.to]), p.unknownOn, p.unknownOff, p.unknownOptions];
for (const [old, name] of aliases) {
    check("recognize " + old, changes(plan({ [old]: { enabled: true } })), [[name], [], [], [], []]);
    const both = { [old]: { enabled: true }, [name]: { enabled: false } };
    check("the new plugin name wins: " + name, changes(plan(both)), [[], [], [], [], []]);
    check("also in the other order: " + name, changes(plan(Object.fromEntries(Object.entries(both).reverse()))), [[], [], [], [], []]);
}
for (const [name, old, key, value, expected] of fields) {
    check("recognize " + old, changes(plan({ [name]: { [old]: value } })), [[], [[name, key, expected]], [], [], []]);
    const current = name === "ShikiCodeblocks" ? "SECONDARY" : true;
    check("the new key wins: " + key, changes(plan({ [name]: { [old]: value, [key]: current } })), [[], [], [], [], []]);
    check("also in the other order: " + key, changes(plan({ [name]: { [key]: current, [old]: value } })), [[], [], [], [], []]);
    const bad = plan({ [name]: { [old]: "unknown" } });
    check("the old value still has to fit: " + key, [bad.options, bad.unknownOptions.map(o => o.key)], [[], [key]]);
}
check("renamed plugin and option together", changes(plan({ LastFMRichPresence: { showLastFmLogo: false } })),
    [[], [["MusicRichPresence", "showLogo", false]], [], [], []]);
check("the old key only applies to its plugin", plan({ ShikiCodeblocks: { ignoreBlockedMessages: false } }).unknownOptions.map(o => o.key), ["ignoreBlockedMessages"]);
check("planning does not save", writes, []);

const old = {}, both = {};
for (const [before, now] of aliases) {
    old[before] = { enabled: true };
    both[before] = { enabled: true };
    both[now] = { enabled: false };
}
for (const [name, previous, key, , value] of fields) {
    old[name] = { [previous]: value };
    both[name] = { [previous]: value, [key]: typeof value === "boolean" ? true : 1 };
}
const prior = JSON.stringify(both);
check("startup leaves existing choices alone", [(await load(both)).writes, JSON.stringify(both)], [[], prior]);
await load(old);
for (const [before, now] of aliases) check("startup copies " + before, old[now]?.enabled, true);
for (const [name, previous, key, , value] of fields) check("startup moves " + previous, old[name]?.[key], value);
done();
