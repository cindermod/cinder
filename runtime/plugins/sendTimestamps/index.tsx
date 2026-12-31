/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's SendTimestamps (Devs.Ven, Devs.Tyler, Devs.Grzesiek11).
 * The text shortcut works as in Vencord: `HH:MM` (with the backticks) in a message you send
 * becomes a Discord timestamp. The chat bar button opens the timestamp picker in a modal, with Copy
 * and Insert as in Vencord. Differences: the date field is a text field (Phoenix has no date picker;
 * it takes "YYYY-MM-DD HH:MM"), with step buttons next to it, and the format previews are drawn by
 * the plugin (en-US style) instead of Discord's markdown parser.
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { definePluginSettings } from "@api/Settings";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import { copyWithToast, insertTextIntoChatInputBox } from "@utils/discord";
import { closeModal, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, useRef, useState } from "@webpack/common";
import { onAccountsChange } from "cinder/accounts";
import { accountCertain, currentLogin, shownChannelId } from "cinder/stores";

const settings = definePluginSettings({
    replaceMessageContents: {
        description: "Replace timestamps in message contents",
        type: OptionType.BOOLEAN,
        default: true,
    },
    examples: {
        type: OptionType.COMPONENT,
        component: () => <Examples />,
    },
});

function parseTime(time: string) {
    const cleanTime = time.slice(1, -1).replace(/(\d)(AM|PM)$/i, "$1 $2");

    const date = new Date(`${new Date().toDateString()} ${cleanTime}`);
    if (Number.isNaN(date.getTime())) return time;

    // tomorrow can be 23 or 25 hours away across dst changes
    if (Date.now() > date.getTime()) date.setDate(date.getDate() + 1);

    return `<t:${Math.round(date.getTime() / 1000)}:t>`;
}

const Formats = ["R", "t", "T", "d", "s", "S", "D", "f", "F"] as const;
type Format = typeof Formats[number];

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pad = (n: number) => String(n).padStart(2, "0");

function clock(d: Date, seconds: boolean) {
    const h = d.getHours() % 12 || 12;
    return `${h}:${pad(d.getMinutes())}${seconds ? ":" + pad(d.getSeconds()) : ""} ${d.getHours() < 12 ? "AM" : "PM"}`;
}
// moment's add(n, "months"): the day of month is clamped to the target month's length.
function addMonths(d: Date, n: number) {
    const m = d.getMonth() + n, y = d.getFullYear() + Math.floor(m / 12), mm = (m % 12 + 12) % 12;
    const r = new Date(+d);
    r.setFullYear(y, mm, Math.min(d.getDate(), new Date(y, mm + 1, 0).getDate()));
    return r;
}
// moment's fromNow() with the thresholds Discord sets for <t:x:R> (s 60, ss -1, m 60). Like moment it
// counts whole calendar months between the two dates, then the milliseconds left over. Now is rounded to a second as the
// chosen time is. Within a minute keep the label stable to avoid a full redraw every second.
function relative(time: number) {
    const to = new Date(time * 1000), now = new Date(Math.round(Date.now() / 1000) * 1000), future = +to > +now;
    const [a, b] = future ? [now, to] : [to, now];
    let months = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth();
    if (+addMonths(a, months) > +b) months--;
    const ms = +b - +addMonths(a, months);
    const r = Math.round, days = r(months * 146097 / 4800);
    const sec = r(days * 86400 + ms / 1000), min = r(days * 1440 + ms / 6e4), hr = r(days * 24 + ms / 36e5), d = r(days + ms / 864e5);
    const mo = r(months + ms / 864e5 * 4800 / 146097), yr = r((months + ms / 864e5 * 4800 / 146097) / 12);
    const text =
        sec < 60 ? "less than a minute" :
        min <= 1 ? "a minute" : min < 60 ? `${min} minutes` :
        hr <= 1 ? "an hour" : hr < 22 ? `${hr} hours` :
        d <= 1 ? "a day" : d < 26 ? `${d} days` :
        mo <= 1 ? "a month" : mo < 11 ? `${mo} months` :
        yr <= 1 ? "a year" : `${yr} years`;
    return future ? `in ${text}` : `${text} ago`;
}
// What Discord shows for <t:time:format>: moment's en-US formats (t LT, T LTS, d L, D LL, f LLL, F LLLL, s "L LT", S "L LTS").
function preview(time: number, format: Format) {
    const d = new Date(time * 1000);
    const L = `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
    const LL = `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
    switch (format) {
        case "R": return relative(time);
        case "t": return clock(d, false);
        case "T": return clock(d, true);
        case "d": return L;
        case "s": return `${L} ${clock(d, false)}`;
        case "S": return `${L} ${clock(d, true)}`;
        case "D": return LL;
        case "f": return `${LL} ${clock(d, false)}`;
        case "F": return `${DAYS[d.getDay()]}, ${LL} ${clock(d, false)}`;
    }
}

const formatTimestamp = (time: number, format: Format) => `<t:${time}${format && `:${format}`}>`;

// "2026-12-24 18:30", "2026-12-24T18:30" (what datetime-local gives), or anything Date parses.
function parseInput(text: string) {
    const m = text.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    // Date normalizes February 30 even with a zone. Check the calendar
    // separately so an offset crossing midnight still works.
    const iso = !m && text.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ Tt]/);
    if (iso) {
        const day = new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3]));
        if (day.getUTCMonth() !== +iso[2] - 1 || day.getUTCDate() !== +iso[3]) return undefined;
    }
    const d = m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)) : new Date(text);
    if (!m && /^[\d T:-]+$/.test(text.trim())) return undefined;
    if (m && (d.getFullYear() !== +m[1] || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]
        || d.getHours() !== +(m[4] ?? 0) || d.getMinutes() !== +(m[5] ?? 0) || d.getSeconds() !== +(m[6] ?? 0))) return undefined;
    return Number.isNaN(d.getTime()) ? undefined : Math.round(d.getTime() / 1000);
}

function Button({ label, primary, onClick, width }: { label: string; primary?: boolean; onClick(): void; width?: number; }) {
    return (
        <div onClick={onClick} style={{
            background: primary ? "var(--control-primary-background-default, #5865f2)" : "var(--control-secondary-background-default, #4e5058)",
            color: primary ? "var(--control-primary-text-default, #ffffff)" : "var(--control-secondary-text-default, #ffffff)", padding: "6px 12px", borderRadius: 4, textAlign: "center",
            ...(width ? { width } : {}),
        }}>
            {label}
        </div>
    );
}

function Stepper({ label, step, setTime }: { label: string; step: number | "day"; setTime(f: (t: number) => number): void; }) {
    const move = (direction: number) => () => setTime(t => {
        if (step !== "day") return t + direction * step;
        // The same local time tomorrow can be 23 or 25 hours away.
        const d = new Date(t * 1000);
        d.setDate(d.getDate() + direction);
        return d.getTime() / 1000;
    });
    return (
        <div style={{ display: "flex", flexDirection: "row", gap: 6 }}>
            <Button label="-" onClick={move(-1)} />
            <div style={{ padding: "6px 4px", width: 64, textAlign: "center" }}>{label}</div>
            <Button label="+" onClick={move(1)} />
        </div>
    );
}

let picker: { key: string; } | undefined;
let unsubscribe: (() => void) | undefined;

function dismiss() {
    const old = picker;
    picker = undefined;
    if (old) closeModal(old.key);
}

function PickerModal({ current, ...props }: { current(): boolean; onClose(): void; transitionState: number; }) {
    const [value, setValue] = useState<string>("");
    const [time, setTime] = useState(() => Math.round(Date.now() / 1000));
    const [format, setFormat] = useState<Format>("f");
    const formatted = formatTimestamp(time, format);
    // A native click can arrive before the next render. Keep the latest input
    // alongside the displayed preview so Copy and Insert never use an older date.
    const chosen = useRef<number | undefined>(time);
    const chosenFormat = useRef(format);
    const selectFormat = (m: Format) => {
        chosenFormat.current = m;
        setFormat(m);
    };
    const choose = (t: number) => {
        chosen.current = t;
        setValue("");
        setTime(t);
    };
    const step = (move: (t: number) => number) => choose(move(chosen.current ?? time));
    const valid = !value.trim() || parseInput(value) !== undefined;
    const ago = preview(time, "R");
    // The long formats get rows of their own (text in a button does not wrap).
    const rows: [Format[], number | undefined][] = [[["R", "t", "T"], 176], [["d", "s"], 272], [["S", "D"], 272], [["f"], undefined], [["F"], undefined]];

    return (
        <ModalRoot {...props} size={ModalSize.MEDIUM}>
            <ModalHeader>
                <div style={{ width: "100%", fontSize: 20, fontWeight: 700 }}>Timestamp Picker</div>
                <div style={{ color: "var(--interactive-normal, #b5bac1)", padding: 4, flexShrink: 0 }} onClick={() => props.onClose()}>✕</div>
            </ModalHeader>
            <ModalContent>
                <input
                    type="datetime-local"
                    placeholder="YYYY-MM-DD HH:MM"
                    value={value}
                    onChange={e => {
                        setValue(e.currentTarget.value);
                        const t = parseInput(e.currentTarget.value);
                        chosen.current = e.currentTarget.value.trim() ? t : time;
                        if (t !== undefined) setTime(t);
                    }}
                />
                <span style={{ fontSize: 16, fontWeight: 600 }}>{valid ? preview(time, "F") : "Enter a valid date and time."}</span>
                <div style={{ display: "flex", flexDirection: "row", gap: 12 }}>
                    <Stepper label="day" step="day" setTime={step} />
                    <Stepper label="hour" step={3600} setTime={step} />
                </div>
                <div style={{ display: "flex", flexDirection: "row", gap: 12 }}>
                    <Stepper label="15 min" step={900} setTime={step} />
                    <Stepper label="1 min" step={60} setTime={step} />
                </div>
                <div style={{ display: "flex", flexDirection: "row" }}>
                    <Button label="Now" onClick={() => choose(Math.round(Date.now() / 1000))} />
                </div>
                <span style={{ color: "var(--header-secondary, #b5bac1)", fontSize: 12, fontWeight: 700, marginTop: 8 }}>FORMAT</span>
                {rows.map(([row, width]) => (
                    <div style={{ display: "flex", flexDirection: "row", gap: 8 }}>
                        {row.map(m => <Button label={m === "R" ? ago : preview(time, m)} primary={format === m} width={width} onClick={() => selectFormat(m)} />)}
                    </div>
                ))}
                <span style={{ marginTop: 8 }}>Raw Markdown: <code style={{ background: "var(--background-code, #1e1f22)", padding: "2px 4px" }}>{valid ? formatted : ""}</code></span>
            </ModalContent>
            <ModalFooter>
                <Button label="Copy" onClick={() => { if (current() && chosen.current !== undefined) copyWithToast(formatTimestamp(chosen.current, chosenFormat.current)); }} />
                <Button label="Insert" primary onClick={() => {
                    if (!current() || chosen.current === undefined) return;
                    picker = undefined;
                    insertTextIntoChatInputBox(formatTimestamp(chosen.current, chosenFormat.current) + " ");
                    props.onClose();
                }} />
            </ModalFooter>
        </ModalRoot>
    );
}

// Vencord's settingsAboutComponent.
const Examples = () => (
    <Flex flexDirection="column" gap={8}>
        <Paragraph>To quickly send time only timestamps, include timestamps formatted as `HH:MM` (including the backticks!) in your message.</Paragraph>
        <Paragraph>See below for examples. If you need anything more specific, use the Date button in the chat bar!</Paragraph>
        <Heading>Examples</Heading>
        {["12:00", "3:51", "17:59", "24:00", "12:00 AM", "0:13PM"].map(s => {
            const sample = `\`${s}\``, stamp = /^<t:(\d+):t>$/.exec(parseTime(sample));
            return <Paragraph key={s}>{`${sample} → ${stamp ? clock(new Date(Number(stamp[1]) * 1000), false) : "stays as it is"}`}</Paragraph>;
        })}
    </Flex>
);

const SendTimestampIcon = ({ height = 20, width = 20 }: { height?: number; width?: number; }) => (
    <svg aria-hidden="true" role="img" width={width} height={height} viewBox="0 0 24 24" style={{ scale: "1.2" }} color="var(--interactive-normal, #b5bac1)">
        <g fill="none" fillRule="evenodd">
            <path fill="currentColor" d="M19 3h-1V1h-2v2H8V1H6v2H5c-1.11 0-1.99.9-1.99 2L3 19a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V8h14v11zM7 10h5v5H7v-5z" />
            <rect width="24" height="24" />
        </g>
    </svg>
);

const SendTimestampButton: ChatBarButtonFactory = ({ isAnyChat, channel }) => {
    if (!isAnyChat || !channel) return null;
    const login = currentLogin(), id = channel.id;
    const here = () => accountCertain() && currentLogin() === login && shownChannelId() === id && !!ChannelStore.getChannel(id);

    return (
        <ChatBarButton
            tooltip="Insert Timestamp"
            onClick={() => {
                if (!here()) return;
                dismiss();
                const opened = picker = { key: "" };
                const current = () => picker === opened && here();
                opened.key = openModal(props => <PickerModal {...props} current={current} />, {
                    onCloseCallback: () => { if (picker === opened) picker = undefined; },
                });
            }}
            buttonProps={{ "aria-haspopup": "dialog" }}
        >
            <SendTimestampIcon />
        </ChatBarButton>
    );
};

export default definePlugin({
    name: "SendTimestamps",
    description: "Send timestamps easily via chat box button & text shortcuts. The settings show examples.",
    tags: ["Chat", "Commands"],
    authors: [Devs.Ven, Devs.Tyler, Devs.Grzesiek11],
    uses: ["composer.text"],   // else its button copies the timestamp
    privacy: [],
    security: [],
    settings,

    start() {
        unsubscribe = onAccountsChange(() => { if (!accountCertain()) dismiss(); });
    },
    stop() {
        unsubscribe?.();
        unsubscribe = undefined;
        dismiss();
    },
    flux: {
        READY: dismiss,
        RESUMED: dismiss,
        CHANNEL_SELECT: dismiss,
        LOGOUT: dismiss,
    },

    chatBarButton: {
        icon: SendTimestampIcon,
        render: SendTimestampButton
    },

    onBeforeMessageSend(_, msg) {
        if (settings.store.replaceMessageContents) {
            msg.content = msg.content.replace(/`\d{1,2}:\d{2} ?(?:AM|PM)?`/gi, parseTime);
        }
    },
});
