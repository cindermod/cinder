/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's TextReplace (Devs.AutumnVN, Devs.TheKodeToad).
 * Rules are stored as Vencord stores them (stringRules / regexRules: arrays of
 * { name, find, replace, onlyIfIncludes, id }), so a Vencord settings import keeps them, and
 * applyRules is Vencord's. The editor is Vencord's, with what Phoenix can't do changed:
 * - a rule's fields are saved as you type (Phoenix's text fields have no blur event), so a rule
 *   is only removed with Delete Rule, not when all its fields are emptied
 * - rules are moved with Move Up / Move Down instead of dragging
 * Earlier Cinder versions kept the rules as text ("find => replace [if: text]" per line): that
 * text is turned into rules once and kept, unused, as stringRulesText / regexRulesText.
 */

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { Paragraph } from "@components/Paragraph";
import { Span } from "@components/Span";
import { TooltipContainer } from "@components/TooltipContainer";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { TextInput, useState } from "@webpack/common";
import { clickRevision } from "cinder/ui";

interface Rule {
    name?: string;
    find: string;
    replace: string;
    onlyIfIncludes: string;
    id: string;
}

type RuleKey = "stringRules" | "regexRules";

function randomId() {
    const c = (globalThis as any).crypto;
    if (c?.randomUUID) return c.randomUUID();
    const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${"89ab"[Math.floor(Math.random() * 4)]}${hex.slice(17, 20)}-${hex.slice(20)}`;
}

const makeEmptyRule: () => Rule = () => ({
    name: "",
    find: "",
    replace: "",
    onlyIfIncludes: "",
    id: randomId()
});

const makeEmptyRuleArray = () => [makeEmptyRule()];

const settings = definePluginSettings({
    replace: {
        type: OptionType.COMPONENT,
        component: () => (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <TextReplaceTesting />
                <TextReplace
                    title="Simple Replacements"
                    description="Simple find and replace rules. For example, find 'brb' and replace it with 'be right back'"
                    ruleKey="stringRules"
                />
                <TextReplace
                    title="Regex Replacements"
                    description="More powerful replacements using Regular Expressions. This section is for advanced users. If you don't understand it, just ignore it"
                    ruleKey="regexRules"
                    isRegex
                />
            </div>
        )
    },
    stringRules: {
        type: OptionType.CUSTOM,
        default: makeEmptyRuleArray(),
        description: "Rules for replacing text using string matching."
    },
    regexRules: {
        type: OptionType.CUSTOM,
        default: makeEmptyRuleArray(),
        description: "Rules for replacing text using regular expressions."
    }
});

// The old text format: one rule per line (or " ;; "), "find => replace", optionally " if: text".
export function parseRuleText(text: string): Rule[] {
    const out: Rule[] = [];
    for (const raw of text.split(/\n| ;; /)) {
        const line = raw.trim();
        const arrow = line.indexOf(" => ");
        if (!line || arrow < 0) continue;
        let replace = line.slice(arrow + 4), onlyIfIncludes = "";
        const cond = replace.lastIndexOf(" if: ");
        if (cond >= 0) { onlyIfIncludes = replace.slice(cond + 5); replace = replace.slice(0, cond); }
        out.push({ name: "", find: line.slice(0, arrow), replace, onlyIfIncludes, id: randomId() });
    }
    return out;
}

// Turns old text rules into Vencord's arrays. Only a string value is migrated, and the value is an
// array afterwards, so running it again changes nothing.
export function migrateRules() {
    const store = settings.store as any;
    for (const key of ["stringRules", "regexRules"] as RuleKey[]) {
        const value = store[key];
        if (typeof value !== "string") continue;
        if (value.trim()) store[`${key}Text`] = value;
        const rules = parseRuleText(value);
        store[key] = rules.length ? rules : makeEmptyRuleArray();
    }
}

function getRules(key: RuleKey): Rule[] {
    let rules = settings.store[key] as any;
    if (typeof rules === "string") { migrateRules(); rules = settings.store[key]; }
    return Array.isArray(rules) ? rules : [];
}

// A settings import can replace both lists while the editor is already open. Keep unreadable
// entries in their original positions. Missing names and conditions were valid in older versions.
function readableRule(rule: Rule) {
    return rule != null && typeof rule.find === "string" && typeof rule.replace === "string"
        && (rule.name == null || typeof rule.name === "string")
        && (rule.onlyIfIncludes == null || typeof rule.onlyIfIncludes === "string");
}

// The two lists share input ids and open sections. The first occurrence keeps its id.
// Repair a list in one write and return the stored array so subsequent edits still save.
function editorRules(key: RuleKey): Rule[] {
    const rules = getRules(key);
    const used = new Set<string>();
    if (key === "regexRules") {
        for (const rule of getRules("stringRules")) if (readableRule(rule)) used.add(rule.id);
    }
    let fixed: Rule[] | undefined;
    for (let i = 0; i < rules.length; i++) {
        const rule = rules[i];
        if (!readableRule(rule)) continue;
        let { id } = rule;
        if (typeof id !== "string" || !id.trim() || used.has(id)) {
            do { id = randomId(); } while (used.has(id));
            fixed ??= rules.slice();
            fixed[i] = { ...rule, id };
        }
        used.add(id);
    }
    if (!fixed) return rules;
    settings.store[key] = fixed;
    return getRules(key);
}

function stringToRegex(str: string) {
    const match = str.match(/^(\/)?(.+?)(?:\/([gimsuyv]*))?$/); // Regex to match regex
    return match
        ? new RegExp(
            match[2], // Pattern
            match[3]
                ?.split("") // Remove duplicate flags
                .filter((char, pos, flagArr) => flagArr.indexOf(char) === pos)
                .join("")
            ?? "g"
        )
        : new RegExp(str); // Not a regex, return string
}

function renderFindError(find: string) {
    try {
        stringToRegex(find);
        return null;
    } catch (e) {
        return (
            <span style={{ color: "var(--text-feedback-critical, #f23f43)" }}>
                {String(e)}
            </span>
        );
    }
}

function TextRow({ id, label, description, value, onChange }: { id: string; label: string; description: string; value: string; onChange(value: string): void; }) {
    return (
        <Flex alignItems="center" gap={16}>
            <div style={{ width: 120, flexShrink: 0 }}>
                <TooltipContainer text={description}>
                    <Span weight="medium" size="md">{label}</Span>
                </TooltipContainer>
            </div>
            <TextInput id={id} placeholder={description} defaultValue={value} onChange={onChange} style={{ width: "100%" }} />
        </Flex>
    );
}

const isEmptyRule = (rule: Rule) => !rule.find;

function matchesRuleSearch(rule: Rule, query: string) {
    if (!query) return true;

    const normalizedQuery = query.trim().toLowerCase();
    return [rule.name ?? "", rule.find, rule.replace, rule.onlyIfIncludes ?? ""]
        .some(value => value.toLowerCase().includes(normalizedQuery));
}

function ruleTitle(rule: Rule, index: number) {
    return rule.name
        ? rule.name
        : isEmptyRule(rule)
            ? `Empty Rule ${index + 1}`
            : `Rule ${index + 1} - ${rule.find}`;
}

const openRules = new Set<string>();

// Vencord's ExpandableSection: a header that opens the rule's fields.
function RuleSection({ rule, index, count, isRegex, ruleKey, canMove }: { rule: Rule; index: number; count: number; isRegex: boolean; ruleKey: RuleKey; canMove: boolean; }) {
    // Open sections by rule id, as Vencord keys them: the open one stays open when rules move.
    const [, redraw] = useState(0);
    const open = openRules.has(rule.id);
    const setOpen = (value: boolean) => {
        if (value) openRules.add(rule.id); else openRules.delete(rule.id);
        redraw(n => n + 1);
    };

    // After filtering, a Move button can even be in the old Delete position.
    const action = clickRevision(rule) * 4;
    function position(rules: Rule[]) {
        return rules[index]?.id === rule.id ? index : rules.findIndex(item => item?.id === rule.id);
    }

    function onChange(value: string, key: keyof Rule) {
        const rules = getRules(ruleKey);
        const at = position(rules);
        if (at >= 0) rules[at][key] = value;
    }

    // Two clicks may arrive before the list is drawn again. A removed row stays gone,
    // but a click on a second row still belongs to that row even if it has moved.
    function changeOrder(by: -1 | 0 | 1) {
        const rules = getRules(ruleKey);
        const at = position(rules);
        if (at < 0 || at + by < 0 || at + by >= rules.length) return;
        const next = rules.slice();
        const [moved] = next.splice(at, 1);
        if (by) next.splice(at + by, 0, moved);
        else openRules.delete(rule.id);
        settings.store[ruleKey] = next;
    }

    return (
        <div style={{ background: "var(--background-secondary, #2b2d31)", borderRadius: 8 }}>
            <Flex alignItems="center" justifyContent="space-between" style={{ padding: 12 }} data-click-revision={action} onClick={() => setOpen(!open)}>
                <Paragraph weight="medium" size="md">{ruleTitle(rule, index)}</Paragraph>
                <Span>{open ? "▴" : "▾"}</Span>
            </Flex>
            {open && (
                <Flex flexDirection="column" gap={4} style={{ padding: "0 12px 12px 12px" }}>
                    <TextRow
                        id={`tr-${rule.id}-name`}
                        label="Name"
                        description="An optional name to help you identify this rule."
                        value={rule.name ?? ""}
                        onChange={e => onChange(e, "name")}
                    />
                    <TextRow
                        id={`tr-${rule.id}-find`}
                        label="Find"
                        description={isRegex ? "The regex pattern" : "The text to replace"}
                        value={rule.find}
                        onChange={e => onChange(e, "find")}
                    />
                    <TextRow
                        id={`tr-${rule.id}-replace`}
                        label="Replace"
                        description="The text to replace the found text with"
                        value={rule.replace}
                        onChange={e => onChange(e, "replace")}
                    />
                    <TextRow
                        id={`tr-${rule.id}-only`}
                        label="Only if includes"
                        description="Text the message must contain (optional)"
                        value={rule.onlyIfIncludes ?? ""}
                        onChange={e => onChange(e, "onlyIfIncludes")}
                    />
                    {isRegex && renderFindError(rule.find)}
                    {canMove && (
                        <Flex gap={8}>
                            <Button variant="secondary" size="small" disabled={index === 0} data-click-revision={action + 1} onClick={() => changeOrder(-1)}>Move Up</Button>
                            <Button variant="secondary" size="small" disabled={index === count - 1} data-click-revision={action + 2} onClick={() => changeOrder(1)}>Move Down</Button>
                        </Flex>
                    )}
                    <Button
                        variant="dangerPrimary"
                        style={{ width: "100%", textAlign: "center", marginTop: 12, marginBottom: 8 }}
                        data-click-once
                        data-click-revision={action + 3}
                        onClick={() => changeOrder(0)}
                    >
                        Delete Rule
                    </Button>
                </Flex>
            )}
        </div>
    );
}

function TextReplace({ title, description, ruleKey, isRegex = false }: { title: string; description: string; ruleKey: RuleKey; isRegex?: boolean; }) {
    const [searchQuery, setSearchQuery] = useState("");
    const store = editorRules(ruleKey);
    const unreadable = store.some(rule => !readableRule(rule));

    const filteredRules = store.reduce((acc: { rule: Rule; index: number; }[], rule, index) => {
        if (readableRule(rule) && matchesRuleSearch(rule, searchQuery)) acc.push({ rule, index });
        return acc;
    }, []);

    return (
        <>
            <div>
                <Heading className={Margins.bottom8}>{title}</Heading>
                <Paragraph>{description}</Paragraph>
                <div style={{ marginTop: 8 }}>
                    <TextInput
                        id={`tr-search-${ruleKey}`}
                        placeholder="Search for a rule..."
                        value={searchQuery}
                        onChange={setSearchQuery}
                    />
                </div>
            </div>
            <Flex flexDirection="column" gap={8} style={{ paddingTop: 8, paddingBottom: 20 }}>
                {!filteredRules.length && searchQuery && (
                    <Paragraph>No rules match your search criteria.</Paragraph>
                )}
                {unreadable && <Paragraph>Some saved rules could not be read. They have been left unchanged.</Paragraph>}
                {filteredRules.map(({ rule, index }) =>
                    <RuleSection key={rule.id} rule={rule} index={index} count={store.length} isRegex={isRegex} ruleKey={ruleKey} canMove={!searchQuery && !unreadable} />
                )}
                <Button
                    onClick={() => {
                        setSearchQuery("");
                        store.push(makeEmptyRule());
                    }}
                    disabled={readableRule(store[store.length - 1]) && isEmptyRule(store[store.length - 1])}
                    style={{ textAlign: "center" }}
                >
                    Add Rule
                </Button>
            </Flex>
        </>
    );
}

function TextReplaceTesting() {
    const [value, setValue] = useState("");

    return (
        <div>
            <Heading className={Margins.bottom8}>Rule Tester</Heading>
            <Flex flexDirection="column" gap={6}>
                <TextInput id="tr-test-input" placeholder="Type a message to test rules on" onChange={setValue} />
                {/* Vencord's read-only TextInput: Phoenix's fields are always editable, so a box */}
                <div style={{ padding: "8px 10px", borderRadius: 4, background: "var(--input-background, #1e1f22)", color: value ? "var(--text-default, #dbdee1)" : "var(--text-muted, #949ba4)" }}>
                    {applyRules(value) || "Message with rules applied"}
                </div>
            </Flex>
        </div>
    );
}

export function applyRules(content: string): string {
    if (content.length === 0) {
        return content;
    }

    for (const rule of getRules("stringRules")) {
        if (!readableRule(rule) || !rule.find) continue;
        if (rule.onlyIfIncludes && !content.includes(rule.onlyIfIncludes)) continue;

        content = ` ${content} `.replaceAll(rule.find, rule.replace.replaceAll("\\n", "\n")).replace(/^\s|\s$/g, "");
    }

    for (const rule of getRules("regexRules")) {
        if (!readableRule(rule) || !rule.find) continue;
        if (rule.onlyIfIncludes && !content.includes(rule.onlyIfIncludes)) continue;

        try {
            const regex = stringToRegex(rule.find);
            content = content.replace(regex, rule.replace.replaceAll("\\n", "\n"));
        } catch (e) {
            new Logger("TextReplace").error("Invalid regex in a rule");
        }
    }

    content = content.trim();
    return content;
}

const TEXT_REPLACE_RULES_CHANNEL_ID = "1102784112584040479";

export default definePlugin({
    name: "TextReplace",
    description: "Replace text in your messages. You can find pre-made rules in the #textreplace-rules channel in Vencord's Server",
    tags: ["Chat", "Customisation"],
    authors: [Devs.AutumnVN, Devs.TheKodeToad],
    privacy: [],
    security: [],
    requires: ["message.send"],
    settings,

    start() {
        migrateRules();
        editorRules("stringRules");
        editorRules("regexRules");
    },

    onBeforeMessageSend(channelId, msg) {
        // Channel used for sharing rules, applying rules here would be messy
        if (channelId === TEXT_REPLACE_RULES_CHANNEL_ID) return;
        msg.content = applyRules(msg.content);
    }
});
