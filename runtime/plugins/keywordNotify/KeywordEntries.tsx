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

import { applyEntries, getEntries, type KeywordEntry, ListType, loadEntries, newEntry, patternOf, saveEntries } from "./index";

const parseIds = (text: string) => text.split(/[\s,]+/).filter(Boolean);

function Entry({ entry, index, change }: { entry: KeywordEntry; index: number; change(part: Partial<KeywordEntry> | null, typed?: boolean): void; }) {
    const id = (name: string) => `keywordnotify-${index}-${name}`;
    return (
        <Card defaultPadding>
            <Flex flexDirection="column" gap={8}>
                <TextInput id={id("regex")} value={entry.regex} placeholder="example|regex" onChange={(regex: string) => change({ regex }, true)} />
                {entry.regex && !patternOf(entry) && (
                    <Paragraph style={{ color: "var(--text-danger, #f23f43)" }}>This is not a valid regular expression, so it matches nothing.</Paragraph>
                )}
                <FormSwitch title="Ignore Case" value={entry.ignoreCase} hideBorder onChange={(ignoreCase: boolean) => change({ ignoreCase })} />
                <FormSwitch title="Ignore Bots" value={!!entry.ignoreBots} hideBorder onChange={(ignoreBots: boolean) => change({ ignoreBots })} />
                <Paragraph>Only in or from (IDs of servers, channels or users; empty: everywhere)</Paragraph>
                <TextInput id={id("whitelist")} defaultValue={entry.whitelist.join(", ")} placeholder="ID, ID" onChange={(v: string) => change({ whitelist: parseIds(v) }, true)} />
                <Paragraph>Never in or from</Paragraph>
                <TextInput id={id("blacklist")} defaultValue={entry.blacklist.join(", ")} placeholder="ID, ID" onChange={(v: string) => change({ blacklist: parseIds(v) }, true)} />
                {entry.whitelist.length > 0 && entry.blacklist.length > 0 && (
                    <FormSwitch title="When both fit, notify" value={entry.listPriority === ListType.Whitelist} hideBorder
                        onChange={(v: boolean) => change({ listPriority: v ? ListType.Whitelist : ListType.BlackList })} />
                )}
                <Flex><Button variant="dangerSecondary" size="small" onClick={() => change(null)}>Delete</Button></Flex>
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
        if (part) rows[i] = { ...old, ...part };
        saveEntries(part ? list.map(e => e === old ? rows[i] : e) : list.filter(e => e !== old), typed);
        update();
    };

    return (
        <Flex flexDirection="column" gap={8}>
            <Paragraph>Each keyword is a regular expression. One that takes too long on a message is cut off, and that message then doesn't notify you.</Paragraph>
            {entries.map((entry, i) => <Entry key={i} entry={entry} index={i} change={(part, typed) => change(i, part, typed)} />)}
            <Flex><Button size="small" onClick={() => { saveEntries([...getEntries(), newEntry()]); update(); }}>Add Keyword Entry</Button></Flex>
        </Flex>
    );
}
