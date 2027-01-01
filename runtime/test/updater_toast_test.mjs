// The Updater's notice where there is no notice bar and notifications are set to "never": it becomes a toast, which nobody
// can answer, so the release must be told again at the next start.
// Run: node runtime/test/updater_toast_test.mjs
import path from "node:path";
import { BOOT_IMPORTS, bootCinder, bundle, check, done, R } from "./harness.mjs";

const saved = new Map([["Cinder.welcomeSeen", "true"]]);
const info = {
    supported: true, installed: true, mode: "notify", pagesReady: true,
    state: { state: "available", latest: "0.9.7", build: "b97", available: { version: "0.9.7", build: "b97" } },
};
async function start(current) {
    const toasts = [], notifications = [];
    bootCinder({
        now: () => 1000,
        settingGet: (p, k) => saved.get(`${p}.${k}`),
        settingSet: (p, k, v) => { saved.set(`${p}.${k}`, v); return true; },
        pluginEnabled: () => true,
        modalOpen: () => false,
        noticeShow: () => false,
        toast: text => { toasts.push(text); return !text.includes("Repair / Update"); },
        notify: (title, body) => notifications.push(body),
    });
    const running = {
        name: "running-version",
        setup(build) {
            build.onResolve({ filter: /^cinder[/]version$/ }, () => ({ path: "version", namespace: "running" }));
            build.onLoad({ filter: /.*/, namespace: "running" }, () => ({
                contents: `export const version = ${JSON.stringify(current)}; export const gitHash = "test";`
            }));
        },
    };
    const U = await bundle({ ts: `
        export * from ${JSON.stringify(path.join(R, "plugins/updater/index.tsx"))};
        export { Settings } from "@api/Settings";
    ` }, { imports: BOOT_IMPORTS, plugins: [running] });
    U.Settings.notifications.useNative = "never";
    const upgrade = { version: "1.2.0", from: "1.0.1+abcdef1", result: "ok" };
    const copy = (last = upgrade, extra = {}) => ({
        ...info, platform: "windows", handlesLinks: true, state: { state: "idle", last }, ...extra
    });
    const installed = (last = upgrade, extra = {}, seen = {}) => U.tell(copy(last, extra), seen);
    const old = { ...upgrade, at: "2020-01-01T00:00:00Z" };
    if (current === "1.2.0") {
        const first = installed();
        check("Replace upgrade explains the manual step", first.toast?.text.includes("Repair / Update"), true);
        check("plain 1.0.1 build", installed({ ...upgrade, from: "1.0.1" }).toast?.text, first.toast?.text);
        check("delayed first launch still names the new installer", installed(old).toast?.text.includes("1.2.0 installer"), true);
        check("old unrelated successes stay quiet", installed(old, { handlesLinks: false }).toast, undefined);
        check("only once", installed(upgrade, {}, first.seen).toast, undefined);
        for (const extra of [{ handlesLinks: false }, { handlesLinks: undefined }, { platform: "linux" }]) {
            check("no Windows Replace advice in other modes", installed(upgrade, extra).toast?.text, "Cinder updated to 1.2.0");
            check("no Windows advice on those pages", U.describe(copy(upgrade, extra)).startupAdvice, undefined);
        }
        check("other upgrade paths", installed({ ...upgrade, from: "1.0.10" }).toast?.text, "Cinder updated to 1.2.0");
        check("rollback still reports failure", installed({ ...upgrade, result: "rolled-back" }).toast?.ok, false);
        U.tellNow(copy());
        U.tellNow(copy());
        check("unavailable toast tried once", toasts.filter(t => t.includes("Repair / Update")).length, 1);
        check("the page still explains the repair", U.describe(copy()).startupAdvice?.includes("Repair / Update"), true);
    } else {
        check("older history on a newer manual installation stays quiet", installed(old).toast, undefined);
        check("a newer running version never recommends the older installer", U.describe(copy()).startupAdvice, undefined);
    }
    U.tellNow(info);
    U.tellNow(info);
    const seen = saved.get("Updater.seen");
    return [toasts.filter(t => t.includes("0.9.7")).length, notifications.length, /available/.test(seen ?? "")];
}
check("a toast, once in this session, and not stored as seen", await start("1.2.0"), [1, 0, false]);
check("the next start tells it again", await start("1.2.1"), [1, 0, false]);
done();
