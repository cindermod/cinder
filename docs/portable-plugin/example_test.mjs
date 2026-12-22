// Run from the repository root with node docs/portable-plugin/example_test.mjs.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "../../runtime/test/harness.mjs";

const source = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL("./index.ts", import.meta.url));
const desktop = { contract: 1, platform: "windows", client: "phoenix", arch: "x64" };
const phone = { contract: 1, platform: "ios", client: "react-native", arch: "arm64",
    features: { core: "yes", "message.send": "yes", "menu.message": "yes", "http.request": "yes" } };

async function start(info, saved = new Map()) {
    const C = bootCinder({
        now: () => 1000,
        hostInfo: () => JSON.stringify(info),
        pluginEnabled: () => true,
        settingGet: (plugin, key) => saved.get(plugin + "." + key),
        settingSet: (plugin, key, value) => saved.set(plugin + "." + key, value),
    }, info.features ? { without: ["runJobs", "waitIO"] } : {});
    const { default: plugin } = await bundle(source, { imports: BOOT_IMPORTS });
    C.sync();
    const description = JSON.parse(C.describe()).find(p => p.name === "DraftPrefix");

    // Exercise the runtime's send and menu paths with synthetic objects. Nothing leaves the test.
    function send(content) {
        const original = JSON.stringify({ content, tts: false });
        const result = C.http("req:POST /channels/:id/messages", "/channels/1/messages", 0, original);
        return JSON.parse(result || original).content;
    }
    function item() {
        const message = JSON.stringify({ id: "2", channel_id: "1", content: "sample" });
        return JSON.parse(C.messageMenu(plugin.name, message))?.add.find(i => i.id === "draft-prefix-toggle");
    }
    return { plugin, description, send, item, toggle: () => C.menuAction(plugin.name, item().id) };
}

for (const host of [
    desktop,
    { ...desktop, platform: "linux" },
    { ...desktop, platform: "macos", arch: "arm64" },
    phone,
    { ...phone, platform: "android" },
]) {
    const saved = new Map();
    const app = await start(host, saved);
    const test = (name, value, expected) => check(host.platform + " " + name, value, expected);
    test("label choices", app.description.options.find(o => o.key === "label").choices,
        [{ label: "Note", value: "Note" }, { label: "Question", value: "Question" }]);
    test("off by default", [app.send("hello"), app.item().label], ["hello", "Turn on draft prefix"]);
    app.toggle();
    test("menu turns it on", [app.send("hello"), app.item().label], ["[Note] hello", "Turn off draft prefix"]);
    test("blank and already labeled text", [app.send(""), app.send("  "), app.send("[Note] hello")],
        ["", "  ", "[Note] hello"]);
    const noText = {};
    app.plugin.onBeforeMessageSend("1", noText);
    test("missing content stays absent", noText, {});
    app.plugin.settings.store.label = "Question";
    const restarted = await start(host, saved);
    test("both preferences survive restart", restarted.send("ready?"), "[Question] ready?");
    restarted.toggle();
    test("menu turns it off", restarted.send("ready?"), "ready?");
}

const saved = new Map([["DraftPrefix.addPrefix", "true"]]);
for (const state of ["no", "missing"]) {
    const app = await start({ ...phone, features: { ...phone.features, "message.send": state } }, saved);
    check("required send hook " + state, [app.plugin.started, app.description.unusable, app.item(), app.send("hello")],
        [false, true, undefined, "hello"]);
}
const limited = await start({ ...phone, features: { ...phone.features, "menu.message": "no" } }, saved);
check("optional menu unavailable, saved prefix still works", limited.send("hello"), "[Note] hello");
limited.plugin.settings.store.addPrefix = false;
check("settings can turn it off without the menu", limited.send("hello"), "hello");
done();
