// Web links. open(url): the way Discord opens a link in a message, with the browser the user chose.
// openInside(url): a link to Discord itself, which must stay in this app. Discord's own handler could end in
// the system's "universal links", and those belong to the App Store Discord. So its steps are done one
// by one here: its parser and its navigation, and for a page that isn't in the app, its own browser.
import { go } from "./lib/go.js";
import { ui } from "./lib/ui.js";

const PATH = /^https?:\/\/[^/?#]+(\/(?:channels\/(?:@me|\d+)(?:\/\d+){0,2}|users\/\d+))\/?(?:[?#]|$)/i;
// What a plugin's link may do in the app. Discord's handler also knows links that sign in, connect a
// device or change the build; those only ever open as a web page.
const INSIDE = ["CHANNEL", "MESSAGE", "USER_PROFILE", "INVITE", "GUILD_TEMPLATE", "GUILD_EVENT_DETAILS"];

const HANDLE = "modules/links/native/handleURL.tsx";
const PARSE = "utils/native/parseURL.tsx";
const SUPPORTED = "modules/links/native/handleSupportedURL.tsx";
const BROWSER = "modules/links/native/BrowserManager.tsx";
const PLATFORM = "utils/PlatformUtils.tsx";
// Discord loads these with the first link that is opened. What each depends on, for cinder.load.
const only = (length, known) => Array.from({ length }, (_, i) => known[i] || null);
const LIKE = {
    [HANDLE]: only(21, { 2: "modules/action_sheet/native/ActionSheetStore.tsx", 3: "Constants.tsx", 4: "modules/debug/Logger.tsx", 11: "intl/index.native.tsx", 13: PLATFORM, 14: "modules/action_sheet/native/ActionSheetActionCreators.tsx" }),
    [PARSE]: only(27, { 1: "Constants.tsx", 15: "utils/URLUtils.tsx", 17: "utils/SnowflakeUtils.tsx", 21: PLATFORM, 23: "utils/AnalyticsUtils.tsx" }),
    [SUPPORTED]: only(96, { 6: "stores/AuthenticationStore.tsx", 7: "Constants.tsx", 28: "utils/AnalyticsUtils.tsx", 51: "stores/GuildStore.tsx", 60: "modules/routing/router_utils.tsx", 61: "Dispatcher.tsx", 67: PLATFORM }),
    [BROWSER]: only(10, { 2: PLATFORM, 6: "ConstantsIOS.tsx", 7: "lib/native/Linking.tsx", 8: "utils/GlobalUtils.tsx" }),
};

export default cinder => {
    const get = (path, name = "default") => {
        const exports = cinder.find(path) || LIKE[path] && cinder.load(path, LIKE[path], 1);
        return exports && cinder.value(exports, name);
    };
    return {
        module(exports, { path }) {
            if (path === "modules/routing/router_utils.tsx") cinder.ready();
        },
        on: {
            open(url) {
                const handle = get(HANDLE);
                if (typeof handle === "function") handle(url);
                else ui(cinder).RN.Linking.openURL(url).catch(() => { });
            },
            openInside(url) {
                const own = PATH.exec(url);
                if (own && go(cinder, own[1])) return;
                const parse = get(PARSE), navigate = get(SUPPORTED), types = get("Constants.tsx", "LinkingTypes");
                const { payload } = parse && parse(url) || {};
                if (payload && navigate && types && INSIDE.some(name => types[name] !== undefined && types[name] === payload.type)
                    && navigate({ payload, safe: true })) return;
                const open = get(BROWSER, "browserManagerOpenUrl"), browsers = get("Constants.tsx", "WebBrowserType");
                if (open && browsers) open(url, browsers.IN_APP).catch(() => { });
                else cinder.report("link");
            },
        },
    };
};
