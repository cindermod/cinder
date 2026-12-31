// Exercise the real friend commands with synthetic replies. No request leaves this process.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const requests = [], notices = [];
let held = false, enabled = true;
const C = bootCinder({
    pluginEnabled: () => enabled, now: () => 1000, changesHeld: () => held,
    settingGet: (_, key) => key === "welcomeSeen" ? "true" : undefined,
    rest: (id, method, url) => { requests.push({ id, method, url }); return true; },
});
const [{ default: plugin }, { FluxDispatcher }] = await bundle(["plugins/friendInvites/index.tsx", "@webpack/common"], { imports: BOOT_IMPORTS });
C.sync();
ok("FriendInvites started", plugin.started);
const ready = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id }, guilds: [] } }));
ready("10");
FluxDispatcher.subscribe("MESSAGE_CREATE", ({ message }) => {
    if (message?.flags === 64) notices.push([message.channel_id, message.content]);
});
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const answer = async (command, method, body, before = () => {}) => {
    C.runCommand("/" + command, "77");
    await settle();
    const r = requests.shift();
    check(command + " request", [r?.method, r?.url], [method, "/users/@me/invites"]);
    before();
    C.restDone(r.id, method === "DELETE" ? 204 : 200, JSON.stringify(body), "");
    await settle();
    return notices.splice(0);
};
const invite = { code: "fixture", expires_at: "2030-01-01T00:00:00.000Z", max_uses: 5, uses: 2 };
const create = before => answer("create friend invite", "POST", invite, before);
const view = (before, entries = [invite]) => answer("view friend invites", "GET", entries, before);
const revoke = before => answer("revoke friend invites", "DELETE", null, before);

check("create shows the local result", await create(), [["77", "discord.gg/fixture · Expires: <t:1893456000:R> · Max uses: `5`"]]);
check("view lists uses", await view(), [["77", "_discord.gg/fixture_ · Expires: <t:1893456000:R> · Times used: `2/5`"]]);
check("no active invites", await view(undefined, []), [["77", "You have no active friend invites!"]]);
check("revoke confirms when current", await revoke(), [["77", "All friend invites have been revoked."]]);

check("a new login must not see the previous invite", await create(() => ready("20")), []);
check("an old list cannot follow a reconnect", await view(() => ready("20")), []);
check("two accounts while awaiting a result invalidate it", await view(() => {
    held = true;
    C.accountsChanged();
    held = false;
    C.accountsChanged();
}), []);
check("a restarted plugin cannot publish the old command's result", await revoke(() => {
    enabled = false;
    C.sync();
    enabled = true;
    C.sync();
}), []);
check("a fresh command works after the restart", (await view()).length, 1);
check("no additional requests", requests, []);
done();
