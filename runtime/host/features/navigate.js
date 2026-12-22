// navigate(path): in the client that runs, never through the system. A channel or a message (/channels/<server or @me>/<channel>/<message>) or a profile
// (/users/<user>). Any other path is refused, as on desktop (core/js.cpp).
// The client also says which channel is open: SelectedChannelStore and what depends on it.
const PATH = /^\/(channels\/(@me|\d{1,20})(\/\d{1,20}){0,2}|users\/\d{1,20})$/;

export default host => ({
    native: {
        navigate: path => PATH.test(String(path)) && host.send("go", String(path)),
    },
    from: {
        selected(channelId) { host.cinder("paneChannel", channelId); },
    },
    connected: () => host.send("watch"),
    // The next client may show another channel, or none. It says so when it starts to watch, also "none".
    disconnected() { host.cinder("paneChannel", null); },
});
