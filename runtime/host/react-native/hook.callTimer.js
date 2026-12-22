// How long this device has been in its call, behind the title of the voice panel (VoicePanelTitleButton) and of the
// small bar at the bottom (DockChannelTitle). Discord's connection knows it: RTCConnectionStore.getDuration(), in ms.
import { choice } from "./lib/choices.js";
import { lists } from "./lib/lists.js";
import { ui } from "./lib/ui.js";

const PANEL = "modules/voice_panel/native/";

// As the plugin does it on desktop: "1d 02:03:04", "03:04", or "1d 2h 3m 4s", "3m 4s".
export function duration(ms, human) {
    const s = Math.floor(ms / 1000), days = Math.floor(s / 86400), hours = Math.floor(s / 3600) % 24;
    const parts = [[hours, "h", days || hours], [Math.floor(s / 60) % 60, "m", s >= 60 || !human], [s % 60, "s", true]].filter(p => p[2]);
    return (days ? `${days}d ` : "") + parts.map(([n, unit]) => human ? `${n}${unit}` : String(n).padStart(2, "0")).join(human ? " " : ":");
}

export default cinder => {
    const { component } = lists(cinder);
    let found = false;

    // Only this is drawn again each second.
    function CallTime() {
        const { React, h, part } = ui(cinder);
        const [, tick] = React.useState(0);
        React.useEffect(() => { const timer = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(timer); }, []);
        const context = cinder.value(cinder.find(`${PANEL}VoicePanelStateContext.tsx`), "default");
        const { channelId } = context && React.useContext(context) || {};
        const call = cinder.value(cinder.find("stores/RTCConnectionStore.tsx"), "default"), format = choice("calls.timer");
        // The panel also opens for a channel this device isn't in.
        const ms = format && call && channelId && call.getChannelId() === channelId ? call.getDuration() : 0;
        return ms > 0 ? h(part("Text"), { variant: "body-xs/medium", color: "text-subtle", lineClamp: 1, tabularNumbers: true, style: { flexShrink: 0, marginLeft: 4 },
            accessibilityRole: "timer", accessibilityLabel: duration(ms, true) }, duration(ms, format === "human")) : null;
    }
    const behind = tree => {
        const { React, h } = ui(cinder);
        return h(React.Fragment, null, tree, h(CallTime, { key: "CINDER" }));
    };
    const inside = tree => {
        const { React, h } = ui(cinder), c = tree.props.children;
        return Array.isArray(c) && c.length === 2 ? React.cloneElement(tree, { children: [...c, h(CallTime, { key: "CINDER" })] }) : undefined;
    };
    const wanted = () => choice("calls.timer") !== undefined;

    return {
        late: true,
        several: true,
        module(exports, { path }) {
            const hooked = path === `${PANEL}shared/VoicePanelTitleButton.tsx` ? component(exports, "default", behind, wanted)
                : path === `${PANEL}dock/VoicePanelDockStatusViews.tsx` ? component(exports, "DockChannelTitle", inside, wanted) : undefined;
            // One of the two is enough: which one an account has is up to Discord.
            if (hooked) { found = true; cinder.ready(); } else if (hooked === false) if (found) cinder.report("call-timer"); else cinder.missing();
        },
    };
};
