/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Span.tsx
import { Text } from "@components/Text";
export const Span = ({ children, ...rest }) => Text({ tag: "span", size: "sm", weight: "normal", ...rest, children });
