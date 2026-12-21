import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const values = new Map();
const C = bootCinder({
    pluginEnabled: () => true,
    settingGet: (p, k) => values.get(p + "." + k),
    settingSet: (p, k, v) => values.set(p + "." + k, v)
});
const { default: plugin } = await bundle("plugins/wave/index.ts", {
    imports: BOOT_IMPORTS
});
C.sync();

function send(content) {
    const result = C.http("req:POST /channels/:id/messages",
        "/channels/123/messages", 0, JSON.stringify({ content }));
    return result ? JSON.parse(result).content : content;
}
check("default", send("hi o/"), "hi 👋");
plugin.settings.store.wave = "hello";
check("custom", send("o/ o/"), "hello hello");
check("unchanged", send("hi"), "hi");
done();
