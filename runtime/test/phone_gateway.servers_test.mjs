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
{   // ---- Discord's React Native client says it when its stores are there ----
    const store = () => ({ default: {} });
    const files = Object.fromEntries(["GuildStore", "ChannelStore", "GuildRoleStore", "GuildMemberStore"].map(n => [`stores/${n}.tsx`, store]));
    const p = await startPhone({ plugins: [], discord: files });
    check("React Native has them", p.state("gateway.servers"), "yes");
    delete files["stores/GuildRoleStore.tsx"];
    const q = await startPhone({ plugins: [], discord: files });
    check("without the roles it goes on looking", q.state("gateway.servers"), "starting");
}
done();
