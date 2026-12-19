/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/ErrorCard.tsx
import { Card } from "@components/Card";
export const ErrorCard = ({ children, style, ...rest }) => Card({ variant: "danger", defaultPadding: true, style, ...rest, children });
