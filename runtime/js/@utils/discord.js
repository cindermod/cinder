/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/discord.tsx, the parts that make sense on Phoenix.
import { RestAPI, showToast } from "@webpack/common";
import { copyWithToast as copyThenToast } from "@utils/clipboard";
import { ChannelStore, GuildStore, SelectedChannelStore, SelectedGuildStore, shownChannelId } from "cinder/stores";
import { ConfirmModal } from "@components/ConfirmModal";
import { hasModalOpen, ModalRoot, ModalSize, openModal } from "@utils/modal";

export const Theme = { Dark: 1, Light: 2 };
export const getTheme = () => Theme.Dark;
export const getCurrentChannel = () => ChannelStore.getChannel(SelectedChannelStore.getChannelId());
export const getCurrentGuild = () => GuildStore.getGuild(SelectedGuildStore.getGuildId());
export const getUniqueUsername = user => user.discriminator === "0" || !user.discriminator ? user.username : `${user.username}#${user.discriminator}`;
export const getGuildAcronym = guild => guild.name.replace(/'s /g, " ").replace(/\w+/g, w => w[0]).replace(/\s/g, "");
export const hasGuildFeature = (guild, feature) => !!guild?.features?.includes?.(feature) || !!guild?.features?.has?.(feature);
export const getIntlMessage = key => key;
export async function copyWithToast(text, toastMessage = "Copied to clipboard!") {
    copyThenToast(text, toastMessage);
}
// A profile opens in the client where the host can open one there, else in the browser (js/cinder.js
// openUrl). Invites open in the browser.
export const openPrivateChannel = userId => open(`https://discord.com/users/${userId}`);
export const openUserProfile = async id => open(`https://discord.com/users/${id}`);
export const openInviteModal = async code => open(`https://discord.gg/${code}`);
// channelId: whose message box, the one in use when not given (a thread beside its channel has its own).
// Vencord inserts at the cursor; Cinder adds the text at the end of the open message box (the
// clipboard where this Phoenix build can't be written).
export const insertTextIntoChatInputBox = (text, channelId = shownChannelId()) => {
    const result = globalThis.__native.appendDraftText?.(String(text), channelId ?? "");
    if (result === null || result) return; // null means the chat changed
    copyThenToast(text, "Copied to clipboard (paste it into the message box)");
};
export { fetchUserProfile } from "cinder/userLook";
// Vencord: confirmAction. Asks in a window and resolves to the answer; closing the window is a no,
// but not once onConfirm runs: what it does can't be called back, so the answer is how it ends.
// Where Cinder can't open a window (macOS for now) the answer is no as well: what a plugin asks
// about must not happen unasked.
export function confirmAction({ variant, confirmText, title, cancelText, subtitle, onConfirm, onCancel, onCloseCallback }) {
    return new Promise((res, rej) => {
        let confirmed = false;
        const wrap = (fn, value) => async (...args) => {
            try {
                await fn?.(...args);
                res(value);
            } catch (e) {
                rej(e);
            }
        };
        const key = openModal(props => globalThis.__cinder.h(ConfirmModal, {
            ...props, variant, confirmText, cancelText, title, subtitle,
            onConfirm: (...args) => { confirmed = true; return wrap(onConfirm, true)(...args); },
            onCancel: wrap(onCancel, false),
            onCloseCallback: () => confirmed ? onCloseCallback?.() : wrap(onCloseCallback, false)(),
        }));
        if (!hasModalOpen(key)) {
            showToast("Nothing was done: Cinder can't ask in a window here yet", "failure");
            res(false);
        }
    });
}
// Discord's image viewer: the picture, fitted into 800 x 560, with "Open in Browser" under it. A
// click outside closes it. Returns the modal key. Where Cinder can't draw pictures (Linux), the
// browser opens at once: the viewer would be empty.
export function openImageModal(item) {
    const url = typeof item === "string" ? item : item?.url;
    if (!url) return;
    const inBrowser = () => open(item?.original ?? url);
    if (globalThis.__cinder.host?.works("image.paint") === false) { inBrowser(); return; }
    const w0 = +item?.width || 512, h0 = +item?.height || 512;
    const k = Math.min(1, 800 / w0, 560 / h0);
    const width = Math.max(1, Math.round(w0 * k)), height = Math.max(1, Math.round(h0 * k));
    const h = globalThis.__cinder.h;
    return openModal(props => h(ModalRoot, { ...props, size: ModalSize.DYNAMIC, style: { background: "transparent", gap: 6, maxHeight: undefined, overflowY: undefined } },
        h("img", { src: url, alt: "", style: { width, height, borderRadius: 4 } }),
        h("span", { style: { color: "#ffffff", background: "#000000b3", borderRadius: 4, padding: "4px 8px", fontSize: 14, fontWeight: 500 }, onClick: inBrowser }, "Open in Browser"),
    ));
}
// Vencord: sendMessage(channelId, data, waitForChannelReady, extra). Sent through Phoenix's own
// client (so message pre-send handlers run on it too); resolves to the sent message.
export async function sendMessage(channelId, data = {}, _waitForChannelReady, extra = {}) {
    const body = { content: "", tts: false, nonce: String((BigInt(Date.now() - 1420070400000) << 22n)), ...data, ...extra };
    if (body.messageReference) { body.message_reference = body.messageReference; delete body.messageReference; }
    if (body.allowedMentions) { body.allowed_mentions = body.allowedMentions; delete body.allowedMentions; }
    return (await RestAPI.post({ url: `/channels/${channelId}/messages`, body })).body;
}
