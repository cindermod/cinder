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
    ["5 km", "3.11mi"], ["100 g", "3.53oz(s)"], ["2 kg", "4.41lb(s)"], ["100 km/h", "62.14mph"], ["5 games and 3 mice", "5 games and 3 mice"], ["no units", "no units"],
]);
all("metric", [
    ["68F", "20.00°C"], ["10 inches", "25.40cm"], ["1 inch", "2.54cm"], ["6 feet", "1.83m"], ["6'2\"", "1.88m"], ["6 ft 2 in", "1.88m"], ["10 lbs", "4.54kg"],
    ["5 lbs 3 oz", "2.35kg"], ["8 oz", "226.80g"], ["60 mph", "96.56km/h"], ["3 inside, 5 fthings", "3 inside, 5 fthings"],
]);

all("metric", [
    ["5 ft 10 in", "1.78m"], ["6 feet 9.5 inches", "2.07m"], ["5.5 ft 10 in", "1.93m"],
    ["5'11", "1.80m"], ["5 ft 11\"", "1.80m"], ["5′ 11″", "1.80m"], ["5’11”", "1.80m"], ["5,5'10.5\"", "1.94m"],
    ["5 feet 10,5 inches", "1.79m"], ["1,5 lb 8 oz", "0.91kg"], ["24 ft", "7.32m"],
    ["68 F", "20.00°C"], ["68 °F", "20.00°C"], ["68°f", "20.00°C"], ["3 f", "3 f"],
    ["-10 °F", "-23.33°C"], ["−40 °F", "-40.00°C"], ["1000 ounces", "28349.52g"],
    ["A12ft 1,000 ft 10 in 5'1,000\"", "A12ft 1,000 ft 10 in 5'1,000\""],
    ["5 ft 1,000 in 5 lb 1,000 oz", "5 ft 1,000 in 5 lb 1,000 oz"],
    ["<@123>60 mph and 10 lbs.", "<@123>96.56km/h and 4.54kg."],
    ["10ft/12ft", "3.05m/3.66m"], ["1/2 in", "1/2 in"], ["$5 in total, €12.50 in total", "$5 in total, €12.50 in total"],
]);
all("imperial", [
    ["1,5 km", "0.93mi"], ["1,25 km", "0.78mi"], ["1,000 kg", "1,000 kg"],
    ["1,000.5 kg", "2205.72lb(s)"], ["1,234,567 g", "43548.07oz(s)"],
    ["70 kg", "154.32lb(s)"], ["1.8288m", "6ft"], ["100 m/s", "100 m/s"],
    ["1m3cm", "1m3cm"], ["@5km 42kg_user 東京12km", "@5km 42kg_user 東京12km"],
    ["<@!123>1,5 km!", "<@!123>0.93mi!"],
    ["in 2024 5 km", "in 2024 3.11mi"], ["in 2024 123 km", "in 2024 76.43mi"], ["5km,10km", "3.11mi,6.21mi"], ["5-10 km", "5-10 km"],
    ["1 000 km 1 234 567 g 1 000,5 kg .5 km", "1 000 km 1 234 567 g 1 000,5 kg .5 km"],
]);

// Surround the same measurement with text and verify the whole replacement for every unit.
for (const [mode, units] of [["metric", ["F", "ft", "in", "lb", "oz", "mph", "ft 10 in", "'10\"", "lb 10 oz"]],
    ["imperial", ["C", "cm", "m", "km", "g", "kg", "km/h"]]]) {
    for (const unit of units) {
        const as = n => n + (unit.startsWith("'") ? "" : " ") + unit;
        const expected = convert(as("12.5"), mode);
        ok(mode + " converts " + unit, expected !== as("12.5"));
        all(mode, [
            ["(" + as("12,5") + ")", "(" + expected + ")"],
            [as("12") + "2", as("12") + "2"],
            [as("1,000.5"), convert(as("1000.5"), mode)],
            [as("1,234,567"), convert(as("1234567"), mode)],
            ...["1,000", "1,2,3", "12.3.4", "1.000,5", "1,23,456"].map(n => [as(n), as(n)]),
        ]);
    }
}

for (const [mode, sample, expected] of [["metric", "12ft", "3.66m"], ["imperial", "5km", "3.11mi"]]) {
    const link = "https://example.invalid/" + sample;
    for (const token of [link, "<" + link + ">", "[" + sample + "](" + link + ")", "`" + sample + "`",
        "```\n" + sample + "\n```", "<:" + sample + ":123>", "</" + sample + ":123>", ":" + sample + ":", "<@123>"]) {
        all(mode, [[token + " " + sample, token + " " + expected]]);
    }
}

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
check("a hidden measure alone has no menu", menu("||5 km||"), []);
check("no joining units across hidden words", menu("5 ||skip|| km"), []);
const mixed = "5 km ||answer 2 kg||";
menu(mixed); C.menuAction("UnitConverter", actionId);
check("only visible units in the result", under(), "3.11mi [spoiler] - Dismiss");
update({ content: mixed });
check("an unchanged spoiler leaves the result alone", under(), "3.11mi [spoiler] - Dismiss");
update({ content: "5 km ||answer 3 kg||" });
check("an edit inside a spoiler clears the result", under(), "");
menu(mixed); update({ content: "5 km ||new words||" }); C.menuAction("UnitConverter", actionId);
check("the menu is stale after a hidden edit too", under(), "");
menu("||one `||`\n2 kg|| and `||2 kg||` 5 km"); C.menuAction("UnitConverter", actionId);
check("a multiline spoiler and literal code", under(), "[spoiler] and `||2 kg||` 3.11mi - Dismiss");
show();
P.stop();
check("off: gone", under(), "");
done();
