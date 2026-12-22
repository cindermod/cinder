// navigate(path): in the client that runs, never through the system. A channel or a message
// (/channels/<server or @me>/<channel>/<message>) or a profile (/users/<user>). Any other path is refused, as on
// desktop (core/js.cpp).
//
// The client works on another thread, so nobody knows at once whether something opened: true means that the
// client was asked. When it can't, it says failed(path). Then the page opens in Discord's own browser instead
// (features/links.js), and from then on navigate() says false for that kind, so that whoever asks can do
// something else.
// The client also says which channel is open: SelectedChannelStore and what depends on it.
const PATH = /^\/(channels\/(@me|\d{1,20})(\/\d{1,20}){0,2}|users\/\d{1,20})$/;

const kind = path => path.split("/")[1];

export default host => {
    const cant = new Set();   // "channels", "users"
    return {
        native: {
            navigate(path) {
                path = String(path);
                return PATH.test(path) && !cant.has(kind(path)) && host.send("go", path);
            },
        },
        from: {
            selected(channelId) { host.cinder("paneChannel", channelId); },
            failed(path) {
                if (!PATH.test(path)) return;
                if (!cant.has(kind(path))) host.log("info", `this Discord can't open ${kind(path)} from here`);
                cant.add(kind(path));
                globalThis.__native.openUrl(`https://discord.com${path}`);
            },
        },
        connected() { cant.clear(); host.send("watch"); },
    };
};
