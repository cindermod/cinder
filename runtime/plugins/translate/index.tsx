/*
 * Cinder port of Vencord's Translate (Devs.Ven, Devs.AshtonMemer).
 * "Translate" in the message menu shows the translation under the message (Vencord's
 * TranslationAccessory, drawn in Phoenix's message row), with Dismiss to hide it. Phoenix has no
 * chat bar buttons, so auto-translating sent messages is not available yet.
 */

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Menu, MessageStore, showToast } from "@webpack/common";

import { DeeplLanguages, deeplLanguageToGoogleLanguage, GoogleLanguages } from "./languages";

const settings = definePluginSettings({
    service: {
        type: OptionType.SELECT,
        description: "Translation provider",
        options: [
            { label: "Google Translate", value: "google", default: true },
            { label: "DeepL Free - API key required", value: "deepl" },
            { label: "DeepL Pro - API key required", value: "deepl-pro" },
        ],
    },
    receivedInput: {
        type: OptionType.STRING,
        description: "Language incoming messages are translated from (code, e.g. auto, de, ja)",
        default: "auto",
    },
    receivedOutput: {
        type: OptionType.STRING,
        description: "Language incoming messages are translated to (code, e.g. en, de)",
        default: "en",
    },
    deeplApiKey: {
        type: OptionType.STRING,
        description: "Your DeepL API key (from deepl.com/your-account)",
        default: "",
    },
});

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

export function translate(text: string): Promise<TranslationValue> {
    const { service, receivedInput, receivedOutput } = settings.store;
    return (service === "google" ? googleTranslate : deeplTranslate)(text, receivedInput || "auto", receivedOutput || "en");
}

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
    description: "Translate messages with Google Translate or DeepL",
    authors: [Devs.Ven, Devs.AshtonMemer],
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

    stop() {
        shown.clear();
    },
});
