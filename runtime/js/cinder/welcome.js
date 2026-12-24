// One welcome per Cinder settings file. CONNECTION_OPEN follows the initial store load,
// so starting Discord signed out doesn't consume the welcome on the login screen.
import { FluxDispatcher } from "@webpack/common";
import { Button } from "@components/Button";
import { ModalRoot, ModalHeader, ModalContent, ModalFooter, openModalWhenReady } from "@utils/modal";
import { NoticeColors, showNotice } from "@api/Notices";
import { openUrl } from "@utils/misc";
import { planImport } from "cinder/vencordImport";

const C = globalThis.__cinder;
const { h } = C;
const N = globalThis.__native;
const title = "Welcome to Cinder";
const path = "User Settings → Cinder Settings → Plugins";
const guide = () => openUrl("https://cinder.inimi.dev/guide");

const footer = onClose => h(ModalFooter, {},
    h(Button, { variant: "secondary", onClick: () => { onClose(); guide(); } }, "Read the guide"),
    h(Button, { onClick: onClose, style: { background: "#ffb76b", color: "#16182c" } }, "Got it"));

// Once the user closed it or used its button. Not when it was only shown: that can fail unnoticed.
function remember() {
    if (!N.settingSet("Cinder", "welcomeSeen", "true"))
        N.log("warn", "Could not save the Cinder welcome preference");
}

// Linux: the settings of Vencord or Vesktop on this computer are only looked for. They are read when the user asks
// to see them, and what they would change is shown in a dialog (without one on Cinder's page), which imports it if the user says so there.
const apps = () => (N.vencordApps?.() || "").split("\n").filter(Boolean);
function look(app) {
    const text = N.readVencordSettings(app), plan = text === undefined ? null : planImport(text);
    if (plan && C.previewVencordImport(text, "welcome", "", app)) return;
    showNotice({
        message: plan ? `See what your ${app} settings would change in User Settings → Cinder Settings, under Backup & Restore. Nothing is imported before you say so there.`
            : `Cinder could not read your ${app} settings. Nothing was changed.`,
        color: plan ? NoticeColors.BRAND : NoticeColors.WARNING,
        buttonText: "OK", callback: ({ dismiss }) => dismiss(),
    });
}

function linuxWelcome({ onClose }) {
    const found = apps();
    return h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, title)),
        h(ModalContent, { style: { gap: 12 } },
            h("span", {}, "Choose your plugins here:"),
            h("div", { style: { padding: 12, borderRadius: 8, background: "var(--background-secondary)" } },
                h("span", { style: { fontWeight: 600 } }, path)),
            found.length ? h("span", {}, `You also use ${found.join(" and ")}. Bring your plugins along? You see what would change first.`) : null,
            found.length ? h("div", { style: { display: "flex", flexDirection: "row", gap: 8 } },
                found.map(app => h(Button, { onClick: () => { onClose(); look(app); } }, `Look at my ${app} plugins`))) : null,
            h("span", {}, "Something doesn't work? Run cinder --doctor in a terminal."),
            h("span", {}, "Client mods are against Discord's Terms of Service and can put your account at risk.")),
        footer(onClose));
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
        footer(onClose));
}

function connected() {
    // Don't stack dialogs on reconnect, including while a notice is still queued.
    FluxDispatcher.unsubscribe("CONNECTION_OPEN", connected);
    if (N.settingGet("Cinder", "welcomeSeen") === "true") return;
    openModalWhenReady(C.host.platform() === "linux" ? linuxWelcome : welcome, { modalKey: "cinder-welcome", onSeen: remember, onUnavailable: withoutWindow });
}

function withoutWindow() {
    const [app] = apps();   // (without the dialog, the offer is the notice's button)
    // macOS and builds without the modal layer use the native notice bar or a notification.
    showNotice({
        message: title + "! Customize Discord in " + path + "." + (app ? ` You can bring your ${app} plugins along.` : ""),
        color: NoticeColors.BRAND,
        buttonText: app ? `Look at my ${app} plugins` : "Read the guide",
        callback: ({ dismiss }) => { remember(); dismiss(); app ? look(app) : guide(); },
        onNotificationClick() { remember(); guide(); },
        onClosed: remember,
        onToast: remember,
    });
}

FluxDispatcher.subscribe("CONNECTION_OPEN", connected);
