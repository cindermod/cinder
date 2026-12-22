// A private call that nobody else is in ends after three minutes: CallIdleManager starts its idleTimeout then. This
// keeps that one timer from starting. Whether Discord would let the account stay by itself isn't asked or changed.
import { choice, onChoice } from "./lib/choices.js";

export default cinder => ({
    late: true,
    module(exports, { path }) {
        if (path !== "modules/voice_calls/CallIdleManager.tsx") return;
        const timer = cinder.value(cinder.value(exports, "default"), "idleTimeout");
        if (!timer || typeof timer.start !== "function" || typeof timer.stop !== "function") return cinder.missing();
        const { start } = timer;
        timer.start = function () { if (choice("calls.idle") !== "stay") return start.apply(this, arguments); };
        onChoice("calls.idle", value => { if (value === "stay") timer.stop(); });
        cinder.ready();
    },
});
