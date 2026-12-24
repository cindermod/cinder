// Says once which of the user's plugins are off because this version of Discord broke them
// (core/broken.h, js/cinder.js "hostInfo().off"). Only plugins the user has on; one that protects
// something is always named with what it protects. Told is what the user closed, not what was only shown.
import { FluxDispatcher } from "@webpack/common";
import { NoticeColors, showNotice } from "@api/Notices";

const N = globalThis.__native;
const { host, shownName } = globalThis.__cinder;

function told() {
    try {
        const v = JSON.parse(N.settingGet("Cinder", "offTold") ?? "[]");
        return Array.isArray(v) ? v.filter(n => typeof n === "string") : [];
    } catch { return []; }
}
const remember = names => N.settingSet("Cinder", "offTold", JSON.stringify(names));

const list = names => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

// The notice's text for these plugins ([{ name, protects }]).
export function offText(off) {
    const one = off.length === 1;
    const names = off.length > 5 ? [...off.slice(0, 4).map(p => shownName(p.name)), `${off.length - 4} more plugins`] : off.map(p => shownName(p.name));
    const open = off.filter(p => p.protects).map(p => `${p.protects} (${shownName(p.name)})`);
    return `This version of Discord broke ${list(names)}, so ${one ? "it is" : "they are"} off for now and ${one ? "comes" : "come"} back by ${one ? "itself" : "themselves"}.`
        + (open.length ? ` Not protected until then: ${list(open)}.` : "");
}

function connected() {
    FluxDispatcher.unsubscribe("CONNECTION_OPEN", connected);
    const off = host.offWanted(), before = told();
    const names = off.map(p => p.name), fresh = off.filter(p => !before.includes(p.name));
    if (fresh.length)
        showNotice({
            message: offText(fresh), color: NoticeColors.WARNING,
            onClosed: () => remember(names), onNotificationClick: () => remember(names), onToast: () => remember(names),
        });
    else if (before.length > names.length) remember(names);   // back again: told anew if it breaks again
}

FluxDispatcher.subscribe("CONNECTION_OPEN", connected);
