// The number on the app icon. PushNotification.default.setApplicationIconBadgeNumber(count) sets it, at the start
// and whenever the count of mentions changes. A number that comes with a push is set by the system.
import { choice, onChoice } from "./lib/choices.js";

export default cinder => ({
    late: true,
    module(exports, { path }) {
        if (path !== "lib/pushnotification/PushNotification.tsx") return;
        const notifications = cinder.value(exports, "default"), set = cinder.value(notifications, "setApplicationIconBadgeNumber");
        if (typeof set !== "function") return cinder.missing();
        let count;   // what Discord wants it to be
        cinder.replace(notifications, "setApplicationIconBadgeNumber", function (now) {
            count = now;
            return set.call(this, choice("app.badge") === "none" ? 0 : now);
        });
        onChoice("app.badge", value => {
            if (value === "none") set.call(notifications, 0); else if (count !== undefined) set.call(notifications, count);
        });
        cinder.ready();
    },
});
