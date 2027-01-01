// One welcome per Cinder settings file. CONNECTION_OPEN follows the initial store load,
// so starting Discord signed out doesn't consume the welcome on the login screen.
import { FluxDispatcher } from "@webpack/common";
import { Button } from "@components/Button";
import { ModalRoot, ModalHeader, ModalContent, ModalFooter, openModalWhenReady } from "@utils/modal";
import { NoticeColors, showNotice } from "@api/Notices";
import { openUrl } from "@utils/misc";
import { FormSwitch } from "@components/FormSwitch";
import { setTimeout } from "cinder/timers";
import { renderAll } from "cinder/ui";
import { ask, leavePreview, previewedOther, previewOther } from "cinder/vencordImport";

const C = globalThis.__cinder;
const { h } = C;
const N = globalThis.__native;
const title = "Welcome to Cinder";
const path = "User Settings → Cinder Settings → Plugins";
const guide = () => openUrl("https://cinder.inimi.dev/guide");

// Once the user closed it or used its button. Not when it was only shown: that can fail unnoticed.
function remember() {
    if (!N.settingSet("Cinder", "welcomeSeen", "true"))
        N.log("warn", "Could not save the Cinder welcome preference");
}

const risk = "Client mods are against Discord's Terms of Service and can put your account at risk.";
const orange = { background: "#ffb76b", color: "#16182c" };

function welcome({ onClose }) {
    return h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, title)),
        h(ModalContent, { style: { gap: 12 } },
            h("span", {}, "Cinder plugins add optional features to Discord."),
            h("div", { style: { padding: 12, borderRadius: 8, background: "var(--background-secondary)" } },
                h("span", { style: { fontWeight: 600 } }, path)),
            h("span", {}, "Use the switches to turn plugins on or off."),
            h("span", {}, risk)),
        h(ModalFooter, {},
            h(Button, { variant: "secondary", onClick: () => { onClose(); guide(); } }, "Read the guide"),
            h(Button, { onClick: onClose, style: orange }, "Got it")));
}

// ---- Linux: something to do right away
// Plugins to begin with: they have all they need on Linux (docs/linux-plugins.md; MemberCount is in the menu as long as it has
// no place above the member list), send nothing to anybody, need no rights
// in a server and work without a restart. All of them are off until the person switches one on. One that this Discord lacks something for isn't offered.
// The words say where to find it: with a plugin that is only in a menu, nothing looks different after its switch.
// None of them opens a channel or a message: that can go through the system's discord:// links, and another Discord may have those.
export const STARTERS = [
    ["ReadAllNotificationsButton", "Right-click a server to mark all servers as read."],
    ["ServerListIndicators", "Shows how many friends are online, above your servers."],
    ["MemberCount", "Right-click a message in a server for its member count.", "slot.memberList", "Shows how many members a server has, above its member list."],
    ["SilentMessageToggle", "Adds a button to send messages without a notification."],
    ["NoReplyMention", "Replies don't notify the person you answer, even with \"@ ON\"."],
];   // (no more: a window of 900 pixels has to show them without scrolling)
const MUTED = { color: "var(--text-muted)" };
const FIND_MS = 2000;
let others = [];        // Vencord, Vesktop, Equibop: those with a settings file here
let reading = false;
let closed = false;

async function look(app) {
    if (reading) return;
    reading = true;
    // ("Cancel" goes back to the offer: this window is the only place that has it. Once it is used, the list below comes instead.)
    try { await previewOther(app, () => !closed, () => { others = others.filter(o => o !== app); }); } finally { reading = false; renderAll(); }
}
const box = (...children) => h("div", { style: { display: "flex", flexDirection: "column", gap: 8, padding: 12, borderRadius: 8, background: "var(--background-secondary)" } }, ...children);

function starters() {
    // (place: where the plugin is drawn as soon as this Discord lets Cinder in there, and what to say then)
    const have = STARTERS.map(([name, does, place, there]) => ({ does: place && C.host.works(place) ? there : does, p: C.plugins.find(p => p.name === name) })).filter(({ p }) => p && C.host.usable(p));
    return have.length ? [
        h("span", { style: { fontWeight: 600 } }, "Some plugins to start with"),
        ...have.map(({ p, does }) => h(FormSwitch, {
            title: p.name, description: does, hideBorder: true, value: N.pluginEnabled(p.name, false),
            onChange: on => { if (!N.settingSet(p.name, "enabled", String(on))) N.toast?.("That could not be saved.", 2); renderAll(); },
        }))] : [];
}

async function openPlugins() {
    if (!await ask("settingsOpen", "1")) N.toast?.("Your plugins are in " + path + ".");
}

function linuxWelcome({ onClose }) {
    const preview = previewedOther();
    return h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, title)),
        h(ModalContent, { style: { gap: 8 } },
            ...preview ? [preview.page] : [
                h("span", {}, "Cinder plugins add optional features to Discord. They are off until you turn them on."),
                h("span", { style: { fontSize: 14, ...MUTED } }, risk),
                ...others.length ? [box(
                    h("span", { style: { fontWeight: 600 } }, `Bring your settings from ${others.join(" or ")}`),
                    h("span", { style: { fontSize: 14, ...MUTED } }, "You see first what would change. Nothing is changed before you say so."),
                    h("div", { style: { display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" } },
                        ...others.map(app => h(Button, { size: "small", disabled: reading, onClick: () => look(app) }, `Look at ${app}'s settings`))))]
                    : starters(),
                h("span", { style: { fontSize: 14 } }, `All plugins are in ${path}. Some don't work on Linux yet, and that page says which.`)]),
        h(ModalFooter, {}, ...preview?.buttons ?? [   // ("Got it" beside a list that waits for a yes would look like one)
            h(Button, { variant: "secondary", onClick: () => { onClose(); guide(); } }, "Read the guide"),
            h(Button, { variant: "secondary", onClick: () => { onClose(); openPlugins(); } }, "Open Plugins"),
            h(Button, { onClick: onClose, style: orange }, "Got it")]));
}

// Opens the welcome once Cinder knows which settings are here, or without them where the disk takes too long.
function openOnLinux(open) {
    let opened = false;
    const once = () => { if (!opened) { opened = true; open(); } };
    ask("otherSettings").then(names => { others = names.split("\n").filter(Boolean); once(); renderAll(); });
    setTimeout(once, FIND_MS);
}

function connected() {
    // Don't stack dialogs on reconnect, including while a notice is still queued.
    FluxDispatcher.unsubscribe("CONNECTION_OPEN", connected);
    if (N.settingGet("Cinder", "welcomeSeen") === "true") return;
    const linux = C.host.platform() === "linux";
    const open = () => openModalWhenReady(linux ? linuxWelcome : welcome,
        { modalKey: "cinder-welcome", onSeen: remember, onUnavailable: withoutWindow, onCloseCallback: linux ? () => { closed = true; leavePreview(); } : undefined });
    if (linux) openOnLinux(open);
    else open();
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
