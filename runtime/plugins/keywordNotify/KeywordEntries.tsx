/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated, camila314, and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Adapted for Cinder on 2026-12-22 from https://github.com/Equicord/Equicord/blob/4e5130f1115b5b33e135661d0795100fb3fe3418/src/equicordplugins/keywordNotify/components/KeywordEntries.tsx
// (one field for each list of ids, instead of a field for each id).

import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Flex } from "@components/Flex";
import { FormSwitch } from "@components/FormSwitch";
import { Paragraph } from "@components/Paragraph";
import { useForceUpdater } from "@utils/react";
import { TextInput, useEffect, useState } from "@webpack/common";
import { clickRevision } from "cinder/ui";

import { applyEntries, getEntries, type KeywordEntry, ListType, loadEntries, newEntry, patternOf, saveEntries } from "./index";

const parseIds = (text: string) => text.split(/[\s,]+/).filter(Boolean);

// Edits replace the entry object. Carry its row number across edits, never into saved settings.
const editedRows = new WeakMap<KeywordEntry, number>();
const rowId = (entry: KeywordEntry) => editedRows.get(entry) ?? clickRevision(entry);

function Entry({ entry, change }: { entry: KeywordEntry; change(part: Partial<KeywordEntry> | null, typed?: boolean): void; }) {
    const row = rowId(entry);
    const id = (name: string) => `keywordnotify-row-${row}-${name}`;
    const action = row * 4;
    return (
        <Card defaultPadding>
            <Flex flexDirection="column" gap={8}>
                <TextInput id={id("regex")} value={entry.regex} placeholder="example|regex" onChange={(regex: string) => change({ regex }, true)} />
                {entry.regex && !patternOf(entry) && (
                    <Paragraph style={{ color: "var(--text-danger, #f23f43)" }}>This is not a valid regular expression, so it matches nothing.</Paragraph>
                )}
                <FormSwitch data-click-revision={action} title="Ignore Case" value={entry.ignoreCase} hideBorder onChange={(ignoreCase: boolean) => change({ ignoreCase })} />
                <FormSwitch data-click-revision={action + 1} title="Ignore Bots" value={!!entry.ignoreBots} hideBorder onChange={(ignoreBots: boolean) => change({ ignoreBots })} />
                <Paragraph>Only in or from (IDs of servers, channels or users; empty: everywhere)</Paragraph>
                <TextInput id={id("whitelist")} defaultValue={entry.whitelist.join(", ")} placeholder="ID, ID" onChange={(v: string) => change({ whitelist: parseIds(v) }, true)} />
                <Paragraph>Never in or from</Paragraph>
                <TextInput id={id("blacklist")} defaultValue={entry.blacklist.join(", ")} placeholder="ID, ID" onChange={(v: string) => change({ blacklist: parseIds(v) }, true)} />
                {entry.whitelist.length > 0 && entry.blacklist.length > 0 && (
                    <FormSwitch data-click-revision={action + 2} title="When both fit, notify" value={entry.listPriority === ListType.Whitelist} hideBorder
                        onChange={(v: boolean) => change({ listPriority: v ? ListType.Whitelist : ListType.BlackList })} />
                )}
                <Flex><Button data-click-once data-click-revision={action + 3} variant="dangerSecondary" size="small" onClick={() => change(null)}>Delete</Button></Flex>
            </Flex>
        </Card>
    );
}

export function KeywordEntries() {
    const update = useForceUpdater();
    const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
    // While the plugin is off nothing has read the saved keywords yet. Closed: what was typed counts at once.
    useEffect(() => {
        loadEntries().then(ok => setStatus(ok ? "ready" : "failed"));
        return applyEntries;
    }, []);
    if (status === "loading") return <Paragraph>Loading your keywords...</Paragraph>;
    if (status === "failed") return <Paragraph>Couldn't read your keywords. Reopen these settings to try again.</Paragraph>;

    const entries = getEntries();
    // What each row stands for. Two changes can come before the next draw, so they go by the entry and not by its place.
    const rows = [...entries];
    const change = (i: number, part: Partial<KeywordEntry> | null, typed?: boolean) => {
        const old = rows[i], list = getEntries();
        if (!list.includes(old)) return;
        if (part) {
            rows[i] = { ...old, ...part };
            editedRows.set(rows[i], rowId(old));
        }
        saveEntries(part ? list.map(e => e === old ? rows[i] : e) : list.filter(e => e !== old), typed);
        update();
    };

    return (
        <Flex flexDirection="column" gap={8}>
            <Paragraph>Each keyword is a regular expression. One that takes too long on a message is cut off, and that message then doesn't notify you.</Paragraph>
            {entries.map((entry, i) => <Entry key={rowId(entry)} entry={entry} change={(part, typed) => change(i, part, typed)} />)}
            <Flex><Button size="small" onClick={() => { saveEntries([...getEntries(), newEntry()]); update(); }}>Add Keyword Entry</Button></Flex>
        </Flex>
    );
}
