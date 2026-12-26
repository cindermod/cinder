// Says that plugins and themes are off for this start (core/safe_mode.h, hostInfo().safe), what isn't protected
// meanwhile, and where to turn one off. At every such start, once: nothing else in Discord shows it.
import { FluxDispatcher } from "@webpack/common";
import { NoticeColors, showNotice } from "@api/Notices";

const host = globalThis.__cinder.host;
const list = names => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

// safe: "asked" or "crashed"; open: what the plugins that are on would protect, [{ name, protects }].
export function safeText(safe, open) {
    return (safe === "crashed" ? "Discord closed right after its last starts, so Cinder's plugins and themes are off this time." : "Cinder's plugins and themes are off this time.")
        + " Turn off the one you added or changed last in User Settings → Cinder Settings → Plugins, then restart Discord."
        + (open.length ? ` Not protected until then: ${list(open.map(p => `${p.protects} (${p.name})`))}.` : "");
}

function connected() {
    FluxDispatcher.unsubscribe("CONNECTION_OPEN", connected);
    showNotice({ message: safeText(host.info().safe, host.savedProtectors()), color: NoticeColors.WARNING });
}

if (host.info()?.safe) FluxDispatcher.subscribe("CONNECTION_OPEN", connected);
