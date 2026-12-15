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
import { Devs } from "@utils/constants";
import { copyWithToast, insertTextIntoChatInputBox } from "@utils/discord";
import { ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { useState } from "@webpack/common";

const settings = definePluginSettings({
    replaceMessageContents: {
        description: "Replace timestamps in message contents",
        type: OptionType.BOOLEAN,
        default: true,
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
function relative(time: number) {
    const diff = time - Date.now() / 1000, abs = Math.abs(diff);
    const units: [number, string][] = [[31536000, "year"], [2592000, "month"], [86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]];
    const [size, name] = units.find(([s]) => abs >= s) ?? [1, "second"];
    const n = Math.round(abs / size);
    const text = `${n} ${name}${n === 1 ? "" : "s"}`;
    return diff >= 0 ? `in ${text}` : `${text} ago`;
}
// What Discord shows for <t:time:format> (en-US).
function preview(time: number, format: Format) {
    const d = new Date(time * 1000);
    const short = `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
    const long = `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
    switch (format) {
        case "R": return relative(time);
        case "t": return clock(d, false);
        case "T": return clock(d, true);
        case "d": return short;
        case "s": return `${short}, ${clock(d, false)}`;
        case "S": return `${short}, ${clock(d, true)}`;
        case "D": return long;
        case "f": return `${long} at ${clock(d, false)}`;
        case "F": return `${DAYS[d.getDay()]}, ${long} at ${clock(d, false)}`;
    }
}

const formatTimestamp = (time: number, format: Format) => `<t:${time}${format && `:${format}`}>`;

// "2026-12-24 18:30", "2026-12-24T18:30" (what datetime-local gives), or anything Date parses.
function parseInput(text: string) {
    const m = text.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    const d = m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)) : new Date(text);
    return Number.isNaN(d.getTime()) ? undefined : Math.round(d.getTime() / 1000);
}

function Button({ label, primary, onClick, width }: { label: string; primary?: boolean; onClick(): void; width?: number; }) {
    return (
        <div onClick={onClick} style={{
            background: primary ? "#5865f2" : "#4e5058", color: "#ffffff", padding: "6px 12px", borderRadius: 4,
            ...(width ? { width } : {}),
        }}>
            {label}
        </div>
    );
}

function Stepper({ label, step, setTime }: { label: string; step: number; setTime(f: (t: number) => number): void; }) {
    const move = (n: number) => () => setTime(t => t + n);
    return (
        <div style={{ display: "flex", flexDirection: "row", gap: 6 }}>
            <Button label="-" onClick={move(-step)} />
            <div style={{ padding: "6px 4px", width: 64, textAlign: "center" }}>{label}</div>
            <Button label="+" onClick={move(step)} />
        </div>
    );
}

function PickerModal(props: { onClose(): void; transitionState: number; }) {
    const [value, setValue] = useState<string>("");
    const [time, setTime] = useState(() => Math.round(Date.now() / 1000));
    const [format, setFormat] = useState<Format>("f");
    const formatted = formatTimestamp(time, format);
    // The long formats get rows of their own (text in a button does not wrap).
    const rows: [Format[], number | undefined][] = [[["R", "t", "T"], 176], [["d", "s", "S"], 176], [["D", "f"], 272], [["F"], undefined]];

    return (
        <ModalRoot {...props} size={ModalSize.MEDIUM}>
            <ModalHeader>
                <span style={{ fontSize: 20, fontWeight: 700 }}>Timestamp Picker</span>
            </ModalHeader>
            <ModalContent>
                <input
                    type="datetime-local"
                    placeholder="YYYY-MM-DD HH:MM"
                    value={value}
                    onChange={e => {
                        setValue(e.currentTarget.value);
                        const t = parseInput(e.currentTarget.value);
                        if (t !== undefined) setTime(t);
                    }}
                />
                <span style={{ fontSize: 16, fontWeight: 600 }}>{preview(time, "F")}</span>
                <div style={{ display: "flex", flexDirection: "row", gap: 12 }}>
                    <Stepper label="day" step={86400} setTime={setTime} />
                    <Stepper label="hour" step={3600} setTime={setTime} />
                </div>
                <div style={{ display: "flex", flexDirection: "row", gap: 12 }}>
                    <Stepper label="15 min" step={900} setTime={setTime} />
                    <Stepper label="1 min" step={60} setTime={setTime} />
                </div>
                <div style={{ display: "flex", flexDirection: "row" }}>
                    <Button label="Now" onClick={() => { setValue(""); setTime(Math.round(Date.now() / 1000)); }} />
                </div>
                <span style={{ color: "#b5bac1", fontSize: 12, fontWeight: 700, marginTop: 8 }}>FORMAT</span>
                {rows.map(([row, width]) => (
                    <div style={{ display: "flex", flexDirection: "row", gap: 8 }}>
                        {row.map(m => <Button label={preview(time, m)} primary={format === m} width={width} onClick={() => setFormat(m)} />)}
                    </div>
                ))}
                <span style={{ marginTop: 8 }}>Raw Markdown: <code style={{ background: "#1e1f22", padding: "2px 4px" }}>{formatted}</code></span>
            </ModalContent>
            <ModalFooter>
                <Button label="Copy" onClick={() => copyWithToast(formatted)} />
                <Button label="Insert" primary onClick={() => {
                    insertTextIntoChatInputBox(formatted + " ");
                    props.onClose();
                }} />
            </ModalFooter>
        </ModalRoot>
    );
}

const SendTimestampIcon = ({ height = 20, width = 20 }: { height?: number; width?: number; }) => (
    <svg aria-hidden="true" role="img" width={width} height={height} viewBox="0 0 24 24" style={{ scale: "1.2" }} color="#b5bac1">
        <g fill="none" fillRule="evenodd">
            <path fill="currentColor" d="M19 3h-1V1h-2v2H8V1H6v2H5c-1.11 0-1.99.9-1.99 2L3 19a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V8h14v11zM7 10h5v5H7v-5z" />
            <rect width="24" height="24" />
        </g>
    </svg>
);

const SendTimestampButton: ChatBarButtonFactory = ({ isAnyChat }) => {
    if (!isAnyChat) return null;

    return (
        <ChatBarButton
            tooltip="Insert Timestamp"
            onClick={() => openModal(props => <PickerModal {...props} />)}
            buttonProps={{ "aria-haspopup": "dialog" }}
        >
            <SendTimestampIcon />
        </ChatBarButton>
    );
};

export default definePlugin({
    name: "SendTimestamps",
    description: "Send timestamps easily via chat box button & text shortcuts. Read the extended description!",
    tags: ["Chat", "Commands"],
    authors: [Devs.Ven, Devs.Tyler, Devs.Grzesiek11],
    settings,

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
