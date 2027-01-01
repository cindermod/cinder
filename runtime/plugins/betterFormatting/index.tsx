/*
 * Cinder port of BetterFormattingRedux by Zerebos (BetterDiscord), version 2.3.15:
 * https://github.com/zerebos/BetterDiscordAddons/tree/master/Plugins/BetterFormattingRedux
 *
 * Copyright 2017-2024 Zerebos www.zerebos.com. MIT licensed: the formatting below (wrappers,
 * character tables, chaining) follows the original; its copyright and permission notice is in
 * THIRD_PARTY_NOTICES.md.
 *
 * What it does on Cinder: text between wrappers is transformed when the message is sent, e.g.
 * ^^text^^ superscript, %%text%% smallcaps, ##text## fullwidth, &&text&& upside down, ==text==
 * varied caps. The original's toolbar sits inside the chat box, which Phoenix draws natively, so
 * Cinder puts a "Format" button in the chat bar instead: its menu lists the active formats, and one
 * wraps the whole message in that format's wrapper (or takes the wrapper off again). There is no
 * selection to wrap: Phoenix gives plugins the message box's text, not the cursor.
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { definePluginSettings } from "@api/Settings";
import { copyWithToast } from "@utils/clipboard";
import definePlugin, { OptionType } from "@utils/types";
import { graphemes, splitMessageTokens } from "cinder/graphemes";
import { hostWorks } from "cinder/host";
import { currentLogin, accountCertain } from "cinder/stores";
import { ContextMenuApi, DraftStore, DraftType, Menu, SelectedChannelStore } from "@webpack/common";

const FORMATS = [
    ["superscript", "Superscript", "^^", true],
    ["smallcaps", "Smallcaps", "%%", true],
    ["fullwidth", "Fullwidth", "##", true],
    ["upsidedown", "Upside Down", "&&", true],
    ["varied", "Varied Caps", "==", true],
    ["leet", "Leet (1337)", "++", false],
    ["thicc", "Extra Thicc", "$$", false],
    ["firstcaps", "First Caps", "--", false],
    ["uppercase", "Uppercase", ">>", false],
    ["lowercase", "Lowercase", "<<", false],
] as const;

const options: Record<string, any> = {};
for (const [id, name, wrapper, on] of FORMATS) {
    options[id + "Format"] = { type: OptionType.BOOLEAN, description: `Use the format ${name}`, default: on };
    options[id + "Wrapper"] = { type: OptionType.STRING, description: `What to put around text for ${name}`, default: wrapper };
}
options.fullWidthMap = {
    type: OptionType.SELECT, description: "Fullwidth style",
    options: [{ label: "T H I S", value: false }, { label: "\uFF54\uFF48\uFF49\uFF53", value: true, default: true }],
};
options.reorderUpsidedown = { type: OptionType.BOOLEAN, description: "Reorder upside down text so it reads in order", default: true };
options.startCaps = { type: OptionType.BOOLEAN, description: "Start VaRiEd caps with a capital", default: true };
options.chainFormats = {
    type: OptionType.SELECT, description: "Format chaining: which wrapper applies first when they are nested",
    options: [{ label: "Inner", value: false }, { label: "Outer", value: true, default: true }],
};
const settings = definePluginSettings(options);

const replaceList = " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}";
const smallCapsList = " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`\u1D00\u0299\u1D04\u1D05\u1D07\uA730\u0262\u029C\u026A\u1D0A\u1D0B\u029F\u1D0D\u0274\u1D0F\u1D18\u01EB\u0280\uA731\u1D1B\u1D1C\u1D20\u1D21x\u028F\u1D22{|}";
const superscriptList = " !\"#$%&'\u207D\u207E*\u207A,\u207B./\u2070\xB9\xB2\xB3\u2074\u2075\u2076\u2077\u2078\u2079:;<\u207C>?@\u1D2C\u1D2E\u1D9C\u1D30\u1D31\u1DA0\u1D33\u1D34\u1D35\u1D36\u1D37\u1D38\u1D39\u1D3A\u1D3C\u1D3EQ\u1D3F\u02E2\u1D40\u1D41\u03BD\u1D42\u02E3\u02B8\u1DBB[\\]^_`\u1D43\u1D47\u1D9C\u1D48\u1D49\u1DA0\u1D4D\u02B0\u1DA6\u02B2\u1D4F\u02E1\u1D50\u207F\u1D52\u1D56\u146B\u02B3\u02E2\u1D57\u1D58\u1D5B\u02B7\u02E3\u02B8\u1DBB{|}";
const upsideDownList = ` \xA1"#$%\u2118,)(*+'-\u02D9/0\u0196\u218A\u0190\u07C8\u03DB9\u312586:;>=<\xBF@\u2200\u15FA\u0186\u15E1\u018E\u2132\uA4E8HI\u0550\uA4D8\uA4F6WNO\u0500\uA779\uA4E4S\uA4D5\uA4F5\u039BMX\u2144Z]\\[^\u203E,\u0250q\u0254p\u01DD\u025F\u1D77\u0265\u1D09\u027E\u029E\uA781\u026Fuodb\u0279s\u0287n\u028C\u028Dx\u028Ez}|{`;
const fullwidthList = "\u3000\uFF01\uFF02\uFF03\uFF04\uFF05\uFF06\uFF07\uFF08\uFF09\uFF0A\uFF0B\uFF0C\uFF0D\uFF0E\uFF0F\uFF10\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16\uFF17\uFF18\uFF19\uFF1A\uFF1B\uFF1C\uFF1D\uFF1E\uFF1F\uFF20\uFF21\uFF22\uFF23\uFF24\uFF25\uFF26\uFF27\uFF28\uFF29\uFF2A\uFF2B\uFF2C\uFF2D\uFF2E\uFF2F\uFF30\uFF31\uFF32\uFF33\uFF34\uFF35\uFF36\uFF37\uFF38\uFF39\uFF3A\uFF3B\uFF3C\uFF3D\uFF3E\uFF3F\uFF40\uFF41\uFF42\uFF43\uFF44\uFF45\uFF46\uFF47\uFF48\uFF49\uFF4A\uFF4B\uFF4C\uFF4D\uFF4E\uFF4F\uFF50\uFF51\uFF52\uFF53\uFF54\uFF55\uFF56\uFF57\uFF58\uFF59\uFF5A\uFF5B\uFF5C\uFF5D";
const leetList = " !\"#$%&'()*+,-./0123456789:;<=>?@48CD3FG#IJK1MN0PQ\u042F57UVWXY2[\\]^_`48cd3fg#ijk1mn0pq\u042F57uvwxy2{|}";
const thiccList = "\u3000!\"#$%&'()*+,-./0123456789:;<=>?@\u5342\u4E43\u531A\u5200\u4E47\u4E0B\u53B6\u5344\u5DE5\u4E01\u957F\u4E5A\u4ECE\u3093\u53E3\u5C38\u353F\u5C3A\u4E02\u4E05\u51F5\u30EA\u5C71\u4E42\u4E2B\u4E59[\\]^_`\u5342\u4E43\u531A\u5200\u4E47\u4E0B\u53B6\u5344\u5DE5\u4E01\u957F\u4E5A\u4ECE\u3093\u53E3\u5C38\u353F\u5C3A\u4E02\u4E05\u51F5\u30EA\u5C71\u4E42\u4E2B\u4E59{|}";

const wrapperIds = FORMATS.map(f => f[0] + "Wrapper");
const escape = (s: string) => s.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");

function doFormat(s: Record<string, any>, text: string, wrapper: string, offset: number): string {
    if (!wrapper || text.substring(offset, offset + wrapper.length) !== wrapper) return text;
    // A disabled style can still have the same wrapper as an active one.
    const active = FORMATS.find(([id]) => s[id + "Format"] && s[id + "Wrapper"] === wrapper)?.[0];
    if (!active) return text;
    let returnText = text;
    const len = text.length;
    const begin = text.indexOf(wrapper, offset);
    if (text[begin - 1] === "\\") return text;
    let end = text.indexOf(wrapper, begin + wrapper.length);
    if (end !== -1) end += wrapper.length - 1;
    if (s.chainFormats) {
        for (const w of wrapperIds) {
            if (!s[w.replace("Wrapper", "Format")]) continue;
            const newText = doFormat(s, returnText, s[w], begin + wrapper.length);
            if (returnText !== newText) {
                returnText = newText;
                end = end - s[w].length * 2;
            }
        }
    }
    returnText = returnText.replace(new RegExp(`([^]{${begin}})${escape(wrapper)}([^]*)${escape(wrapper)}([^]{${len - end - 1}})`), (_match, before, middle, after) => {
        let letterNum = 0;
        const convert = (letter: string) => {
            const index = replaceList.indexOf(letter);
            letterNum += 1;
            if (active === "fullwidth") {
                if (s.fullWidthMap) return index !== -1 ? fullwidthList[index] : letter;
                return index !== -1 ? letterNum === middle.length ? letter.toUpperCase() : letter.toUpperCase() + " " : letter;
            } else if (active === "superscript") {
                return index !== -1 ? superscriptList[index] : letter;
            } else if (active === "smallcaps") {
                return index !== -1 ? smallCapsList[index] : letter;
            } else if (active === "upsidedown") {
                return index !== -1 ? upsideDownList[index] : letter;
            } else if (active === "leet") {
                return index !== -1 ? leetList[index] : letter;
            } else if (active === "thicc") {
                return index !== -1 ? thiccList[index] : letter;
            } else if (active === "varied") {
                const compare = s.startCaps ? 1 : 0;
                if (letter.toLowerCase() === letter.toUpperCase()) letterNum = letterNum - 1;
                return index !== -1 ? letterNum % 2 === compare ? letter.toUpperCase() : letter.toLowerCase() : letter;
            } else if (active === "firstcaps") {
                if (letterNum === 1 || middle[letterNum - 2] === " ") return letter.toUpperCase();
            } else if (active === "uppercase") {
                return letter.toUpperCase();
            } else if (active === "lowercase") {
                return letter.toLowerCase();
            }
            return letter;
        };
        if (active === "upsidedown") {
            const parts = graphemes(middle).map(convert);
            if (s.reorderUpsidedown) parts.reverse();
            return before + parts.join("") + after;
        }
        return before + middle.replace(/./g, convert) + after;
    });
    return returnText;
}

export function format(text: string, s: Record<string, any> = settings.store): string {
    const wraps = activeFormats(s).map(f => f.wrapper);
    if (!wraps.some(w => text.includes(w))) return text;
    const parts = splitMessageTokens(text);
    if (parts.length === 1) return formatPlain(text, s);

    // A wrapper can span several links or mentions. Give each a single
    // character so reversing moves it as a unit and a wrapper inside it
    // can't end the outer format. Never borrow a character the user typed.
    const used = new Set(text + wraps.join(""));
    const tokens = new Map<string, string>();
    let code = 0xe000, masked = parts[0];
    for (let i = 1; i < parts.length; i += 2) {
        while (code <= 0xf8ff && used.has(String.fromCharCode(code))) code++;
        if (code > 0xf8ff) return text;
        const key = String.fromCharCode(code++);
        let token = parts[i], end = "";
        // A bare URL runs to the next space, including any closing wrapper.
        if (/^https?:\/\//i.test(token)) {
            const close = wraps.find(w => token.endsWith(w) && masked.includes(w));
            if (close) {
                token = token.slice(0, -close.length);
                end = close;
            }
        }
        tokens.set(key, token);
        masked += key + end + parts[i + 1];
    }
    return formatPlain(masked, s).replace(/[\ue000-\uf8ff]/g, c => tokens.get(c) ?? c);
}

function formatPlain(text: string, s: Record<string, any>): string {
    for (let i = 0; i < text.length; i++) {
        if (text[i] === "`") {
            const next = text.indexOf("`", i + 1);
            if (next !== -1) i = next;
        } else if (text[i] === "@") {
            const match = /^@[^@#\n]{2,32}#\d{4}(?!\d)/.exec(text.substring(i));   // a name with its number: @name#1234
            if (match) i += match[0].length - 1;
        } else {
            for (const w of wrapperIds) {
                if (!s[w.replace("Wrapper", "Format")]) continue;
                const newText = doFormat(s, text, s[w], i);
                if (text !== newText) {
                    text = newText;
                    i = i - s[w].length * 2;
                }
            }
        }
    }
    return text;
}

// The toolbar stand-in. Wraps the message in `wrapper`, keeping the spaces and line breaks around
// it outside; a message already wrapped in it is unwrapped instead. Empty stays empty.
export function toggleWrap(text: string, wrapper: string): string {
    const m = /^(\s*)([^]*?)(\s*)$/.exec(text)!;
    const [, lead, body, trail] = m;
    if (!body || !wrapper) return text;
    const w = wrapper.length;
    if (body.length >= 2 * w && body.startsWith(wrapper) && body.endsWith(wrapper)) return lead + body.slice(w, -w) + trail;
    return lead + wrapper + body + wrapper + trail;
}

export const activeFormats = (s: Record<string, any> = settings.store) =>
    FORMATS.filter(([id]) => s[id + "Format"] && s[id + "Wrapper"]).map(([id, name]) => ({ id, name, wrapper: String(s[id + "Wrapper"]) }));

const copyToPaste = (text: string) => copyWithToast(text, "Copied to clipboard (paste it into the message box)");

// Writes the wrapped message into the box; where this build can't write it, copies it instead.
export function applyFormat(wrapper: string, channelId = SelectedChannelStore.getShownChannelIds()[0]) {
    if (!accountCertain() || !channelId || channelId !== SelectedChannelStore.getShownChannelIds()[0]) return;
    const draft = DraftStore.getDraft(channelId, DraftType.ChannelMessage) ?? "";
    const next = toggleWrap(draft, wrapper);
    if (next === draft) return;
    const result = (globalThis as any).__native.replaceDraftText?.(draft, next, channelId);
    if (result === null || result) return; // a stale destination must not copy the draft
    copyToPaste(next);
}

export function FormatMenu() {
    const channelId = SelectedChannelStore.getShownChannelIds()[0], login = currentLogin();
    // Where the message box can't be read (Linux for now), a format is copied to paste there.
    const box = hostWorks("composer.text");
    const empty = box && !(DraftStore.getDraft(channelId, DraftType.ChannelMessage) ?? "").trim();
    const apply = (wrapper: string) => box ? applyFormat(wrapper, channelId) : copyToPaste(wrapper + "text" + wrapper);
    const formats = activeFormats();
    return (
        <Menu.Menu navId="vc-better-formatting" onClose={() => { }}>
            {formats.length === 0 ? <Menu.MenuItem id="vc-bf-none" label="No formats are active" disabled action={() => { }} /> : null}
            {formats.map(f => (
                <Menu.MenuItem key={f.id} id={"vc-bf-" + f.id} label={`${f.name}   ${f.wrapper}text${f.wrapper}`} disabled={empty} freshNavAction action={() => { if (login === currentLogin()) apply(f.wrapper); }} />
            ))}
        </Menu.Menu>
    );
}

const FormatIcon = ({ height = 20, width = 20 }: { height?: number; width?: number; }) => (
    <svg width={width} height={height} viewBox="0 0 24 24" color="var(--interactive-normal, #b5bac1)">
        <path fill="currentColor" d="M5 4h14v3h-2V6h-4v12h2v2H9v-2h2V6H7v1H5V4Z" />
    </svg>
);

const FormatButton: ChatBarButtonFactory = ({ isMainChat }) => {
    // The menu is all it has: where Cinder can't open one, there is no button.
    if (!isMainChat || !hostWorks("menu.element")) return null;
    return (
        <ChatBarButton tooltip="Format message" onClick={(e: any) => ContextMenuApi.openContextMenu(e, () => <FormatMenu />)}>
            <FormatIcon />
        </ChatBarButton>
    );
};

export default definePlugin({
    name: "BetterFormatting",
    description: "Text formats by wrappers when sending: ^^superscript^^, %%smallcaps%%, ##fullwidth##, &&upside down&&, ==varied caps== and more",
    authors: [{ name: "Zerebos", id: 249746236008169473n }],
    uses: ["composer.text", "menu.element"],   // the button; formatting on send works without
    privacy: [],
    security: [],
    settings,
    chatBarButton: { icon: FormatIcon, render: FormatButton },
    onBeforeMessageSend(_channelId: string, msg: { content: string; }) {
        msg.content = format(msg.content);
    },
});
