/*
 * Cinder port of Vencord's Translate (Devs.Ven, Devs.AshtonMemer, Devs.koish1).
 * "Translate" in the message menu shows the translation under the message (Vencord's
 * TranslationAccessory, drawn in Phoenix's message row), with Dismiss to hide it.
 * The chat bar button opens Vencord's Translate modal (the four languages and Auto Translate); a
 * right-click toggles Auto Translate, and the first time it is turned on Vencord's notice explains
 * it. Not on Cinder: Shift+click (Phoenix does not pass modifier keys to plugin elements) and the
 * "Auto Translate Enabled" tooltip.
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
import { Button, Menu, MessageStore, Modal, openModal, SearchableSelect, showToast, useMemo } from "@webpack/common";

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
            { label: "DeepL Free - API key required", value: "deepl" },
            { label: "DeepL Pro - API key required", value: "deepl-pro" },
            { label: "Kagi Translate - API key required", value: "kagi" },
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
        description: "Automatically translate your messages before sending. You can also Shift+click or right-click the translate button to toggle this",
        default: false,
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
    if (!res.ok) throw new Error(`Failed to translate "${text}" (${sourceLang} -> ${targetLang})\n${res.status} ${res.statusText}`);
    const { sourceLanguage, translation } = await res.json();
    return { sourceLanguage: GoogleLanguages[sourceLanguage] ?? sourceLanguage, text: translation };
}

async function deeplTranslate(text: string, sourceLang: string, targetLang: string): Promise<TranslationValue> {
    const fallback = () => googleTranslate(text, deeplLanguageToGoogleLanguage(sourceLang), deeplLanguageToGoogleLanguage(targetLang));
    if (!settings.store.deeplApiKey) {
        showToast("DeepL API key is not set. Using Google");
        return fallback();
    }
    const res = await fetch(settings.store.service === "deepl-pro" ? "https://api.deepl.com/v2/translate" : "https://api-free.deepl.com/v2/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `DeepL-Auth-Key ${settings.store.deeplApiKey}` },
        body: JSON.stringify({ text: [text], target_lang: targetLang.toUpperCase(), ...(sourceLang !== "auto" && { source_lang: sourceLang.split("-")[0].toUpperCase() }) }),
    });
    if (res.status === 456) { showToast("Deepl API quota exceeded. Falling back to Google Translate"); return fallback(); }
    if (res.status === 403) throw "Invalid DeepL API key or version";
    if (!res.ok) throw new Error(`Failed to translate "${text}" (${sourceLang} -> ${targetLang})\n${res.status} ${await res.text()}`);
    const { translations } = await res.json();
    const src = translations[0].detected_source_language;
    return { sourceLanguage: DeeplLanguages[src] ?? src, text: translations[0].text };
}

async function kagiTranslate(text: string, sourceLang: string, targetLang: string): Promise<TranslationValue> {
    let status: number, data: any;
    try {
        const res = await fetch("https://translate.kagi.com/api/translate", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Cookie": `kagi_session=${settings.store.kagiSession}` },
            body: JSON.stringify({ text, from: sourceLang, to: targetLang, model: "standard" }),
        });
        status = res.status;
        data = await res.json();
    } catch (e) {
        status = -1;
        data = String(e);
    }
    if (status === 401) throw "Invalid or expired Kagi session token";
    if (status !== 200) throw new Error(`Failed to translate "${text}" (${sourceLang} -> ${targetLang})\n${status} ${data}`);
    return { sourceLanguage: data.detected_language.label, text: data.translation };
}

export function translate(text: string, kind: "received" | "sent" = "received"): Promise<TranslationValue> {
    const s = settings.store;
    const [from, to] = kind === "sent" ? [s.sentInput, s.sentOutput] : [s.receivedInput, s.receivedOutput];
    const service = s.service === "google" ? googleTranslate : s.service === "kagi" ? kagiTranslate : deeplTranslate;
    return service(text, from || "auto", to || "en");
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

const TranslateChatBarIcon: ChatBarButtonFactory = ({ isMainChat }) => {
    const { autoTranslate } = settings.use(["autoTranslate"]);
    if (!isMainChat) return null;
    const toggle = () => {
        const newState = !autoTranslate;
        settings.store.autoTranslate = newState;
        if (newState && !settings.store.dismissedAutoTranslateAlert)
            openModal(props => <AutoTranslateConfirmModal {...props} />);
    };
    return (
        <ChatBarButton tooltip="Open Translate Modal" onClick={openTranslateModal} onContextMenu={toggle} buttonProps={{ "aria-haspopup": "dialog" }}>
            {/* Vencord colours the icon green while Auto Translate is on */}
            <TranslateIcon color={autoTranslate ? "#23a55a" : "#b5bac1"} />
        </ChatBarButton>
    );
};

// message id -> its translation, while shown (Vencord's TranslationAccessory state)
const shown = new Map<string, TranslationValue>();

function showTranslation(id: string, t: TranslationValue) {
    shown.set(id, t);
    UiUpdate();
}

function hideTranslation(id: string) {
    shown.delete(id);
    UiUpdate();
}

const UiUpdate = () => (globalThis as any).__cinder.uiSchedule?.();

function TranslationAccessory({ message }: { message: any; }) {
    const translation = shown.get(message.id);
    if (!translation) return null;
    return (
        <div style={{ display: "flex", flexDirection: "column", color: "var(--text-muted)" }}>
            <span>{translation.text}</span>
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
    tags: ["Chat", "Utility"],
    settings,

    contextMenus: {
        message(children, { message }) {
            if (!message?.id) return;
            const group = findGroupChildrenByChildId("copy-text", children) ?? children;
            if (shown.has(message.id)) {
                group.push(<Menu.MenuItem id="vc-trans" label="Hide Translation" icon="Language" action={() => hideTranslation(message.id)} />);
                return;
            }
            const full = MessageStore.getRawMessage(message.channel_id, message.id);
            if (!full?.content) return;
            group.push(
                <Menu.MenuItem id="vc-trans" label="Translate" icon="Language"
                    action={async () => {
                        try { showTranslation(message.id, await translate(full.content)); }
                        catch (e) { showToast(typeof e === "string" ? e : "Translation failed"); console.error("[Translate]", e); }
                    }} />
            );
        },
    },

    renderMessageAccessory: props => <TranslationAccessory message={props.message} />,

    chatBarButton: {
        icon: TranslateIcon,
        render: TranslateChatBarIcon,
    },

    async onBeforeMessageSend(_, message) {
        if (!settings.store.autoTranslate) return;
        if (!message.content) return;
        const trans = await translate(message.content, "sent");
        message.content = trans.text;
    },

    stop() {
        shown.clear();
    },
});
