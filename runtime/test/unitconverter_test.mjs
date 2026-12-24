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

const menu = content => JSON.parse(C.messageMenu("UnitConverter", JSON.stringify({ id: "42", channel_id: "7", content })) || "{}").add ?? [];
check("an entry only where there is something to convert", [menu("5 km").length, menu("hello").length, menu("").length], [1, 0, 0]);
const text = el => el == null || typeof el === "boolean" ? "" : Array.isArray(el) ? el.map(text).join("") : typeof el === "object" ? text(el.props?.children ?? el.children) : String(el);
const under = () => text(P.renderMessageAccessory({ message: { id: "42" } }));
check("nothing under the message before", under(), "");
menu("5 km");
C.menuAction("UnitConverter", "vc-convert-units");
ok("the converted text under the message", under().startsWith("3.11mi - Dismiss"), under());
P.stop();
check("off: gone", under(), "");
done();
