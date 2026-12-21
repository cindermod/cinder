// toast(text, kind): a short message on screen. kind is Vencord's Toasts.Type (0 message, 1 success, 2 failure).
export default host => ({
    native: {
        toast: (text, kind = 0) => host.send("show", String(text), Number(kind) || 0),
    },
});
