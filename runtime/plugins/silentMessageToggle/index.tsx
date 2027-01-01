/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's SilentMessageToggle (Devs.Nuckyz, Devs.CatNoir).
 *
 * Vencord's button in the chat bar (@api/ChatButtons). While it is on, messages you send in that
 * channel carry Discord's SUPPRESS_NOTIFICATIONS flag (1 << 12),
 * which is what Vencord's "@silent " prefix makes Discord's client send. Without "persistState"
 * the toggle only applies to the channel it was switched on in (Vencord's button resets when you
 * change channels); with it, it stays on everywhere until switched off.
 * Files are uploaded before their message is sent, which can take long. A file without a text isn't
 * asked about at Enter, so whether the toggle is on is noted when its upload starts (uploads), and
 * its message is silent whatever happens to the toggle meanwhile.
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { IconComponent, OptionType } from "@utils/types";
import { accountGeneration } from "cinder/stores";

const SUPPRESS_NOTIFICATIONS = 1 << 12;

let lastState = false;                  // persistState: on in every channel
let enabledIn: string | undefined;      // otherwise: the channel it was switched on in
let turn = 0;                           // counts how often it was switched on

// Track each file separately. A new audible upload can reuse a cancelled one's name.
type Upload = { channelId: string; id: string; name: string; turn: number; at: number; upload?: string; uploadId?: string; };
let uploads: Upload[] = [];
const UPLOAD_MS = 60 * 60000;
// The messages sent silently (their nonce, which stays the same when one is tried again).
const silentNonces = new Set<string>();
const audibleNonces = new Set<string>();

// The same channel, attachment name or retry can occur on another account.
let owner = -1;
function reset() {
    lastState = false;
    enabledIn = undefined;
    uploads = [];
    silentNonces.clear();
    audibleNonces.clear();
}
function currentAccount() {
    const next = accountGeneration();
    if (owner !== next) {
        reset();
        owner = next;
    }
    return next;
}

// A retry belongs to one channel. Never match a missing nonce or a malformed value.
function retryKey(channelId: string, nonce: unknown) {
    return (typeof nonce === "string" && nonce !== "" || typeof nonce === "number") ? JSON.stringify([channelId, nonce]) : "";
}

const channelOf = (path: string) => path.split("/")[2];
// (the spoiler mark can change after the upload began)
const nameOf = (file: any) => String(file?.filename ?? "").replace(/^SPOILER_/, "");

function noteSilent(key: string) {
    if (!key) return;
    silentNonces.add(key);
    if (silentNonces.size > 200) silentNonces.delete(silentNonces.values().next().value!);
}

const settings = definePluginSettings({
    persistState: {
        type: OptionType.BOOLEAN,
        description: "Whether to persist the state of the silent message toggle when changing channels",
        default: false,
        onChange(newValue: boolean) {
            if (newValue === false) lastState = false;
        }
    },
    autoDisable: {
        type: OptionType.BOOLEAN,
        description: "Automatically disable the silent message toggle again after sending one",
        default: true
    }
});

function isEnabled(channelId: string) {
    return settings.store.persistState ? lastState : enabledIn === channelId;
}

function setEnabledValue(channelId: string, value: boolean) {
    if (settings.store.persistState) lastState = value;
    enabledIn = value ? channelId : undefined;
    if (value) turn++;
}

function SilentMessageDisabledIcon() {
    return (
        <SilentMessageIcon>
            <mask id="vc-silent-msg-mask">
                <path fill="#fff" d="M0 0h24v24H0Z" />
                <path stroke="#000" strokeWidth="5.99068" d="M0 24 24 0" />
            </mask>
            <path fill="#f23f43" d="m21.178 1.70703 1.414 1.414L4.12103 21.593l-1.414-1.415L21.178 1.70703Z" />
        </SilentMessageIcon>
    );
}

const SilentMessageIcon: IconComponent = ({ height = 20, width = 20, className, children }) => {
    return (
        <svg
            width={width}
            height={height}
            viewBox="0 0 24 24"
            className={className}
            style={{ scale: "1.2" }}
            color="var(--interactive-normal, #b5bac1)"
        >
            <path fill="currentColor" mask="url(#vc-silent-msg-mask)" d="M18 10.7101C15.1085 9.84957 13 7.17102 13 4c0-.30736.0198-.6101.0582-.907C12.7147 3.03189 12.3611 3 12 3 8.686 3 6 5.686 6 9v5c0 1.657-1.344 3-3 3v1h18v-1c-1.656 0-3-1.343-3-3v-3.2899ZM8.55493 19c.693 1.19 1.96897 2 3.44497 2s2.752-.81 3.445-2H8.55493ZM18.2624 5.50209 21 2.5V1h-4.9651v1.49791h2.4411L16 5.61088V7h5V5.50209h-2.7376Z" />
            {children}
        </svg>
    );
};

// Vencord's button keeps its state in the component; Cinder keeps it per channel (enabledIn).
const SilentMessageToggle: ChatBarButtonFactory = ({ isMainChat, channel }) => {
    const channelId = channel?.id;
    if (!isMainChat || !channelId) return null;
    const generation = currentAccount();
    const enabled = isEnabled(channelId);

    return (
        <ChatBarButton
            tooltip={enabled ? "Disable Silent Message" : "Enable Silent Message"}
            onClick={() => { if (currentAccount() === generation) setEnabledValue(channelId, !enabled); }}
        >
            {enabled ? <SilentMessageIcon /> : <SilentMessageDisabledIcon />}
        </ChatBarButton>
    );
};

export default definePlugin({
    name: "SilentMessageToggle",
    authors: [Devs.Nuckyz, Devs.CatNoir],
    privacy: [],
    security: [],
    description: "Adds a button to the chat bar to toggle sending a silent message.",
    tags: ["Chat", "Utility"],
    settings,

    stop: reset,

    httpResponse: {
        "POST /channels/:id/attachments"(body: any, { path, uploadId }: any) {
            if (!Array.isArray(body?.attachments)) return;
            currentAccount();
            const channelId = channelOf(path);
            body.attachments.forEach((file: any, i: number) => {
                const upload = file?.upload_filename;
                if (typeof upload !== "string" || !upload) return;
                const id = String(file.id ?? i);
                const open = uploads.filter(u => u.channelId === channelId && !u.upload && u.uploadId === uploadId && u.id === id);
                const name = nameOf({ filename: upload.split("/").pop() });
                const match = open.reverse().find(u => u.name === name) ?? (open.length === 1 ? open[0] : undefined);
                if (match) match.upload = upload;
            });
        }
    },

    // (these run before onBeforeMessageSend does on the same request)
    httpRequest: {
        "POST /channels/:id/attachments"(body: any, { path, uploadId, sendGeneration }: any) {
            if (!Array.isArray(body?.files)) return;
            if (sendGeneration !== undefined && sendGeneration !== accountGeneration()) return;
            currentAccount();
            const channelId = channelOf(path);
            const at = Date.now(), enabled = isEnabled(channelId);
            body.files.forEach((file: any, i: number) => {
                const name = nameOf(file);
                if (name) uploads.push({ channelId, uploadId, id: String(file?.id ?? i), name, turn: enabled ? turn : 0, at });
            });
            uploads = uploads.filter(u => at - u.at < UPLOAD_MS).slice(-200);
        },
        "POST /channels/:id/messages"(body: any, { path }: any) {
            if (!body || typeof body !== "object") return;
            currentAccount();
            const channelId = channelOf(path);
            const key = retryKey(channelId, body.nonce);
            if (audibleNonces.has(key)) return;
            if (silentNonces.has(key)) return { ...body, flags: (body.flags ?? 0) | SUPPRESS_NOTIFICATIONS };
            const mine: Upload[] = [];
            uploads = uploads.filter(u => Date.now() - u.at < UPLOAD_MS);
            for (const file of Array.isArray(body.attachments) ? body.attachments : []) {
                const name = nameOf(file), upload = file?.uploaded_filename;
                // Prefer Discord's unique upload name. If the response was missed,
                // use at most one unresolved slot per file, newest first.
                let i = upload ? uploads.findIndex(u => u.channelId === channelId && u.upload === upload) : -1;
                if (i < 0 && name) {
                    for (let j = uploads.length - 1; j >= 0; j--) {
                        const u = uploads[j];
                        if (u.channelId === channelId && !u.upload && u.name === name) { i = j; break; }
                    }
                }
                if (i >= 0) {
                    const [slot] = uploads.splice(i, 1);
                    mine.push(slot);
                }
            }
            if (!mine.some(u => u.turn) && !((body.flags ?? 0) & SUPPRESS_NOTIFICATIONS)) {
                if (mine.length && key) {
                    audibleNonces.add(key);
                    if (audibleNonces.size > 200) audibleNonces.delete(audibleNonces.values().next().value!);
                }
                return;
            }
            noteSilent(key);
            // Off again, unless it was switched on anew for another message.
            if (settings.store.autoDisable && isEnabled(channelId) && mine.some(u => u.turn === turn)) setEnabledValue(channelId, false);
            return { ...body, flags: (body.flags ?? 0) | SUPPRESS_NOTIFICATIONS };
        },
    },

    onBeforeMessageSend(channelId: string, _message: any, options: any) {
        currentAccount();
        const key = retryKey(channelId, options.nonce);
        if (audibleNonces.has(key) || silentNonces.has(key) || !isEnabled(channelId)) return;   // (silent already, above)
        noteSilent(key);
        if (settings.store.autoDisable) setEnabledValue(channelId, false);
        options.flags = (options.flags ?? 0) | SUPPRESS_NOTIFICATIONS;
    },

    chatBarButton: {
        icon: SilentMessageIcon,
        render: SilentMessageToggle
    },
});
