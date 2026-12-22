// Says that something wasn't sent because Cinder gave no answer while a plugin protects something in it. The
// runtime says it itself when it is the plugin that failed; this is for when nothing comes from the runtime.
const TOAST = "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx";
const TEXT = "Not sent: Cinder didn't answer, and a plugin protects something in your messages. Try again, or switch that plugin off.";

export function note(cinder) {
    const show = cinder.value(cinder.find(TOAST), "showToast");
    if (typeof show === "function") try { show({ text: TEXT, variant: "critical" }); } catch (e) { cinder.report("note"); }
}
