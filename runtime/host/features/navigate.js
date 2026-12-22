// navigate(path): in the client that runs, never through the system. A channel or a message
// (/channels/<server or @me>/<channel>/<message>) or a profile (/users/<user>). Any other path is refused, as on
// desktop (core/js.cpp).
//
// The client works on another thread, so nobody knows at once whether something opened: true means that the
// client was asked.
//   To the client:   go(path, n)          n counts the requests
//                    page(path, n)        it couldn't: show the page in Discord's own browser instead
//                    watch()
//   From the client: failed(n, missing)   request n didn't open. missing: this Discord has nothing that could, so
//                                         from then on navigate() says false for that kind, and whoever asks can
//                                         do something else
//                    selected(channelId)  which channel is open: SelectedChannelStore and what depends on it
// Only the last request counts. When an older one fails, the user is already on the way somewhere else.
const PATH = /^\/(channels\/(@me|\d{1,20})(\/\d{1,20}){0,2}|users\/\d{1,20})$/;
const kind = path => path.split("/")[1];

export default host => {
    const cant = new Set();   // "channels", "users"
    let count = 0, last;      // last: the path of request number count, until it is known to have failed
    return {
        native: {
            navigate(path) {
                path = String(path);
                if (!PATH.test(path) || cant.has(kind(path)) || !host.send("go", path, ++count)) return false;
                last = path;
                return true;
            },
        },
        from: {
            selected(channelId) { host.cinder("paneChannel", channelId); },
            failed(n, missing) {
                if (n !== count || !last) return;
                const path = last;
                last = undefined;
                if (missing) {
                    cant.add(kind(path));
                    host.log("info", `this Discord can't open ${kind(path)} from here`);
                }
                host.send("page", path, n);
            },
        },
        connected() { cant.clear(); last = undefined; host.send("watch"); },
        // The next client may show another channel, or none. It says so when it starts to watch, also "none".
        disconnected() { host.cinder("paneChannel", null); },
    };
};
