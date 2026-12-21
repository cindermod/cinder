// Discord's own way to the clipboard. Not needed where the system side has it.
export default cinder => {
    let copy;
    return {
        late: true,
        module(exports, { path }) {
            if (path !== "utils/ClipboardUtils.native.tsx") return;
            copy = cinder.value(exports, "copy");
            if (typeof copy === "function") cinder.ready(); else cinder.missing();
        },
        on: { copy(text) { copy(text); } },
    };
};
