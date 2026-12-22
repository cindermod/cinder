// What the user is told when something wasn't sent because a plugin protects something in it.
import { ui } from "./ui.js";

const TOAST = "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx";
const TEXT = "Not sent: Cinder didn't answer, and a plugin protects something in your messages. Try again, or switch that plugin off.";

function toast(cinder, text) {
    const show = cinder.value(cinder.find(TOAST), "showToast");
    if (typeof show === "function") try { show({ text, variant: "critical" }); } catch (e) { cinder.report("note"); }
}

// Nothing came from the runtime. When it is the plugin that failed, the runtime says so itself.
export const note = (cinder, text = TEXT) => toast(cinder, text);

// The plugin is off after a crash. The user decides what happens with it, in a dialog of the system's. A message
// and its files need two requests, so more than one can ask at the same time.
// why: "off" after a crash, "part" when a part of Cinder it needs isn't there, "idle" when it doesn't run, "unknown" when
// a file never came by it. Only the first can be tried again from here.
const WHY = {
    off: "it is off since Discord closed unexpectedly.",
    part: "it can't work right now: a part of Cinder that it needs is off or doesn't fit this version of Discord.",
    idle: "it isn't running.",
    unknown: "this file would have gone out without that.",
};
let asking = false;
export function offer(cinder, { name, what }, reason = "off") {
    if (asking) return;
    const why = `${name} protects ${what}, but ${WHY[reason]}`, again = reason === "off";
    const end = yes => () => { asking = false; if (yes !== undefined) cinder.decide(name, yes); };
    try {
        const { Alert } = ui(cinder).RN;
        asking = true;
        Alert.alert("Not sent", `${why} Your text and files are still there.\n\n${again ? "Run the plugin again or switch it off, then send again." : "You can try again later, or switch the plugin off and send again."}`, [
            ...again ? [{ text: "Try again", onPress: end(true) }] : [],
            { text: "Switch it off", style: "destructive", onPress: end(false) },
            { text: "Not now", style: "cancel", onPress: end() },
        ], { cancelable: true, onDismiss: end() });
    } catch (e) {
        asking = false;
        cinder.report("note");
        toast(cinder, `Not sent: ${why} You can switch it off in Cinder's settings.`);
    }
}

// Requests can't be held in this Discord, so nothing is protected. Said once, in each start.
export function missing(cinder, names) {
    const text = `${names.join(", ")} can't protect anything in this version of Discord: Cinder can't see what it sends. Update Cinder, or don't send what must stay private.`;
    try { ui(cinder).RN.Alert.alert("Not protected", text, [{ text: "OK" }]); } catch (e) { cinder.report("note"); toast(cinder, text); }
}
