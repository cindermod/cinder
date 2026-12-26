/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Paragraph.tsx
import { Text } from "@components/Text";
/** @param {{ children?: any, [prop: string]: any }} props Text's too */
export const Paragraph = ({ children, ...rest }) => Text({ tag: "p", size: "sm", weight: "normal", ...rest, children });
