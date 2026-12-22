// noticeShow(id, text, button, colour), noticeClear(id): the bar across the top, one at a time.
// colour is the place in Vencord's NoticeColors (@api/Notices). The client says when the button is
// tapped or the bar is closed.
export default host => {
    let shown = null;
    const over = what => { const id = shown; if (what !== "button") shown = null; if (id !== null) host.cinder("noticeEvent", id, what); };
    return {
        native: {
            noticeShow(id, text, button = "", colour = 0) {
                if (!host.send("show", String(id), String(text), String(button), Number(colour) || 0)) return false;
                shown = String(id);
                return true;
            },
            noticeClear(id) {
                if (shown !== String(id)) return false;
                shown = null;
                return host.send("clear", String(id));
            },
        },
        from: {
            event(id, what) { if (id === shown) over(what); },
        },
        // The bar went away with the client. The runtime goes on with the next one.
        disconnected: () => over("closed"),
    };
};
