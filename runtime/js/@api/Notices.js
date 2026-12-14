// Vencord's Notices API (a banner at the top of Discord). Phoenix has no banner slot for mods,
// so a notice becomes a Windows notification; clicking it runs the notice's button callback.
import { showNotification } from "@api/Notifications";

export const NoticeColors = { DEFAULT: "default", NEUTRAL: "neutral", BRAND: "brand", WARNING: "warning", DANGER: "danger", INFO: "info", STREAMER_MODE: "streamer-mode", CUSTOM: "custom", PREMIUM_TIER_0: "premium-tier-0", PREMIUM_TIER_1: "premium-tier-1", PREMIUM_TIER_2: "premium-tier-2" };
export const VENCORD_NOTICE_TYPE = "VencordNotice";
export const noticesQueue = [];
export let currentNotice;

const text = n => typeof n === "string" ? n : Array.isArray(n) ? n.map(text).join("") : n?.props?.children != null ? text(n.props.children) : String(n ?? "");

export function showNotice(messageOrNotice, buttonText, onOkClick) {
    const n = typeof messageOrNotice === "object" && messageOrNotice && "message" in messageOrNotice && !messageOrNotice.props
        ? messageOrNotice
        : { message: messageOrNotice, buttonText, onOkClick };
    showNotification({
        title: "Cinder",
        body: text(n.message) + (n.buttonText ? ` (click: ${n.buttonText})` : ""),
        onClick: () => (n.onOkClick ?? n.onClick)?.(),
    });
}
export function dismissNotice() { }
export function popNotice() { }
export function nextNotice() { }
