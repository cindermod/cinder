// When Discord stops working (plugins/updater/discord.ts): what the page and the notice say in each state, how often a notice
// comes, and that its buttons only hand the launcher a request.
// Run: node runtime/test/discord_end_test.mjs  (needs npm install in runtime/tools).
import { setTimeout as sleep } from "node:timers/promises";      // (the global one is Cinder's here)
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const calls = [], toasts = [], shown = [];
let sends = true;
bootCinder({
    now: () => 1000, pluginEnabled: () => true, modalOpen: () => false, noticeClear: () => { },
    noticeShow: (id, text, button) => { shown.push([text, button]); return true; },
    toast: text => { toasts.push(text); return true; },
    discordRequest: action => { calls.push(action); return sends; },
    discordQuit: () => { calls.push("quit"); return false; },
});
const { describeEnd, endNotice, endOf, tellEnd, startEnd, stopEnd, SelectedChannelStore, currentNotice } = await bundle({ ts: `
    export * from "${"PLUGIN"}";
    export { SelectedChannelStore } from "@webpack/common";
    import * as Notices from "@api/Notices";
    export const currentNotice = () => Notices.currentNotice;
`.replace("PLUGIN", new URL("../plugins/updater/discord.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")) }, { imports: BOOT_IMPORTS });

const DAY = 864e5, END = 1799187628, NOW = days => END * 1000 - days * DAY;
const d = (extra = {}) => ({ version: "2.0.7", end: END, day: "5 January", time: "23:20", ready: "", getting: false, why: "", go: 0, tried: 0, ...extra });
const say = (state, days) => { const v = describeEnd(d(state), NOW(days)); return [v.text, v.detail, v.button]; };
const soon = "This version of Discord stops working on 5 January.", last = "This version of Discord stops working on 5 January at 23:20.";

check("nothing is known", [describeEnd(null), endOf(null), endOf({ installed: true }), endOf({ installed: true, discord: { end: 0 } }), endOf({ installed: false, discord: d() })], [null, null, null, null, null]);
check("long before: only the page says it", [say({}, 9), endNotice(d(), undefined, NOW(9))], [[soon, undefined, undefined], null]);
check("5 days before", say({}, 4.9), [soon, undefined, "Update now"]);
check("the last 2 days: with the time", say({}, 1.9), [last, undefined, "Update now"]);
check("the new one is ready", say({ ready: "2.0.9" }, 3), [soon, "The new version is ready. It opens the next time you start Discord.", "Restart now"]);
check("it is prepared", say({ getting: true }, 3), [soon, "Cinder is preparing the new version.", undefined]);
check("Cinder doesn't support it yet", say({ why: "unsupported" }, 1), [last, "Cinder doesn’t support the new version yet. It keeps looking.", undefined]);
check("there is none", say({ why: "none" }, 1), [last, "Discord hasn’t released a new version yet.", undefined]);
check("offline and failed: it can be tried again", [say({ why: "offline" }, 3)[2], say({ why: "failed" }, 3)[2]], ["Update now", "Update now"]);
check("after the end", say({ ready: "2.0.9" }, -0.1)[0], "This version of Discord has stopped working.");
check("no button that can't help is in a notice before the last days", ["unsupported", "none"].map(why => [endNotice(d({ why }), undefined, NOW(4)), !!endNotice(d({ why }), undefined, NOW(1))]), [[null, true], [null, true]]);
{
    const key = endNotice(d(), undefined, NOW(4)).key, at = NOW(4);
    check("closed: not again for a day, unless there is something new", [
        endNotice(d(), { key, at }, at + 23 * 36e5), !!endNotice(d(), { key, at }, at + 25 * 36e5), !!endNotice(d({ ready: "2.0.9" }), { key, at }, at + 6e4),
        !!endNotice(d(), { key, at }, NOW(1.9)), !!endNotice(d(), { key, at: at + 400 * DAY }, at)], [null, true, true, true, true]);
}

let stored;
startEnd(() => null, { get: () => stored, set: v => { stored = v; } });
const info = extra => ({ installed: true, mode: "off", discord: d(extra) });      // (Cinder's own updates off: the same)
const channel = SelectedChannelStore.getVoiceChannelId;
SelectedChannelStore.getVoiceChannelId = () => "1";
tellEnd(info(), NOW(4));
check("not over a call", shown.length, 0);
SelectedChannelStore.getVoiceChannelId = channel;
tellEnd(info(), NOW(4));
tellEnd(info(), NOW(3.9));
check("one notice", shown, [[soon, "Update now"]]);
sends = false;
currentNotice().callback();
check("the launcher can't be asked: it stays", [calls, toasts.length, !!currentNotice(), stored], [["get"], 1, true, undefined]);
sends = true;
currentNotice().callback();
await sleep(50);
check("Update now", [calls, !!currentNotice(), !!stored], [["get", "get"], false, true]);
tellEnd(info({ getting: true }), NOW(3.9));
tellEnd(info({ ready: "2.0.9" }), NOW(3.9));
check("and then: ready", shown.at(-1), [soon + " The new version is ready. It opens the next time you start Discord.", "Restart now"]);
check("a Windows notification doesn't promise a restart", currentNotice().notificationButton, "OK");
currentNotice().onNotificationClick();
check("a click on a Windows notification doesn't close Discord", calls, ["get", "get"]);
stopEnd();
done();
