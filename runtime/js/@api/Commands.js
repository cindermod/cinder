/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord's Commands API (src/api/Commands). Plugins list `commands` in definePlugin, or call
// registerCommand(); each has a name, options and execute(args, ctx). On Phoenix the command picker
// is not extensible, so a command runs when a message typed as "/name ..." is sent: Cinder parses
// the options (see parseArgs) and calls execute; text commands (BUILT_IN_TEXT, like /shrug) send
// what execute returns ({ content }), as on Discord.
//
// Typing options: a command whose only option is a string ("message", as /shrug) takes the rest of
// the line. Otherwise options are written "name:value" (quotes allowed, `name:"two words"`); a USER
// option takes a mention or an id, BOOLEAN takes true/false, INTEGER/NUMBER a number. A command
// with subcommands takes the subcommand's name first: "/tags delete greet".
// An ATTACHMENT option is named on its own ("/petpet image", or "image:"): when the command runs,
// the system Open dialog asks for the file, which execute() then finds as on Discord, in
// UploadAttachmentStore.getUpload(channelId, optionName, DraftType.SlashCommand). Cancelling the
// dialog cancels the command (execute() does not run); files over 25 MB are refused. The files are
// removed when execute() is done.
export { ApplicationCommandInputType, ApplicationCommandOptionType, ApplicationCommandType } from "@vencord/discord-types/enums";
import { ApplicationCommandInputType, ApplicationCommandOptionType, MessageFlags } from "@vencord/discord-types/enums";
import { FluxDispatcher, showToast, SnowflakeUtils } from "@webpack/common";
import { accountGeneration, addUpload, ChannelStore, DraftType, GuildStore, UploadAttachmentStore, UploadManager } from "cinder/stores";
import { contentTypeOf, openFile } from "@api/Upload";
import { sendMessage } from "@utils/discord";
import { showAnswer } from "cinder/answers";

const C = globalThis.__cinder;
const commands = C.commands ??= new Map();   // name -> { command, plugin, owner }

export const OptionalMessageOption = {
    name: "message", displayName: "message", description: "Your message",
    displayDescription: "Your message", type: ApplicationCommandOptionType.STRING, required: false,
};
export const RequiredMessageOption = { ...OptionalMessageOption, required: true };

export function generateId() {
    return `-${SnowflakeUtils.fromTimestamp(Date.now())}`;
}

export function registerCommand(command, plugin) {
    if (!command?.name || typeof command.execute !== "function") throw new Error("registerCommand: name and execute required");
    if (commands.has(command.name)) throw new Error(`Command '${command.name}' already exists.`);
    // execute() runs under the owner that registered it (js/cinder.js "owners").
    commands.set(command.name, { command, plugin, owner: C.currentOwner() });
}

export function unregisterCommand(name) {
    return commands.delete(name);
}

// Shows a message only you see (from "Cinder", like Discord's Clyde), in the channel. Where the host can't put one
// there, it comes as a note above the message box, if it answers the user's own command or tap (cinder/answers.js), and
// where there is no place for that either, as a toast, so that a command never seems to do nothing.
const toldAlone = new Set();
const LONGEST_TOAST = 200;
function toastOf(content) {
    if (typeof content !== "string") return "";
    const text = content.replace(/\n?```\n?/g, "\n").trim(), characters = [...text];   // an emoji is one, not two halves
    return characters.length > LONGEST_TOAST ? `${characters.slice(0, LONGEST_TOAST).join("").replace(/[\u200d\ufe0f]+$/, "")}...` : text;
}
const onlyMine = new WeakSet();   // what is only for the user, whatever a plugin makes of its fields
let lastId = 0n;   // two in one millisecond are still two messages
export function sendBotMessage(channelId, message) {
    const now = Date.now(), id = BigInt(SnowflakeUtils.fromTimestamp(now));
    lastId = id > lastId ? id : lastId + 1n;
    const msg = {
        id: String(lastId), channel_id: channelId, type: 0, flags: 64,
        author: { id: "1", username: "Cinder", global_name: "Cinder", discriminator: "0000", avatar: null, bot: true },
        content: "", embeds: [], attachments: [], mentions: [], mention_roles: [], pinned: false, tts: false,
        timestamp: new Date(now).toISOString(), edited_timestamp: null,
        ...message,
    };
    msg.flags = (Number(msg.flags) || 0) | MessageFlags.EPHEMERAL;
    onlyMine.add(msg);
    if (C.host.full() && globalThis.__native.answerNeeded()) {
        const o = C.currentOwner(), ask = C.takeAnswer(channelId);
        if (ask) {
            const here = C.openChat();
            const text = showAnswer(channelId, msg, ask.name) ? "" : here === undefined || here === String(channelId) ? toastOf(msg.content) : `${ask.name} is done`;
            if (text) showToast(text);
        } else if (!toldAlone.has(o)) {
            toldAlone.add(o);
            console.info(`[${o}] showed something in the chat by itself: here Cinder can only show what answers the user's own command or tap`);
        }
        return msg;
    }
    FluxDispatcher.dispatch({ type: "MESSAGE_CREATE", channelId, message: msg, optimistic: false });
    return msg;
}

export function findOption(args, name, fallbackValue) {
    return args.find(a => a.name === name)?.value ?? fallbackValue;
}

// "name:value" tokens (value may be quoted) -> { name: rawValue }.
const TOKEN = /([\w-]+):(?:"((?:[^"\\]|\\.)*)"|(\S+))/g;
function tokenize(rest) {
    const out = {};
    const re = new RegExp(TOKEN);
    let m;
    while ((m = re.exec(rest))) out[m[1]] = m[2] !== undefined ? m[2].replace(/\\(.)/g, "$1") : m[3];
    return out;
}
// The words outside "name:value" tokens ("image" and "image:" for an ATTACHMENT option).
const bareWords = rest => new Set(rest.replace(new RegExp(TOKEN), " ").split(/\s+/).filter(Boolean));

function convert(opt, raw) {
    const T = ApplicationCommandOptionType;
    switch (opt.type) {
        case T.INTEGER: { const n = parseInt(raw, 10); if (Number.isNaN(n)) throw `${opt.name} must be a whole number`; return n; }
        case T.NUMBER: { const n = Number(raw); if (Number.isNaN(n)) throw `${opt.name} must be a number`; return n; }
        case T.BOOLEAN: return /^(true|yes|1|on)$/i.test(raw);
        case T.USER: case T.CHANNEL: case T.ROLE: case T.MENTIONABLE: {
            const id = /(\d{15,22})/.exec(raw)?.[1];
            if (!id) throw `${opt.name} must be a mention or an id`;
            return id;
        }
        default: return raw;
    }
}

// Options for `cmd` from the text after "/name ". Throws a message string for bad input.
export function parseArgs(cmd, rest) {
    const opts = cmd.options ?? [];
    const T = ApplicationCommandOptionType;
    // Subcommands (/tags delete ...): the first word picks one, as Discord sends them:
    // [{ name, type: SUB_COMMAND, options }], its own options parsed from the rest.
    const subs = opts.filter(o => o.type === T.SUB_COMMAND || o.type === T.SUB_COMMAND_GROUP);
    if (subs.length) {
        const [, word = "", after = ""] = /^(\S*)\s*([\s\S]*)$/.exec(rest.trim());
        const sub = subs.find(o => o.name === word);
        if (!sub) throw `${word ? `unknown subcommand "${word}", ` : ""}use one of: ${subs.map(o => o.name).join(", ")}`;
        return [{ name: sub.name, type: sub.type, options: parseArgs(sub, after), focused: undefined }];
    }
    if (opts.length === 1 && opts[0].type === T.STRING) {
        const text = rest.trim();
        if (!text && opts[0].required) throw `${opts[0].name} is required`;
        return text ? [{ name: opts[0].name, type: T.STRING, value: text, focused: undefined }] : [];
    }
    const raw = tokenize(rest);
    const words = bareWords(rest);
    const args = [];
    for (const opt of opts) {
        // Named, it is asked for when the command runs (askForFiles): its value is set then.
        if (opt.type === T.ATTACHMENT && (raw[opt.name] !== undefined || words.has(opt.name) || words.has(`${opt.name}:`))) {
            args.push({ name: opt.name, type: opt.type, value: undefined, focused: undefined });
            continue;
        }
        if (raw[opt.name] === undefined) {
            if (opt.required) throw `${opt.name} is required`;
            continue;
        }
        args.push({ name: opt.name, type: opt.type, value: convert(opt, raw[opt.name]), focused: undefined });
    }
    return args;
}

// Plugins' `commands`: registered while the plugin runs.
C.pluginHooks.add({
    start(p) { for (const c of p.commands ?? []) try { registerCommand(c, p.name); } catch (e) { console.error(`[Commands] ${p.name}:`, e); } },
    stop(p) { for (const c of p.commands ?? []) if (commands.get(c.name)?.plugin === p.name) commands.delete(c.name); },
});

// Runs "/name ..." typed in `channelId` if it is a Cinder command: true when handled (the typed
// message must then not be sent). execute() may be async; a returned { content } is sent as a
// message, a thrown or returned error is shown with sendBotMessage.
// Whether "/name ..." names a Cinder command (the message box asks before Phoenix's command picker
// takes the Enter).
// The command "/name ..." names: the longest registered name followed by a space or the end, so
// names with spaces work as in Vencord ("create friend invite"). [entry, rest of the text] or null.
function findCommand(text) {
    const t = String(text).trim();
    if (t[0] !== "/") return null;
    let best = null;
    for (const name of commands.keys()) {
        const end = name.length + 1;
        if ((!best || name.length > best.length) && t.startsWith(name, 1) && (t.length === end || /\s/.test(t[end]))) best = name;
    }
    return best ? [commands.get(best), t.slice(best.length + 1).trim()] : null;
}

C.hasCommand = text => !!findCommand(text);

// The ATTACHMENT options in `args` (subcommands' too): each asks for its file with the Open dialog,
// one after the other, and keeps it in UploadAttachmentStore for execute(); value = the file's name.
// What it adds goes in `added` ([name, upload]). False when a dialog was cancelled: the command is
// then cancelled (Discord can't send a command with an empty attachment option).
const MAX_FILE = 25 * 1024 * 1024;
let uploadSeq = 0;
const hasFiles = args => args.some(a => a.type === ApplicationCommandOptionType.ATTACHMENT || hasFiles(a.options ?? []));
async function askForFiles(args, defs, command, channelId, added) {
    const T = ApplicationCommandOptionType;
    for (const arg of args) {
        const def = defs?.find(o => o.name === arg.name);
        if (arg.type === T.SUB_COMMAND || arg.type === T.SUB_COMMAND_GROUP) {
            if (!await askForFiles(arg.options ?? [], def?.options, command, channelId, added)) return false;
            continue;
        }
        if (arg.type !== T.ATTACHMENT) continue;
        const picked = await openFile({ title: `/${command.name} ${arg.name}${def?.description ? `: ${def.description}` : ""}` });
        if (!picked) return false;
        const size = picked.data?.byteLength ?? 0;
        if (size > MAX_FILE) throw `${picked.name} is ${(size / 1024 / 1024).toFixed(1)} MB: a file for a command can be at most 25 MB.`;
        // Another run of a command in this channel still has its file under this name: overwriting
        // it would hand that run this file.
        if (UploadAttachmentStore.getUpload(channelId, arg.name, DraftType.SlashCommand))
            throw `Another command in this channel is still using its ${arg.name} file. Try again when it is done.`;
        const mimeType = contentTypeOf(picked.name);
        const file = new File([picked.data], picked.name, { type: mimeType });
        const upload = {
            id: String(uploadSeq++), filename: picked.name, mimeType, spoiler: false, description: null,
            isImage: mimeType.startsWith("image/"), isVideo: mimeType.startsWith("video/"),
            item: { file, platform: 1 },
        };
        addUpload(channelId, arg.name, DraftType.SlashCommand, upload);
        added.push([arg.name, upload]);
        arg.value = picked.name;
    }
    return true;
}

C.runCommand = (text, channelId) => {
    const found = findCommand(text);
    if (!found) return false;
    const [entry, rest] = found;
    const { command } = entry;
    // Neither a plugin that was switched off meanwhile nor one of another account answers or sends.
    const generation = accountGeneration(), current = () => commands.get(command.name) === entry && generation === accountGeneration();
    const channel = ChannelStore.getChannel(channelId) ?? { id: channelId };
    const guildId = channel.guild_id ?? null;
    const ctx = { channel, guild: guildId ? (GuildStore.getGuild(guildId) ?? { id: guildId }) : null };
    C.asked(entry.owner, `/${command.name}`, String(channelId), () => C.runAs(entry.owner, () => Promise.resolve().then(async () => {
        const args = parseArgs(command, rest);
        // ATTACHMENT options: their files first. This module's own awaits run unowned, so execute()
        // is chained with .then (callbacks run under the owner they were added under).
        // execute() runs only if no dialog was cancelled and the command is still this one (its
        // plugin may have been turned off while a dialog was open). Only the files this run added
        // are removed afterwards: another run in the channel may still be using its own.
        const added = [];
        const r = await (hasFiles(args)
            ? askForFiles(args, command.options, command, channelId, added)
                .then(ok => ok && current() ? command.execute(args, ctx) : undefined)
                .finally(() => {
                    for (const [name, upload] of added)
                        if (UploadAttachmentStore.getUpload(channelId, name, DraftType.SlashCommand) === upload) UploadManager.remove(channelId, name, DraftType.SlashCommand);
                })
            : command.execute(args, ctx));
        // As Discord does: only text commands (/shrug style) send what they return.
        // Never one that is marked as only for the user.
        if (command.inputType === ApplicationCommandInputType.BUILT_IN_TEXT && r?.content && !onlyMine.has(r) && !(r.flags & MessageFlags.EPHEMERAL) && current())
            await sendMessage(channelId, { content: r.content });
    }).catch(err => {
        if (!current()) return;
        const msg = `An Error occurred while executing command "${command.name}"`;
        const reason = err instanceof Error ? err.stack || err.message : String(err);
        // The reason can have what the user typed in it: the log gets the kind of error and where it was.
        console.error(msg, err instanceof Error ? [err.name, ...(err.stack ?? "").split("\n").filter(l => /^\s+at /.test(l))].join("\n") : typeof err);
        sendBotMessage(channelId, { content: `${msg}:\n\`\`\`\n${reason}\n\`\`\`` });
    }).finally(C.askOver)), true, current);
    return true;
};
