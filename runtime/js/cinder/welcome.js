// One welcome per Cinder settings file. CONNECTION_OPEN follows the initial store load,
// so starting Discord signed out doesn't consume the welcome on the login screen.
import { FluxDispatcher } from "@webpack/common";
import { hasModalOpen, ModalRoot, ModalHeader, ModalContent, ModalFooter, openModal } from "@utils/modal";
import { NoticeColors, showNotice } from "@api/Notices";
import { openUrl } from "@utils/misc";

const { h } = globalThis.__cinder;
const N = globalThis.__native;
const title = "Welcome to Cinder";
const phone = ["ios", "android"].includes(globalThis.__cinder.host?.platform?.());
const path = phone ? "User Settings → Cinder" : "User Settings → Cinder Settings → Plugins";
const guide = () => openUrl("https://cinder.inimi.dev/guide");

function remember() {
    if (!N.settingSet("Cinder", "welcomeSeen", "true"))
        N.log("warn", "Could not save the Cinder welcome preference");
}

function welcome({ onClose }) {
    return h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, title)),
        h(ModalContent, { style: { gap: 12 } },
            h("span", {}, "Cinder plugins add optional features to Discord."),
            h("div", { style: { padding: 12, borderRadius: 8, background: "var(--background-secondary)" } },
                h("span", { style: { fontWeight: 600 } }, path)),
            h("span", {}, "Use the switches to turn plugins on or off."),
            h("span", {}, "Client mods are against Discord's Terms of Service and can put your account at risk.")),
        h(ModalFooter, {},
            h("button", { onClick: () => { onClose(); guide(); } }, "Read the guide"),
            h("button", { onClick: onClose, style: { background: "#ffb76b", color: "#16182c" } }, "Got it")));
}

function connected() {
    // Don't stack dialogs on reconnect, including while a notice is still queued.
    FluxDispatcher.unsubscribe("CONNECTION_OPEN", connected);
    if (N.settingGet("Cinder", "welcomeSeen") === "true") return;
    const key = openModal(welcome, { modalKey: "cinder-welcome", onCloseCallback: remember });
    if (hasModalOpen(key)) return;

    // macOS and builds without the modal layer use the native notice bar or a notification.
    showNotice({
        message: title + "! Customize Discord in " + path + ".",
        color: NoticeColors.BRAND,
        buttonText: "Read the guide",
        callback: ({ dismiss }) => { dismiss(); guide(); },
        onNotificationClick: guide,
        onShown: remember,
    });
}

FluxDispatcher.subscribe("CONNECTION_OPEN", connected);
