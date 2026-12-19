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
export { ApplicationCommandInputType, ApplicationCommandOptionType, ApplicationCommandType } from "@vencord/discord-types/enums";
import { ApplicationCommandInputType, ApplicationCommandOptionType } from "@vencord/discord-types/enums";
import { FluxDispatcher, SnowflakeUtils } from "@webpack/common";
import { ChannelStore, GuildStore } from "cinder/stores";
import { sendMessage } from "@utils/discord";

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

// Shows a message only you see (from "Cinder", like Discord's Clyde), in the channel.
export function sendBotMessage(channelId, message) {
    const now = Date.now();
    const msg = {
        id: SnowflakeUtils.fromTimestamp(now), channel_id: channelId, type: 0, flags: 64,
        author: { id: "1", username: "Cinder", global_name: "Cinder", discriminator: "0000", avatar: null, bot: true },
        content: "", embeds: [], attachments: [], mentions: [], mention_roles: [], pinned: false, tts: false,
        timestamp: new Date(now).toISOString(), edited_timestamp: null,
        ...message,
    };
    FluxDispatcher.dispatch({ type: "MESSAGE_CREATE", channelId, message: msg, optimistic: false });
    return msg;
}

export function findOption(args, name, fallbackValue) {
    return args.find(a => a.name === name)?.value ?? fallbackValue;
}

// "name:value" tokens (value may be quoted) -> { name: rawValue }.
function tokenize(rest) {
    const out = {};
    const re = /([\w-]+):(?:"((?:[^"\\]|\\.)*)"|(\S+))/g;
    let m;
    while ((m = re.exec(rest))) out[m[1]] = m[2] !== undefined ? m[2].replace(/\\(.)/g, "$1") : m[3];
    return out;
}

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
    const args = [];
    for (const opt of opts) {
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

C.runCommand = (text, channelId) => {
    const found = findCommand(text);
    if (!found) return false;
    const [entry, rest] = found;
    const { command } = entry;
    const channel = ChannelStore.getChannel(channelId) ?? { id: channelId };
    const guildId = channel.guild_id ?? null;
    const ctx = { channel, guild: guildId ? (GuildStore.getGuild(guildId) ?? { id: guildId }) : null };
    C.runAs(entry.owner, () => Promise.resolve().then(async () => {
        const args = parseArgs(command, rest);
        const r = await command.execute(args, ctx);
        // As Discord does: only text commands (/shrug style) send what they return.
        if (command.inputType === ApplicationCommandInputType.BUILT_IN_TEXT && r?.content)
            await sendMessage(channelId, { content: r.content });
    }).catch(err => {
        const msg = `An Error occurred while executing command "${command.name}"`;
        const reason = err instanceof Error ? err.stack || err.message : String(err);
        console.error(msg, err);
        sendBotMessage(channelId, { content: `${msg}:\n\`\`\`\n${reason}\n\`\`\`` });
    }));
    return true;
};
