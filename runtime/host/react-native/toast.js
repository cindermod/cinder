// Discord's own toast: modules/toast/native/ToastActionCreators.tsx, open(key, { key, content }).
// Its toasts have no kinds; a failed one looks like the others. One with the key of the toast on
// screen is not shown again, so each gets its own.
export default cinder => {
    let toasts, last = 0;
    return {
        module(exports, { path }) {
            if (path !== "modules/toast/native/ToastActionCreators.tsx") return;
            toasts = cinder.value(exports, "default");
            if (typeof cinder.value(toasts, "open") === "function") cinder.ready();
        },
        on: {
            show(text) {
                const key = `CINDER-${++last}`;
                toasts.open(key, { key, content: text });
            },
        },
    };
};
