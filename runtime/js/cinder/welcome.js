// One welcome per Cinder settings file. CONNECTION_OPEN follows the initial store load,
// so starting Discord signed out doesn't consume the welcome on the login screen.
import { FluxDispatcher } from "@webpack/common";
import { Button } from "@components/Button";
import { ModalRoot, ModalHeader, ModalContent, ModalFooter, openModalWhenReady } from "@utils/modal";
import { NoticeColors, showNotice } from "@api/Notices";
import { openUrl } from "@utils/misc";

const { h } = globalThis.__cinder;
const N = globalThis.__native;
const title = "Welcome to Cinder";
const path = "User Settings → Cinder Settings → Plugins";
const guide = () => openUrl("https://cinder.inimi.dev/guide");

// Once the user closed it or used its button. Not when it was only shown: that can fail unnoticed.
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
            h(Button, { variant: "secondary", onClick: () => { onClose(); guide(); } }, "Read the guide"),
            h(Button, { onClick: onClose, style: { background: "#ffb76b", color: "#16182c" } }, "Got it")));
}

function connected() {
    // Don't stack dialogs on reconnect, including while a notice is still queued.
    FluxDispatcher.unsubscribe("CONNECTION_OPEN", connected);
    if (N.settingGet("Cinder", "welcomeSeen") === "true") return;
    openModalWhenReady(welcome, { modalKey: "cinder-welcome", onCloseCallback: seen => { if (seen) remember(); }, onUnavailable: withoutWindow });
}

function withoutWindow() {
    // macOS and builds without the modal layer use the native notice bar or a notification.
    showNotice({
        message: title + "! Customize Discord in " + path + ".",
        color: NoticeColors.BRAND,
        buttonText: "Read the guide",
        callback: ({ dismiss }) => { remember(); dismiss(); guide(); },
        onNotificationClick() { remember(); guide(); },
        onClosed: remember,
        onToast: remember,
    });
}

FluxDispatcher.subscribe("CONNECTION_OPEN", connected);
