// Goes to /channels/<server or @me>/<channel>/<message> or /users/<user>. false when Discord can't.
import { ui } from "./ui.js";

export function go(cinder, path) {
    try { return to(cinder, path); } catch (e) { cinder.report("navigate"); return false; }
}
function to(cinder, path) {
    const { part, openProfile } = ui(cinder);
    const [, kind, id] = path.split("/");
    if (kind === "users") {
        if (!part("showUserProfile")) return false;
        openProfile({ userId: id });
        return true;
    }
    const router = cinder.find("modules/routing/router_utils.tsx");
    if (!router) return false;
    // What is open would stay in front of the channel.
    if (part("sheets")) part("sheets").hideAllActionSheets();
    router.transitionTo(path, { openChannel: true });
    return true;
}
