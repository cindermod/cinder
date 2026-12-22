// "7 years ago" for 7.6 years: moment, which makes all of Discord's relative times, has a setting for how it
// rounds. Vencord's plugin sets the same one.
import { onChoice } from "./lib/choices.js";

export default cinder => ({
    module(exports) {
        if (!["relativeTimeRounding", "relativeTimeThreshold", "locale"].every(k => typeof cinder.value(exports, k) === "function")) return;
        const usual = exports.relativeTimeRounding();
        if (typeof usual !== "function") return cinder.missing();
        onChoice("time.rounding", value => { exports.relativeTimeRounding(value === "down" ? Math.floor : usual); });
        cinder.ready();
    },
});
