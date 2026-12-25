// Says once which of the user's plugins are off because this version of Discord broke them
// (core/broken.h, js/cinder.js "hostInfo().off"). Only plugins the user has on; one that protects
// something is always named with what it protects. Told is what the user closed, not what was only shown.
// Also, on its own, which of them can't do anything on this platform yet (js/cinder.js absentLine).
import { FluxDispatcher } from "@webpack/common";
import { NoticeColors, showNotice } from "@api/Notices";

const N = globalThis.__native;
const { host, shownName } = globalThis.__cinder;

function told(key) {
    try {
        const v = JSON.parse(N.settingGet("Cinder", key) ?? "[]");
        return Array.isArray(v) ? v.filter(n => typeof n === "string") : [];
    } catch { return []; }
}
const list = names => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const names = off => list(off.length > 5 ? [...off.slice(0, 4).map(p => shownName(p.name)), `${off.length - 4} more plugins`] : off.map(p => shownName(p.name)));
const open = off => {
    const all = off.filter(p => p.protects).map(p => `${p.protects} (${shownName(p.name)})`);
    return all.length ? ` Not protected until then: ${list(all)}.` : "";
};

// The notice's text for these plugins ([{ name, protects }]).
export function offText(off) {
    const one = off.length === 1;
    return `This version of Discord broke ${names(off)}, so ${one ? "it is" : "they are"} off for now and ${one ? "comes" : "come"} back by ${one ? "itself" : "themselves"}.${open(off)}`;
}
export function absentText(off) {
    const one = off.length === 1;
    return `${names(off)} can't do anything ${off.every(p => p.yet) ? "on Linux yet" : "here"}. The Plugins page says why. You chose ${one ? "it" : "them"}, so ${one ? "it starts" : "they start"} by ${one ? "itself" : "themselves"} once Cinder can do it.${open(off)}`;
}

// remind: say it at every start until the user closed it or clicked on it. Else a notification counts as told by itself: this
// can stay so for months, and where there is no bar (Linux for now) nobody can close it for good.
function tell(key, off, words, remind) {
    const before = told(key), all = off.map(p => p.name), fresh = off.filter(p => !before.includes(p.name));
    const remember = () => N.settingSet("Cinder", key, JSON.stringify(all));
    if (fresh.length)
        showNotice({ message: words(fresh), color: NoticeColors.WARNING, onClosed: remember, onNotificationClick: remember, onToast: remember,
            onShown: () => { if (!remind && !host.has("notice")) remember(); } });
    else if (before.length > all.length) remember();   // back again: told anew if it breaks again
}

function connected() {
    FluxDispatcher.unsubscribe("CONNECTION_OPEN", connected);
    tell("offTold", host.offWanted(), offText, true);
    // (a start without plugins leaves their native sides out, so the list is shorter then: nothing is told or forgotten by it)
    if (!host.info()?.safe) tell("absentTold", host.absentWanted(), absentText);
}

FluxDispatcher.subscribe("CONNECTION_OPEN", connected);
