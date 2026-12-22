// Opens a page of Discord's in Discord's own browser, inside the app: never in the system's, and without looking
// whether the app could show it itself. Discord loads that browser with the first link that is opened.
const BROWSER = "modules/links/native/BrowserManager.tsx";
const LIKE = [null, null, "utils/PlatformUtils.tsx", null, null, null, "ConstantsIOS.tsx", "lib/native/Linking.tsx", "utils/GlobalUtils.tsx", null];

export function openPage(cinder, url) {
    const open = cinder.value(cinder.find(BROWSER) || cinder.load(BROWSER, LIKE, 1), "browserManagerOpenUrl");
    const browsers = cinder.value(cinder.find("Constants.tsx"), "WebBrowserType");
    if (open && browsers) open(url, browsers.IN_APP).catch(() => { });
    else cinder.report("link");
}
