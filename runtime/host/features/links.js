// openUrl(url). Links to Discord itself go to the client that is running: the system could open another
// Discord app with them. Everything else goes to the system side if there is one, else also to the client.
// The schemes are those of core/link_schemes.h; the system side checks them again.
const SCHEMES = /^(https?:\/\/|spotify:|steam:\/\/|com\.epicgames\.launcher:\/\/|tidal:\/\/|itunes:\/\/)[^\x00-\x20"]+$/i;
const HOST = /^https?:\/\/(?:[^/?#]*@)?([^/?#:]+)/i;
// Files that Discord serves (cdn., media.) are ordinary links.
const DISCORD = /^(?!cdn\.|media\.)([a-z0-9-]+\.)*(discord|discordapp)\.com$|^(www\.)?discord\.(gg|gift|new)$/;

export default host => ({
    native: {
        openUrl(url) {
            url = String(url).trim();
            if (!SCHEMES.test(url)) return false;
            const [, name = ""] = HOST.exec(url) ?? [];
            if (!DISCORD.test(name.toLowerCase().replace(/\.$/, ""))) return host.send("open", url);
            // "openInside" tells a system side that this must stay in this app. One that doesn't know it does nothing.
            return host.sendClient("openInside", url) || host.send("openInside", url);
        },
    },
});
