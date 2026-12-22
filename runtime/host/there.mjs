// What the iOS app has today, from its files: both halves of a feature, or the system's. Loader.m leaves out what isn't ready.
// The list of plugins (table.mjs --plugins) and test/phone_plugins_test.mjs go by this.
import { readdirSync, readFileSync } from "node:fs";

const at = p => new URL(p, import.meta.url), read = p => readFileSync(at(p), "utf8").replace(/\r\n/g, "\n");
const names = folder => readdirSync(at(folder)).map(f => f.replace(/\.\w+$/, ""));
const halves = new Set(names("features")), client = new Set(names("react-native"));
const framework = readdirSync(at("../platform/ios/Framework")).filter(f => f.endsWith(".swift")).map(f => read(`../platform/ios/Framework/${f}`)).join("");
// The features that the system does.
export const system = new Set([...names("../platform/ios/System"), ...[...framework.matchAll(/@objc\(CinderSystem_(\w+)\)\nfinal class/g)].map(m => m[1].replace(/_/g, "."))]);
const left = /NSArray \*notReady = @\[(.*?)\];/.exec(read("../platform/ios/Loader/Loader.m"));
// Without this line nobody knows what is off, and the count would be too high.
if (!left) throw new Error("Loader.m: the list of what isn't ready (notReady = @[...]) isn't there. Change there.mjs with it.");
export const notReady = [...left[1].matchAll(/@"([^"]+)"/g)].map(m => m[1]);
export function there(id) {
    if (id === "core" || system.has(id)) return true;
    if (notReady.includes(id)) return false;
    const [, as, alone] = halves.has(id) && /as: "([^"]+)"|(alone): true/.exec(read(`features/${id}.js`)) || [];
    return as ? there(as) : !!alone || client.has(id) && (halves.has(id) || id.startsWith("hook."));
}
