// Plugins that need roles and permissions, in a client that can't give whole servers (Discord's Phoenix).
import { startPhone } from "./phone.mjs";
import { check, done } from "./harness.mjs";

const NEEDS = ["gateway.events", "menu.guild", "modal", "navigate", "rest"];
{
    const p = await startPhone({ plugins: ["serverInfo", "viewRaw"], client: [...NEEDS, "menu.message", "clipboard", "toast"] });
    for (const f of [...NEEDS, "menu.message", "clipboard", "toast"]) p.client.state(f, "yes");
    await p.settle();
    const { state, missing, started } = p.status("ServerInfo");
    check("off, and the settings know what it lacks", [state, missing, started], ["no", ["gateway.servers"], false]);
    check("the user's choice stays", p.setting("ServerInfo"), true);
    const raw = p.status("ViewRaw");
    check("one that only loses something runs", [raw.state, raw.without.includes("gateway.servers"), raw.started], ["yes", true, true]);
}
{
    const p = await startPhone({ plugins: ["serverInfo"], client: [...NEEDS, "gateway.servers"] });
    for (const f of NEEDS) p.client.state(f, "yes");
    await p.settle();
    check("still being looked for: on", p.status("ServerInfo").started, true);
    p.client.state("gateway.servers", "missing");
    await p.settle();
    check("not there: off", [p.status("ServerInfo").started, p.setting("ServerInfo")], [false, true]);
    p.client.state("gateway.servers", "yes");
    await p.settle();
    check("there after all: on again by itself", p.status("ServerInfo").started, true);
}
{   // ---- Discord's React Native client: its stores, and in each the function that Cinder calls ----
    const CALLS = { GuildStore: "getGuild", ChannelStore: "getMutableGuildChannelsForGuild", GuildRoleStore: "getUnsafeMutableRoles", GuildMemberStore: "getSelfMember" };
    // As Discord's: an object of a class, so the functions are on its prototype.
    const store = name => () => { class Store { } if (name) Store.prototype[name] = () => undefined; return { default: new Store() }; };
    const files = changed => Object.fromEntries(Object.entries({ ...CALLS, ...changed }).map(([file, name]) => [`stores/${file}.tsx`, store(name)]));
    const state = async discord => (await startPhone({ plugins: [], discord })).state("gateway.servers");
    check("all are there", await state(files()), "yes");
    for (const [file, name] of Object.entries(CALLS)) check(`without ${name}: missing`, await state(files({ [file]: "renamed" })), "missing");
    check("a store without anything", await state({ ...files(), "stores/GuildStore.tsx": () => ({}) }), "missing");
    const { "stores/GuildRoleStore.tsx": roles, ...others } = files();
    check("one that hasn't loaded: still looked for", await state(others), "starting");
}
done();
