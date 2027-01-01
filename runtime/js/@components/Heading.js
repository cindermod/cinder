/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Heading.tsx
import { Text } from "@components/Text";
const HeadingDefaults = {
    h1: { size: "xl", weight: "bold" }, h2: { size: "lg", weight: "bold" }, h3: { size: "lg", weight: "semibold" },
    h4: { size: "md", weight: "semibold" }, h5: { size: "md", weight: "medium" }, h6: { size: "sm", weight: "medium" },
};
export function Heading({ tag = "h5", children, ...rest }) {
    return Text({ tag, ...HeadingDefaults[tag], ...rest, children });
}
export const HeadingPrimary = props => Heading({ tag: "h2", ...props });
export const HeadingSecondary = props => Heading({ tag: "h3", ...props });
export const HeadingTertiary = props => Heading({ tag: "h4", ...props });
