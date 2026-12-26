// Exercise the checker profiles through cinder.js's actual feature and plugin gates.
import { profiles } from "../tools/check-plugin/profiles.mjs";
import { bootCinder, check, done } from "./harness.mjs";

check("profile IDs", profiles.map(p => p.id), ["windows", "linux", "macos", "ios-react-native", "ios-phoenix", "android"]);
check("only Android has no result", profiles.filter(p => p.skip).map(p => [p.id, p.skip]), [["android", "No result yet"]]);

const draft = { requires: ["message.send"], onBeforeMessageSend() {}, contextMenus: { message() {} } };
for (const { id, info, skip } of profiles) {
    const ios = id.startsWith("ios-");
    const client = ios ? id.slice(4) : "phoenix";
    const arch = ["windows", "linux"].includes(id) ? "x64" : "arm64";
    if (skip) {
        check("Android claims no features", info.features, {});
        continue;
    }
    const { host } = bootCinder({ hostInfo: () => JSON.stringify(info) });
    check(id + " identity", [host.info().contract, host.platform(), host.info().client, host.info().arch],
        [1, ios ? "ios" : id, client, arch]);
    check(id + " explicit features only on phones", host.full(), ios);
    check(id + " a keyboard-only plugin", host.usable({ onKeyDown() {} }), !ios && id !== "linux");
    check(id + " draft plugin can start", host.usable(draft), true);
    check(id + " optional menu limitation", host.notes(draft).length, id === "ios-phoenix" ? 1 : 0);
    check(id + " required menu gates startup", host.usable({ ...draft, requires: ["menu.message"] }), id !== "ios-phoenix");
    if (ios) {
        const expected = ["core", "message.send"];
        if (client === "react-native") expected.push("menu.message", "http.request", "toast");
        check(id + " minimal feature set", host.features().filter(host.has).sort(), expected.sort());
        check(id + " no unknown features", Object.keys(info.features).filter(f => !host.features().includes(f)), []);
    }
}
done();
