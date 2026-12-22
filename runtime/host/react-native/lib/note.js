// What the user is told when something wasn't sent because a plugin protects something in it.
import { ui } from "./ui.js";

const TOAST = "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx";

function toast(cinder, text) {
    const show = cinder.value(cinder.find(TOAST), "showToast");
    if (typeof show === "function") try { show({ text, variant: "critical" }); } catch (e) { cinder.report("note"); }
}

// Something waits because a plugin that protects it can't do its work. The user decides, in a dialog of the system's; so
// long it stays where it is, and nothing goes out. A promise for "again" (look once more), "anyway" (send this one as it
// is) or "no". why: "off" after a crash, "part" when a part of Cinder it needs isn't there, "idle" when it doesn't run,
// "failed" when it did, "silent" when Cinder gave no answer, "unknown" when a file never came by the plugin.
const WHY = {
    off: "it is off since Discord closed unexpectedly",
    part: "a part of Cinder that it needs is off or doesn't fit this version of Discord",
    idle: "it isn't running",
    failed: "it failed",
    silent: "Cinder didn't answer",
    unknown: "it never got to see this file",
};
// A message and its files are several requests. One question for all that wait in the same place.
const open = new Map();   // key -> the promise
export const isAsked = ({ name }, key) => open.has(`${name} ${key}`);
// key: one question at a time for each. kept: it is in the box again. Phoenix asks with the same words.
export function question(cinder, { name, what }, why, key = "", kept = false) {
    const id = `${name} ${key}`;
    if (open.has(id)) return open.get(id);
    let over = false;
    const asked = new Promise(resolve => {
        // At once: the next message can come before anyone hears of this answer.
        const say = answer => () => { over = true; open.delete(id); resolve(answer); };
        try {
            ui(cinder).RN.Alert.alert("Not sent yet", `${name} is on and protects ${what}, but ${WHY[why]}, so this message would go out without it.\n\n“Send anyway” sends it without that protection.${kept ? " Your text and files are still in the box." : ""}`, [
                ...why === "unknown" ? [] : [{ text: "Try again", onPress() { if (why === "off") cinder.decide(name, true); say("again")(); } }],
                { text: "Send anyway", style: "destructive", onPress: say("anyway") },
                ...why === "off" ? [{ text: "Switch it off", style: "destructive", onPress() { cinder.decide(name, false); say("again")(); } }] : [],
                { text: "Not now", style: "cancel", onPress: say("no") },
            ], { cancelable: true, onDismiss: say("no") });
        } catch (e) {
            // Nobody can be asked.
            cinder.report("note");
            toast(cinder, `Not sent: ${name} protects ${what}, but ${WHY[why]}. You can switch it off in Cinder's settings.`);
            say("no")();
        }
    });
    if (!over) open.set(id, asked);
    return asked;
}

// Requests can't be held in this Discord, so nothing is protected. Said once, in each start.
export function missing(cinder, names, why = "Cinder can't see what it sends. Update Cinder, or don't send what must stay private.") {
    const text = `${names.join(", ")} can't protect anything in this version of Discord: ${why}`;
    try { ui(cinder).RN.Alert.alert("Not protected", text, [{ text: "OK" }]); } catch (e) { cinder.report("note"); toast(cinder, text); }
}
