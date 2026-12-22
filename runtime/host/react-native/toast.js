// Discord's own toast: showToast({ text, variant }). Discord's own ToastActionCreators end in the same
// function, but load only when Discord first shows a toast; this one loads with the screen.
const SHARED = "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx";
const VARIANTS = ["default", "success", "critical"];   // by Vencord's kind: message, success, failure

export default cinder => {
    let showToast;
    return {
        module(exports, { path }) {
            if (path !== SHARED) return;
            showToast = cinder.value(exports, "showToast");
            if (typeof showToast === "function") cinder.ready();
        },
        on: {
            show(text, kind) { showToast({ text, variant: VARIANTS[kind] || VARIANTS[0] }); },
        },
    };
};
