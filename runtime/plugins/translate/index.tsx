/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's Translate (Devs.Ven, Devs.AshtonMemer, Devs.koish1).
 * "Translate" in the message menu shows the translation under the message (Vencord's
 * TranslationAccessory, drawn in Phoenix's message row), with Dismiss to hide it.
 * The chat bar button opens Vencord's Translate modal (the four languages and Auto Translate); a
 * Shift-click (not on macOS) or a right-click toggles Auto Translate, and the first time it is turned
 * on Vencord's notice explains it.
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ConfirmModal } from "@components/ConfirmModal";
import { Divider } from "@components/Divider";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { TooltipContainer } from "@components/TooltipContainer";
import { Button, Menu, MessageStore, Modal, openModal, Parser, SearchableSelect, showToast, useEffect, useMemo, useState } from "@webpack/common";
import { hideSpoilers } from "cinder/markdown";

import { DeeplLanguages, deeplLanguageToGoogleLanguage, GoogleLanguages, KagiLanguages } from "./languages";

const settings = definePluginSettings({
    receivedInput: {
        type: OptionType.STRING,
        description: "Language incoming messages are translated from",
        default: "auto",
        hidden: true,
    },
    receivedOutput: {
        type: OptionType.STRING,
        description: "Language incoming messages are translated to",
        default: "en",
        hidden: true,
    },
    sentInput: {
        type: OptionType.STRING,
        description: "Language your messages are translated from",
        default: "auto",
        hidden: true,
    },
    sentOutput: {
        type: OptionType.STRING,
        description: "Language your messages are translated to",
        default: "en",
        hidden: true,
    },
    service: {
        type: OptionType.SELECT,
        description: "Translation provider",
        options: [
            { label: "Google Translate", value: "google", default: true },
            { label: "DeepL Free \u2014 API key required", value: "deepl" },
            { label: "DeepL Pro \u2014 API key required", value: "deepl-pro" },
            { label: "Kagi Translate \u2014 API key required", value: "kagi" },
        ],
        onChange: resetLanguageDefaults,
    },
    deeplApiKey: {
        type: OptionType.STRING,
        description: "Your DeepL API key (from deepl.com/your-account)",
        default: "",
    },
    kagiSession: {
        type: OptionType.STRING,
        description: "Your Kagi session token (from kagi.com/settings?p=user_details)",
        default: "",
    },
    autoTranslate: {
        type: OptionType.BOOLEAN,
        description: "Automatically translate your messages before sending. Shift-click or right-click the Translate button to turn this on or off.",
        default: false,
    },
    showAutoTranslateTooltip: {
        type: OptionType.BOOLEAN,
        description: "Show a tooltip on the chat bar button when a message is translated automatically",
        default: true,
    },
    manageTranslateSettings: {
        type: OptionType.COMPONENT,
        description: "",
        component: () => (
            <Button onClick={openTranslateModal}>
                Customize translation languages & Auto-Translate
            </Button>
        ),
    },
    dismissedAutoTranslateAlert: {   // a private setting in Vencord
        type: OptionType.BOOLEAN,
        description: "Hide the notice shown when Auto Translate is turned on",
        default: false,
        hidden: true,
    },
}, {
    deeplApiKey: {
        hidden() { return this.store.service !== "deepl" && this.store.service !== "deepl-pro"; }
    },
    kagiSession: {
        hidden() { return this.store.service !== "kagi"; }
    },
});

// Vencord: each service has its own language codes, so changing service resets the four languages.
function resetLanguageDefaults() {
    const deepl = settings.store.service === "deepl" || settings.store.service === "deepl-pro";
    settings.store.receivedInput = deepl ? "" : "auto";
    settings.store.receivedOutput = deepl ? "en-us" : "en";
    settings.store.sentInput = deepl ? "" : "auto";
    settings.store.sentOutput = deepl ? "en-us" : "en";
}

interface TranslationValue { sourceLanguage: string; text: string; }

// Vencord puts the text and the answer into this error. Cinder's log gets it, and people share that.
const failed = (from: string, to: string, status: number) => new Error(`Failed to translate (${from} -> ${to}): ${status}`);

// An answer that isn't JSON, or isn't what it should be: the error of the parser would repeat it.
const UNREADABLE = "The answer of the translation service wasn't readable";
async function readable<T>(read: () => T | Promise<T>): Promise<T> {
    try { return await read(); } catch { throw UNREADABLE; }
}
const isText = (v: unknown): v is string => typeof v === "string";

async function googleTranslate(text: string, sourceLang: string, targetLang: string): Promise<TranslationValue> {
    const url = "https://translate-pa.googleapis.com/v1/translate?" + new URLSearchParams({
        "params.client": "gtx",
        "dataTypes": "TRANSLATION",
        "key": "AIzaSyDLEeFI5OtFBwYBIoK_jj5m32rZK5CkCXA", // some google API key
        "query.sourceLanguage": sourceLang,
        "query.targetLanguage": targetLang,
        "query.text": text,
    });
    const res = await fetch(url);
    if (!res.ok) throw failed(sourceLang, targetLang, res.status);
    const answer: any = await readable(() => res.json());
    if (!isText(answer?.translation)) throw UNREADABLE;
    const { sourceLanguage, translation } = answer;
    return { sourceLanguage: GoogleLanguages[sourceLanguage] ?? (isText(sourceLanguage) ? sourceLanguage : "?"), text: translation };
}

function fallbackToGoogle(text: string, sourceLang: string, targetLang: string) {
    return googleTranslate(text, deeplLanguageToGoogleLanguage(sourceLang), deeplLanguageToGoogleLanguage(targetLang));
}

let quotaToastShown = false;   // Vencord: onlyOnce

async function deeplTranslate(text: string, sourceLang: string, targetLang: string): Promise<TranslationValue> {
    if (!settings.store.deeplApiKey) {
        showToast({ text: "DeepL API key is not set. Resetting to Google", variant: "critical" });
        settings.store.service = "google";
        resetLanguageDefaults();
        return fallbackToGoogle(text, sourceLang, targetLang);
    }

    let status: number, data: string;
    try {
        const res = await fetch(settings.store.service === "deepl-pro" ? "https://api.deepl.com/v2/translate" : "https://api-free.deepl.com/v2/translate", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": `DeepL-Auth-Key ${settings.store.deeplApiKey}` },
            body: JSON.stringify({ text: [text], target_lang: targetLang, source_lang: sourceLang.split("-")[0] }),
        });
        status = res.status;
        data = await res.text();
    } catch (e) {
        status = -1;
        data = "";
    }

    switch (status) {
        case 200:
            break;
        case -1:
            throw "Failed to connect to DeepL API";
        case 403:
            throw "Invalid DeepL API key or version";
        case 456:
            if (!quotaToastShown) {
                quotaToastShown = true;
                showToast({ text: "Deepl API quota exceeded. Falling back to Google Translate", variant: "critical" });
            }
            return fallbackToGoogle(text, sourceLang, targetLang);
        default:
            throw failed(sourceLang, targetLang, status);
    }

    const first = (await readable(() => JSON.parse(data)))?.translations?.[0];
    if (!isText(first?.text)) throw UNREADABLE;
    const src = first.detected_source_language;
    return { sourceLanguage: DeeplLanguages[src] ?? (isText(src) ? src : "?"), text: first.text };
}

async function kagiTranslate(text: string, sourceLang: string, targetLang: string): Promise<TranslationValue> {
    let res: Response | undefined;
    try {
        res = await fetch("https://translate.kagi.com/api/translate", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Cookie": `kagi_session=${settings.store.kagiSession}` },
            body: JSON.stringify({ text, from: sourceLang, to: targetLang, model: "standard" }),
        });
    } catch { }
    const status = res?.status ?? -1;
    if (status === 401) throw "Invalid or expired Kagi session token";
    if (status !== 200) throw failed(sourceLang, targetLang, status);
    const data: any = await readable(() => res!.json());
    if (!isText(data?.translation)) throw UNREADABLE;
    return { sourceLanguage: isText(data.detected_language?.label) ? data.detected_language.label : "?", text: data.translation };
}

function spoilerCount(text: string) {
    let count = 0;
    hideSpoilers(text, () => { count++; return ""; });
    return count;
}

export async function translate(kind: "received" | "sent", text: string): Promise<TranslationValue> {
    const s = settings.store;
    const service = s.service === "google" ? googleTranslate : s.service === "kagi" ? kagiTranslate : deeplTranslate;
    try {
        // A Translate click on just a spoiler asks for that text. Otherwise keep hidden
        // words out of the request. The original still identifies the message after an edit.
        if (kind === "received" && text.includes("||") && hideSpoilers(text, "").trim())
            text = hideSpoilers(text, "[spoiler]");
        const result = await service(text, s[`${kind}Input`], s[`${kind}Output`]);
        if (kind === "sent" && spoilerCount(text) !== spoilerCount(result.text))
            throw "Auto Translate changed the spoiler markers. Keeping the original message.";
        return result;
    } catch (e) {
        const userMessage = typeof e === "string"
            ? e
            : "Something went wrong. If this issue persists, please check the console or ask for help in the support server.";
        showToast({ text: userMessage, variant: "critical" });
        throw e instanceof Error ? e : new Error(userMessage);
    }
}

// Vencord's: the message's text, a forwarded message's, or an AutoMod alert's.
function getMessageContent(message: any): string {
    return message.content
        || message.message_snapshots?.[0]?.message?.content
        || message.messageSnapshots?.[0]?.message?.content
        || message.embeds?.find((e: any) => e.type === "auto_moderation_message")?.rawDescription
        || message.embeds?.find((e: any) => e.type === "auto_moderation_message")?.description
        || "";
}

export const TranslateIcon = ({ height = 20, width = 20, color }: { height?: number; width?: number; color?: string; }) => (
    <svg viewBox="0 96 960 960" height={height} width={width} color={color}>
        <path fill="currentColor" d="m475 976 181-480h82l186 480h-87l-41-126H604l-47 126h-82Zm151-196h142l-70-194h-2l-70 194Zm-466 76-55-55 204-204q-38-44-67.5-88.5T190 416h87q17 33 37.5 62.5T361 539q45-47 75-97.5T487 336H40v-80h280v-80h80v80h280v80H567q-22 69-58.5 135.5T419 598l98 99-30 81-127-122-200 200Z" />
    </svg>
);

const getLanguages = (): Record<string, string> =>
    settings.store.service === "google" ? GoogleLanguages : settings.store.service === "kagi" ? KagiLanguages : DeeplLanguages;

// Vencord's TranslateModal
const LanguageSettingKeys = ["receivedInput", "receivedOutput", "sentInput", "sentOutput"] as const;

function LanguageSelect({ settingsKey, includeAuto }: { settingsKey: typeof LanguageSettingKeys[number]; includeAuto: boolean; }) {
    const currentValue = settings.use([settingsKey])[settingsKey];
    const options = useMemo(() => {
        const options = Object.entries(getLanguages()).map(([value, label]) => ({ value, label }));
        if (!includeAuto) options.shift();
        return options;
    }, []);
    return (
        <section className={Margins.bottom16}>
            <Heading className={Margins.bottom8}>{settings.def[settingsKey].description}</Heading>
            <SearchableSelect
                options={options}
                value={options.find(o => o.value === currentValue)?.value}
                placeholder="Select a language"
                maxVisibleItems={5}
                closeOnSelect={true}
                onChange={v => settings.store[settingsKey] = v}
            />
        </section>
    );
}

function AutoTranslateToggle() {
    const value = settings.use(["autoTranslate"]).autoTranslate;
    return (
        <FormSwitch
            title="Auto Translate"
            description={settings.def.autoTranslate.description}
            value={value}
            onChange={v => settings.store.autoTranslate = v}
            hideBorder
        />
    );
}

function TranslateModal({ rootProps }: { rootProps: any; }) {
    return (
        <Modal {...rootProps} title="Translate">
            {LanguageSettingKeys.map(s => <LanguageSelect key={s} settingsKey={s} includeAuto={s.endsWith("Input")} />)}
            <Divider className={Margins.bottom16} />
            <AutoTranslateToggle />
        </Modal>
    );
}

export function openTranslateModal() {
    openModal(props => <TranslateModal rootProps={props} />);
}

function AutoTranslateConfirmModal(props: any) {
    const s = settings.use(["dismissedAutoTranslateAlert"]);
    return (
        <ConfirmModal
            {...props}
            title="Cinder Auto-Translate Enabled"
            subtitle="You just enabled Auto Translate! Any message will automatically be translated before being sent."
            confirmText="Disable Auto-Translate"
            onConfirm={() => settings.store.autoTranslate = false}
            cancelText="Got it"
            variant="primary"
            checkboxProps={{
                checked: s.dismissedAutoTranslateAlert === true,
                onChange: checked => s.dismissedAutoTranslateAlert = checked,
            }}
        />
    );
}

// Vencord's "Auto Translate Enabled" above the button, for two seconds after a message was translated.
// Cinder: a thread beside its channel has a button of its own, so each says which chat it is in.
const tooltips = new Map<(show: boolean) => void, string>();
let tooltipTimeout: ReturnType<typeof setTimeout> | undefined;

const TranslateChatBarIcon: ChatBarButtonFactory = ({ isMainChat, channel }) => {
    const { autoTranslate } = settings.use(["autoTranslate"]);
    const [shouldShowTranslateEnabledTooltip, setter] = useState(false);
    useEffect(() => {
        tooltips.set(setter, channel?.id);
        return () => { tooltips.delete(setter); };
    }, [channel?.id]);
    if (!isMainChat) return null;
    const toggle = () => {
        const newState = !autoTranslate;
        settings.store.autoTranslate = newState;
        if (newState && !settings.store.dismissedAutoTranslateAlert)
            openModal(props => <AutoTranslateConfirmModal {...props} />);
    };
    const button = (
        <ChatBarButton tooltip="Open Translate Modal" onClick={e => e.shiftKey ? toggle() : openTranslateModal()} onContextMenu={toggle} buttonProps={{ "aria-haspopup": "dialog" }}>
            {/* Vencord colours the icon green while Auto Translate is on */}
            <TranslateIcon color={autoTranslate ? "var(--status-positive, #23a55a)" : "var(--interactive-normal, #b5bac1)"} />
        </ChatBarButton>
    );
    if (shouldShowTranslateEnabledTooltip && settings.store.showAutoTranslateTooltip)
        return <TooltipContainer text="Auto Translate Enabled" forceOpen>{button}</TooltipContainer>;
    return button;
};

// message id -> its translation, while shown (Vencord's TranslationAccessory state), and the text it is of: once the
// message is edited it is not shown any more.
const shown = new Map<string, TranslationValue & { of: string; }>();
// message id -> the newest Translate click that waits for its answer. An older one, one from before Dismiss and one from
// before the plugin was turned off show nothing any more.
const waiting = new Map<string, object>();

function contentNow(message: any): string | undefined {
    const current = MessageStore.getRawMessage(message.channel_id, message.id) ?? message;
    // An ID-only row can't tell us whether the caption changed. An explicit empty string can.
    return getMessageContent(current) || (current.content === undefined ? undefined : "");
}

async function translateMessage(message: any, content: string) {
    const { id } = message;
    const click = {};
    waiting.set(id, click);
    try {
        const translation = await translate("received", content);
        if (waiting.get(id) !== click) return;
        const current = contentNow(message);
        if (current !== undefined && current !== content) return;
        shown.set(id, { ...translation, of: content });
        UiUpdate();
    } finally {
        if (waiting.get(id) === click) waiting.delete(id);
    }
}

function hideTranslation(id: string) {
    waiting.delete(id);
    shown.delete(id);
    UiUpdate();
}

const UiUpdate = () => (globalThis as any).__cinder.uiSchedule?.();

function TranslationAccessory({ message }: { message: any; }) {
    const translation = shown.get(message.id);
    if (!translation) return null;
    const content = contentNow(message);
    if (content !== undefined && content !== translation.of) {
        shown.delete(message.id);
        return null;
    }
    // Mentions, timestamps and the like as Discord shows them, and spoilers closed. Whoever translated just a spoiler asked
    // for its words, so those are shown.
    const onlySpoiler = !hideSpoilers(translation.of, "").trim();
    const text = onlySpoiler ? translation.text.replaceAll("||", "") : translation.text;
    return (
        <div style={{ display: "flex", flexDirection: "column", color: "var(--text-muted)" }}>
            {Parser.parse(text, false, { channelId: message.channel_id })}
            <span style={{ fontSize: 12 }}>
                (translated from {translation.sourceLanguage} - <span style={{ color: "var(--text-link)" }} onClick={() => hideTranslation(message.id)}>Dismiss</span>)
            </span>
        </div>
    );
}

export default definePlugin({
    name: "Translate",
    description: "Translate messages with Google Translate, DeepL or Kagi.",
    authors: [Devs.Ven, Devs.AshtonMemer, Devs.koish1],
    privacy: [
        { text: "Sends the text you translate to Google, DeepL or Kagi, and from DeepL on to Google when its limit is reached.",
          contacts: ["translate-pa.googleapis.com", "api-free.deepl.com", "api.deepl.com", "translate.kagi.com"] },
        { text: "With Auto Translate on, every message you send goes there first." },
    ],
    security: [
        { text: "Keeps your DeepL key or Kagi session on this computer." },
    ],
    tags: ["Chat", "Utility"],
    settings,

    contextMenus: {
        message(children, { message }) {
            if (!message?.id) return;
            const content = contentNow(message);
            if (!content) return;
            const group = findGroupChildrenByChildId("copy-text", children);
            if (!group) return;
            group.splice(group.findIndex((c: any) => c?.props?.id === "copy-text") + 1, 0, (
                <Menu.MenuItem id="vc-trans" label="Translate" icon="Language"
                    freshMessageAction
                    action={() => translateMessage(message, content)} />
            ));
        },
    },

    messagePopoverButton: {
        icon: TranslateIcon,
        render(message) {
            const content = contentNow(message);
            return content ? { label: "Translate", icon: TranslateIcon, onClick: () => translateMessage(message, content) } : null;
        },
    },

    // not used, just here in case some other plugin wants it or w/e
    translate,

    renderMessageAccessory: props => !props.isMessageSnapshot ? <TranslationAccessory message={props.message} /> : null,

    chatBarButton: {
        icon: TranslateIcon,
        render: TranslateChatBarIcon,
    },

    // Not async: a promise only when there is something to translate, so a message waits for
    // Translate only with Auto Translate on (where the host can't wait, a promise makes the send an
    // answer that comes later).
    onBeforeMessageSend(channelId, message) {
        if (!settings.store.autoTranslate) return;
        if (!message.content) return;
        for (const [show, id] of tooltips) if (id === channelId) show(true);
        clearTimeout(tooltipTimeout);
        tooltipTimeout = setTimeout(() => tooltips.forEach((_, show) => show(false)), 2000);
        return translate("sent", message.content).then(trans => { message.content = trans.text; });
    },

    stop() {
        clearTimeout(tooltipTimeout);
        waiting.clear();
        shown.clear();
    },
});
