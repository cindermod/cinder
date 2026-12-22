// Goes to /channels/<server or @me>/<channel>/<message> or /users/<user>. false when it didn't open.
import { ui } from "./ui.js";

const ROUTER = "modules/routing/router_utils.tsx";
const isUser = path => path.split("/")[1] === "users";

// Whether this Discord has what opens it.
export const can = (cinder, path) => !!(isUser(path) ? ui(cinder).part("showUserProfile") : cinder.find(ROUTER));

export function go(cinder, path) {
    try {
        if (!can(cinder, path)) return false;
        const { part, openProfile } = ui(cinder);
        if (isUser(path)) openProfile({ userId: path.split("/")[2] });
        else {
            // What is open would stay in front of the channel.
            if (part("sheets")) part("sheets").hideAllActionSheets();
            cinder.find(ROUTER).transitionTo(path, { openChannel: true });
        }
        return true;
    } catch (e) { cinder.report("navigate"); return false; }
}
