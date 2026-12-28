// Node test: UnitConverter, the conversions and the menu entry that shows them.
// Run: node runtime/test/unitconverter_test.mjs (needs tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const stored = new Map();
const C = bootCinder({ now: () => 1000, pluginEnabled: () => true, settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); return true; } });
const [{ default: P }] = await bundle(["plugins/unitConverter"], { imports: BOOT_IMPORTS });
const { convert } = await bundle("plugins/unitConverter/converter.ts");
C.sync();

const all = (units, cases) => { for (const [from, to] of cases) check(`${units}: ${from}`, convert(from, units), to); };
all("imperial", [
    ["it is 20°C", "it is 68.00°F"], ["-5 c", "23.00°F"], ["10 cm", "3.94in"], ["1.8m", "5ft10.87in"], ["3 meters", "9ft10.11in"],
    ["5 km", "3.11mi"], ["100 g", "3.53oz(s)"], ["2 kg", "4.41lb(s)"], ["100 km/h", "62.15mph"], ["5 games and 3 mice", "5 games and 3 mice"], ["no units", "no units"],
]);
all("metric", [
    ["68F", "20.00°C"], ["10 inches", "25.40cm"], ["1 inch", "2.54cm"], ["6 feet", "1.83m"], ["6'2\"", "1.88m"], ["6 ft 2 in", "1.88m"], ["10 lbs", "4.54kg"],
    ["5 lbs 3 oz", "2.35kg"], ["8 oz", "226.80g"], ["60 mph", "96.54km/h"], ["3 inside, 5 fthings", "3 inside, 5 fthings"],
]);

let actionId;
const menu = (content, extra = {}) => {
    const items = JSON.parse(C.messageMenu("UnitConverter", JSON.stringify({ id: "42", channel_id: "7", content, ...extra })) || "{}").add ?? [];
    actionId = items[0]?.id;
    return items;
};
check("an entry only where there is something to convert", [menu("5 km").length, menu("hello").length, menu("").length], [1, 0, 0]);
const text = el => el == null || typeof el === "boolean" ? "" : Array.isArray(el) ? el.map(text).join("") : typeof el === "object" ? text(el.props?.children ?? el.children) : String(el);
const under = () => text(P.renderMessageAccessory({ message: { id: "42" } }));
check("nothing under the message before", under(), "");
menu("5 km");
C.menuAction("UnitConverter", actionId);
ok("the converted text under the message", under().startsWith("3.11mi - Dismiss"), under());

const update = message => C.flux("MESSAGE_UPDATE", JSON.stringify({ d: { id: "42", channel_id: "7", ...message } }));
const ready = id => C.flux("READY", JSON.stringify({ d: { user: { id, username: "me" }, guilds: [] } }));
const show = () => { menu("5 km"); C.menuAction("UnitConverter", actionId); };
ready("1"); show();
update({ embeds: [] }); update({ content: "5 km", embeds: [{ title: "x" }] });
ok("an update that leaves the text as it is: stays", under().startsWith("3.11mi"), under());
update({ content: "6 km" });
check("the message is edited: gone", under(), "");
show(); ready("1");
ok("a reconnect: stays", under().startsWith("3.11mi"), under());
ready("2");
check("another account: gone", under(), "");
show(); C.flux("LOGOUT", JSON.stringify({ d: {} }));
check("logged out: gone", under(), "");
ready("2");
const previous = menu("5 km", { id: "43" })[0].id;
menu("5 km");
C.menuAction("UnitConverter", previous);
check("a delayed click cannot convert a different message", under(), "");
check("no conversion offered for a deleted message", menu("5 km", { deleted: true }), []);
show();
check("a retained deleted message does not display its conversion", text(P.renderMessageAccessory({ message: { id: "42", deleted: true } })), "");
C.flux("MESSAGE_DELETE", JSON.stringify({ d: { id: "42", channel_id: "7" } }));
check("a deleted message loses its conversion", under(), "");
menu("5 km");
C.flux("MESSAGE_DELETE_BULK", JSON.stringify({ d: { ids: ["41", "42"], channel_id: "7" } }));
C.menuAction("UnitConverter", actionId);
check("a queued click after a bulk deletion is ignored", under(), "");
menu("5 km"); update({ content: "6 km" });
C.menuAction("UnitConverter", actionId);
check("a queued click after editing is ignored", under(), "");
menu("5 km"); ready("3");
C.menuAction("UnitConverter", actionId);
check("a menu from the previous account no longer works", under(), "");
show();
C.flux("CHANNEL_DELETE", JSON.stringify({ d: { id: "7", type: 1 } }));
check("closing a DM removes its conversions", under(), "");
show();
C.flux("THREAD_DELETE", JSON.stringify({ d: { id: "7" } }));
check("removing a thread removes its conversions", under(), "");
menu("5 km", { guild_id: "8" });
C.menuAction("UnitConverter", actionId);
C.flux("GUILD_DELETE", JSON.stringify({ d: { id: "8", unavailable: true } }));
ok("a server outage leaves it in place", under().startsWith("3.11mi"));
C.flux("GUILD_DELETE", JSON.stringify({ d: { id: "8" } }));
check("leaving a server clears its conversions", under(), "");
C.flux("CHANNEL_CREATE", JSON.stringify({ d: { id: "7", guild_id: "9", type: 0 } }));
show();
ok("the message from history is converted", under().startsWith("3.11mi"));
C.flux("GUILD_DELETE", JSON.stringify({ d: { id: "9" } }));
check("leaving a server clears conversions from history too", under(), "");
show();
for (let i = 100; i < 200; i++) {
    menu("5 km", { id: String(i) });
    C.menuAction("UnitConverter", actionId);
}
check("only the latest 100 conversions remain", under(), "");
ok("the latest is still available", text(P.renderMessageAccessory({ message: { id: "199" } })).startsWith("3.11mi"));
show();
P.stop();
check("off: gone", under(), "");
done();
