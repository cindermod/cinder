/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// The preview under the settings (Vencord: settingsAboutComponent, HighlighterContainer isPreview). Plugins can't have
// text highlighted by Phoenix, so this example is split into Phoenix's classes by hand and drawn in the colours that
// index.ts gives them.
import { Paragraph } from "@components/Paragraph";

// The classes, in the order of CLASS_SCOPES (index.ts).
const enum T { Plain, Keyword, Title, String, Number, BuiltIn, Macro, Comment }

const EXAMPLE: [T, string][][] = [
    [[T.Comment, "// Says hello a few times"]],
    [[T.Keyword, "function"], [T.Plain, " "], [T.Title, "greet"], [T.Plain, "(name: "], [T.BuiltIn, "string"], [T.Plain, ") {"]],
    [[T.Plain, "    "], [T.Keyword, "const"], [T.Plain, " times = "], [T.Number, "3"], [T.Plain, ";"]],
    [[T.Plain, "    "], [T.Keyword, "return"], [T.Plain, " "], [T.String, "\"Hello \""], [T.Plain, ".repeat(times) + name;"]],
    [[T.Plain, "}"]],
];

export interface Look { colors: (string | null)[]; background: number | null; tokens: Record<string, number>; }

const css = (rgba: number) => "#" + rgba.toString(16).padStart(8, "0");

export function Preview({ look, instead, notice }: { look: Look | null; instead: string; notice?: string; }) {
    if (!look) return <Paragraph>{instead}</Paragraph>;
    const { colors, background } = look;
    const example = (
        <div style={{ display: "flex", flexDirection: "column", width: "100%", padding: 8, borderRadius: 4, background: background == null ? "var(--background-code, #1e1f22)" : css(background) }}>
            {EXAMPLE.map((line, i) => (
                <div key={i}>
                    {line.map(([type, text], j) => (
                        <code key={j} style={{ color: colors[type] ?? colors[T.Plain] ?? "var(--text-default, #dbdee1)" }}>{text.replace(/ /g, "\u00a0")}</code>
                    ))}
                </div>
            ))}
        </div>
    );
    return notice ? <><Paragraph>{notice}</Paragraph>{example}</> : example;
}
