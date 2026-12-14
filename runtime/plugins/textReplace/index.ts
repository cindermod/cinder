/*
 * Cinder port of Vencord's TextReplace (Devs.AutumnVN, Devs.TheKodeToad).
 * Vencord edits its rules in a table; Cinder's settings take them as text instead:
 * one rule per line (or separated by " ;; "), written  find => replace  and optionally
 * ending in  if: text  (the rule then only applies when the message contains that text).
 * Regex rules use /pattern/flags or a bare pattern (flag g by default). "\n" in a
 * replacement is a newline.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";

interface Rule { find: string; replace: string; onlyIfIncludes: string; }

const settings = definePluginSettings({
    stringRules: {
        type: OptionType.STRING,
        description: "String rules: find => replace [if: text], one per line or separated by ;;",
        default: "",
        multiline: true,
    },
    regexRules: {
        type: OptionType.STRING,
        description: "Regex rules: /pattern/flags => replace [if: text], one per line or separated by ;;",
        default: "",
        multiline: true,
    },
});

function parseRules(text: string): Rule[] {
    const out: Rule[] = [];
    for (const raw of text.split(/\n| ;; /)) {
        const line = raw.trim();
        const arrow = line.indexOf(" => ");
        if (!line || arrow < 0) continue;
        let replace = line.slice(arrow + 4), onlyIfIncludes = "";
        const cond = replace.lastIndexOf(" if: ");
        if (cond >= 0) { onlyIfIncludes = replace.slice(cond + 5); replace = replace.slice(0, cond); }
        out.push({ find: line.slice(0, arrow), replace, onlyIfIncludes });
    }
    return out;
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

function applyRules(content: string): string {
    if (content.length === 0) {
        return content;
    }

    for (const rule of parseRules(settings.store.stringRules)) {
        if (!rule.find) continue;
        if (rule.onlyIfIncludes && !content.includes(rule.onlyIfIncludes)) continue;

        content = ` ${content} `.replaceAll(rule.find, rule.replace.replaceAll("\\n", "\n")).replace(/^\s|\s$/g, "");
    }

    for (const rule of parseRules(settings.store.regexRules)) {
        if (!rule.find) continue;
        if (rule.onlyIfIncludes && !content.includes(rule.onlyIfIncludes)) continue;

        try {
            const regex = stringToRegex(rule.find);
            content = content.replace(regex, rule.replace.replaceAll("\\n", "\n"));
        } catch (e) {
            new Logger("TextReplace").error(`Invalid regex: ${rule.find}`);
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
    settings,

    onBeforeMessageSend(channelId, msg) {
        // Channel used for sharing rules, applying rules here would be messy
        if (channelId === TEXT_REPLACE_RULES_CHANNEL_ID) return;
        msg.content = applyRules(msg.content);
    }
});
