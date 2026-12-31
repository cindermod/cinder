/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's CustomCommands (Devs.Ven, Devs.Luna), formerly MessageTags.
 * Tags are stored as Vencord stores them (tagsList: { [name]: { name, message } }), so a Vencord
 * settings import keeps them; each tag is a command with an option per {{argument = default}} and
 * an "ephemeral" option, and /tags creates, lists and deletes them. What Phoenix changes:
 * - commands run when typed in full ("/greet user:@Clyde mood:sad", see @api/Commands); Phoenix's
 *   command picker does not list them
 * - the response is not sent as a reply: Phoenix keeps its reply state to itself
 * - on Linux and macOS the response field is one line: write \n for a new line (Vencord turns \n into one too)
 */

import { findOption, registerCommand, sendBotMessage, unregisterCommand, type VencordCommand } from "@api/Commands";
import { definePluginSettings, migratePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import { sendMessage } from "@utils/discord";
import { ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { ApplicationCommandInputType, ApplicationCommandOptionType } from "@vencord/discord-types/enums";
import { FluxDispatcher, MessageActions, PendingReplyStore, TextArea, textAreaKeepsLines, TextInput, useState } from "@webpack/common";
import { graphemePrefix } from "cinder/graphemes";

export interface Tag {
    name: string;
    message: string;
}

// ---- settings.ts --------------------------------------------------------------------------------
export const settings = definePluginSettings({
    tagsList: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, Tag>,
    },
    tagComponent: {
        type: OptionType.COMPONENT,
        component: () => <SettingsTagList />
    }
});

export function getTags() {
    return Object.values(settings.store.tagsList) as Tag[];
}

export function getTag(name: string) {
    const tags = settings.store.tagsList;
    return Object.prototype.hasOwnProperty.call(tags, name) ? tags[name] as Tag : undefined;
}

// A saved tag may outlive its registration. An import or another plugin may have taken its name.
let active = false;
const registered = new Map<string, VencordCommand>();

function currentCommand(name: string): VencordCommand | undefined {
    return (globalThis as any).__cinder.commands.get(name)?.command;
}

function nameTaken(name: string) {
    // At startup Cinder registers the plugin's own /tags after start() returns.
    const current = currentCommand(name);
    // Multiword commands take priority over a shorter prefix, including /tags delete.
    return /^tags(?:\s|$)/.test(name) || (current !== undefined && current !== registered.get(name));
}

function unregisterTag(name: string) {
    const command = registered.get(name);
    registered.delete(name);
    if (command && command === currentCommand(name)) unregisterCommand(name);
}

export function addTag(tag: Tag) {
    if (nameTaken(tag.name)) return false;
    settings.store.tagsList[tag.name] = tag;
    if (active) registerTagCommand(tag);
    return true;
}

export function removeTag(name: string) {
    delete settings.store.tagsList[name];
    unregisterTag(name);
}

// ---- index.ts -----------------------------------------------------------------------------------
const ArgumentRegex = /{{(.*?)}}/g;

function tagArgument(value: string) {
    const i = value.indexOf("=");
    return {
        name: (i < 0 ? value : value.slice(0, i)).trim().toLowerCase(),
        defaultValue: i < 0 ? null : value.slice(i + 1).trim()
    };
}

export function parseTagArguments(message: string) {
    const args = [] as { name: string, defaultValue: string | null; }[];

    for (const [, value] of message.matchAll(ArgumentRegex)) {
        const option = tagArgument(value);
        if (option.name && !args.some(arg => arg.name === option.name)) args.push(option);
    }

    return args;
}

export function registerTagCommand(tag: Tag) {
    if (!active || nameTaken(tag.name)) return;
    const tagArguments = parseTagArguments(tag.message);

    const command: VencordCommand = {
        name: tag.name,
        description: tag.name,
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [
            ...tagArguments.map(arg => ({
                name: arg.name,
                description: arg.name,
                type: ApplicationCommandOptionType.STRING,
                required: arg.defaultValue === null
            })),
            {
                name: "ephemeral",
                description: "Whether the response should only be visible to you",
                type: ApplicationCommandOptionType.BOOLEAN,
                required: false
            }
        ],

        execute: async (args, { channel }) => {
            const ephemeral = findOption(args, "ephemeral", false);

            const response = tag.message
                .replace(ArgumentRegex, (fullMatch, value: string) => {
                    const { name, defaultValue } = tagArgument(value);
                    if (!name) return fullMatch;
                    return findOption(args, name, null) ?? defaultValue ?? fullMatch;
                })
                .replaceAll("\\n", "\n");

            const doSend = ephemeral ? sendBotMessage : sendMessage;
            doSend(channel.id, { content: response }, false, MessageActions.getSendMessageOptionsForReply(PendingReplyStore.getPendingReply(channel.id)));
            FluxDispatcher.dispatch({ type: "DELETE_PENDING_REPLY", channelId: channel.id });
        },
    };
    unregisterTag(tag.name);
    registerCommand(command, "CustomCommands");
    registered.set(tag.name, command);
}

// ---- CreateTagModal.tsx -------------------------------------------------------------------------
export function openCreateTagModal(initialValue: Tag = { name: "", message: "" }) {
    openModal(modalProps => (
        <CreateTagDialog initialValue={initialValue} modalProps={modalProps} />
    ));
}

const EXAMPLE_RESPONSE = "Hello {{user}}! I am feeling {{mood = great}}.";

function CreateTagDialog({ initialValue, modalProps }: { initialValue: Tag; modalProps: { onClose(): void; }; }) {
    const [name, setName] = useState(initialValue.name);
    // As Vencord, a saved "\n" is a new line here, unless the field has only one.
    const [message, setMessage] = useState(textAreaKeepsLines() ? initialValue.message.replaceAll("\\n", "\n") : initialValue.message.replaceAll("\n", "\\n"));
    const [showGuide, setShowGuide] = useState(false);

    const isEdit = Boolean(initialValue.name);

    const detectedArguments = parseTagArguments(message);
    const hasReservedEphemeral = detectedArguments.some(arg => arg.name === "ephemeral");
    const taken = nameTaken(name);
    const nameAlreadyExists = name !== initialValue.name && getTag(name);

    const notice = taken
        ? `Another command already uses /${name}. Choose a different name.`
        : hasReservedEphemeral
            ? 'The argument name "ephemeral" is reserved and cannot be used.'
            : nameAlreadyExists
                ? `A tag with the name "${name}" already exists and will be overwritten.`
                : undefined;

    const disabled = !name || !message || hasReservedEphemeral || taken;
    const save = () => {
        // Check the destination again before discarding the old name.
        if (disabled || !addTag({ name, message })) return;
        if (isEdit && initialValue.name !== name) removeTag(initialValue.name);
        modalProps.onClose();
    };

    return (
        <ModalRoot {...modalProps} size={ModalSize.MEDIUM}>
            <ModalHeader>
                <Flex flexDirection="column" gap={4}>
                    <Heading tag="h2">{isEdit ? "Edit Tag" : "Create New Tag"}</Heading>
                    <Paragraph>{isEdit ? "Edit your custom command." : "Create a new tag which will be registered as a slash command."}</Paragraph>
                </Flex>
            </ModalHeader>
            <ModalContent>
                <Flex flexDirection="column" gap={12}>
                    {notice && <Card variant="danger" defaultPadding><Paragraph>{notice}</Paragraph></Card>}

                    <section>
                        <Heading className={Margins.bottom8}>Name</Heading>
                        <TextInput id="cc-tag-name" value={name} onChange={setName} placeholder="greet" />
                    </section>

                    <section>
                        <Heading className={Margins.bottom8}>Response</Heading>
                        <TextArea id="cc-tag-message" value={message} onChange={setMessage} placeholder={EXAMPLE_RESPONSE} />
                    </section>

                    {detectedArguments.length > 0 && (
                        <section>
                            <Heading className={Margins.bottom8}>Detected Arguments</Heading>
                            {detectedArguments.map(arg => (
                                <Paragraph key={arg.name}>
                                    {"— "}<strong>{arg.name}</strong>{arg.defaultValue ? ` (default: ${arg.defaultValue})` : ""}
                                </Paragraph>
                            ))}
                        </section>
                    )}

                    <Paragraph style={{ color: "var(--text-muted, #949ba4)" }} onClick={() => setShowGuide(v => !v)}>
                        {`ⓘ View Arguments guide ${showGuide ? "▴" : "▾"}`}
                    </Paragraph>
                    {showGuide && (
                        <Flex flexDirection="column" gap={12}>
                            <Paragraph>
                                {"Your response can include variables wrapped in double curly braces which will become command arguments, for example \"Hello {{user}}\"."}
                            </Paragraph>
                            <Paragraph>
                                {"You can specify arguments with default values by using an equals sign, for example \"Hello {{user = pal}}\"."}
                            </Paragraph>
                            <Paragraph>{`Example Command response: ${EXAMPLE_RESPONSE}`}</Paragraph>
                            <Paragraph>{"Example usage: /greet user:@Clyde"}</Paragraph>
                            <Paragraph>{"Example output: Hello @Clyde! I am feeling great."}</Paragraph>
                        </Flex>
                    )}
                </Flex>
            </ModalContent>
            <ModalFooter>
                <Button variant="secondary" onClick={modalProps.onClose}>Cancel</Button>
                <Button variant="primary" disabled={disabled} onClick={disabled ? undefined : save}>{isEdit ? "Save" : "Create"}</Button>
            </ModalFooter>
        </ModalRoot>
    );
}

// ---- SettingsTagList.tsx ------------------------------------------------------------------------
// The same button position can belong to a different tag after an edit or deletion.
const revisions = new WeakMap<Tag, number>();
let nextRevision = 0;
function clickRevision(tag: Tag) {
    if (!revisions.has(tag)) revisions.set(tag, ++nextRevision);
    return revisions.get(tag);
}

export function SettingsTagList() {
    const tags = getTags();

    return (
        <section className={Margins.top8}>
            <Heading tag="h4">Registered Tags</Heading>
            <Flex flexDirection="column" gap="0.5em" className={Margins.top8}>
                {tags.map(tag => (
                    <Card key={tag.name} defaultPadding>
                        <Flex alignItems="center" gap={8}>
                            <Paragraph size="md" weight="medium" style={{ flexGrow: 1 }}>{tag.name}</Paragraph>
                            <Button data-click-revision={clickRevision(tag)} variant="secondary" size="small" onClick={() => openCreateTagModal(tag)}>Edit</Button>
                            <Button data-click-revision={clickRevision(tag)} variant="dangerSecondary" size="small" onClick={() => removeTag(tag.name)}>Delete</Button>
                        </Flex>
                    </Card>
                ))}
                <Button onClick={() => openCreateTagModal()}>Create Tag</Button>
            </Flex>
        </section>
    );
}

migratePluginSettings("CustomCommands", "MessageTags");
export default definePlugin({
    name: "CustomCommands",
    description: "Allows you to create custom slash commands / tags",
    searchTerms: ["MessageTags"],
    authors: [Devs.Ven, Devs.Luna,],
    privacy: [],
    security: [],
    requires: ["commands", "gateway.inject"],   // creating and listing them answers in the chat
    tags: ["Commands", "Customisation", "Utility"],
    settings,

    start() {
        active = true;
        getTags().forEach(registerTagCommand);
    },

    stop() {
        active = false;
        for (const name of registered.keys()) unregisterTag(name);
    },

    commands: [
        {
            name: "tags",
            description: "Manage all custom commands",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "create",
                    description: "Create a new tag",
                    type: ApplicationCommandOptionType.SUB_COMMAND,
                },
                {
                    name: "list",
                    description: "List all your tags",
                    type: ApplicationCommandOptionType.SUB_COMMAND,
                    options: []
                },
                {
                    name: "delete",
                    description: "Remove a tag by name",
                    type: ApplicationCommandOptionType.SUB_COMMAND,
                    options: [
                        {
                            name: "tag-name",
                            description: "The name of the tag",
                            type: ApplicationCommandOptionType.STRING,
                            required: true
                        }
                    ]
                },
            ],

            async execute(args, ctx) {
                switch (args[0].name) {
                    case "create": {
                        openCreateTagModal();
                        break;
                    }

                    case "delete": {
                        const name: string = findOption(args[0].options, "tag-name", "");

                        if (!getTag(name))
                            return sendBotMessage(ctx.channel.id, {
                                content: `A Tag with the name **${name}** does not exist!`
                            });

                        removeTag(name);

                        sendBotMessage(ctx.channel.id, {
                            content: `Successfully deleted the tag **${name}**!`
                        });

                        break;
                    }

                    case "list": {
                        const content = getTags()
                            .map(tag => `\`${tag.name}\`: ${graphemePrefix(tag.message, 72).replaceAll("\\n", " ").replaceAll("\n", " ")}${tag.message.length > 72 ? "..." : ""}`)
                            .join("\n");

                        sendBotMessage(ctx.channel.id, {
                            content: content || "Woops! There are no tags yet, use `/tags create` to create one!",
                        });

                        break;
                    }
                }
            }
        }
    ]
});
