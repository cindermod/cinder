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
let asking = false;
export function offer(cinder, { name, what }) {
    if (asking) return;
    const why = `${name} protects ${what}, but it is off since Discord closed unexpectedly.`;
    const end = again => () => { asking = false; if (again !== undefined) cinder.decide(name, again); };
    try {
        const { Alert } = ui(cinder).RN;
        asking = true;
        Alert.alert("Not sent", `${why} Your text and files are still there.\n\nRun the plugin again or switch it off, then send again.`, [
            { text: "Try again", onPress: end(true) },
            { text: "Switch it off", style: "destructive", onPress: end(false) },
            { text: "Not now", style: "cancel", onPress: end() },
        ], { cancelable: true, onDismiss: end() });
    } catch (e) {
        asking = false;
        cinder.report("note");
        toast(cinder, `Not sent: ${why} Cinder's settings have "Try again".`);
    }
}
