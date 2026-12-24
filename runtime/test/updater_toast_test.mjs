// The Updater's notice where there is no notice bar and notifications are set to "never": it becomes a toast, which nobody
// can answer, so the release must be told again at the next start.
// Run: node runtime/test/updater_toast_test.mjs
import path from "node:path";
import { BOOT_IMPORTS, bootCinder, bundle, check, done, R } from "./harness.mjs";

const saved = new Map([["Cinder.welcomeSeen", "true"]]);
const info = {
    supported: true, installed: "0.9.6", mode: "notify", pagesReady: true,
    state: { state: "available", latest: "0.9.7", build: "b97", available: { version: "0.9.7", build: "b97" } },
};
async function start() {
    const toasts = [], notifications = [];
    bootCinder({
        now: () => 1000,
        settingGet: (p, k) => saved.get(`${p}.${k}`),
        settingSet: (p, k, v) => { saved.set(`${p}.${k}`, v); return true; },
        pluginEnabled: () => true,
        modalOpen: () => false,
        noticeShow: () => false,
        toast: text => { toasts.push(text); return true; },
        notify: (title, body) => notifications.push(body),
    });
    const U = await bundle({ ts: `
        export * from ${JSON.stringify(path.join(R, "plugins/updater/index.tsx"))};
        export { Settings } from "@api/Settings";
    ` }, { imports: BOOT_IMPORTS });
    U.Settings.notifications.useNative = "never";
    U.tellNow(info);
    U.tellNow(info);
    const seen = saved.get("Updater.seen");
    return [toasts.filter(t => t.includes("0.9.7")).length, notifications.length, /available/.test(seen ?? "")];
}
check("a toast, once in this session, and not stored as seen", await start(), [1, 0, false]);
check("the next start tells it again", await start(), [1, 0, false]);
done();
