/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord's category modal. Discord's ColorPickerWithSwatches is drawn as the swatches (the
// chosen one marked) and its custom colour picker as a hex field.

import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { Modal, TextInput, useMemo, useState } from "@webpack/common";

import { editorAction, openPinModal, syncPins } from "..";
import { DEFAULT_COLOR, SWATCHES } from "../constants";
import { categoryLen, createCategory, getCategory } from "../data";

interface Props {
    categoryId: string | null;
    initialChannelId: string | null;
    modalProps: any;
}

function useCategory(categoryId: string | null, initalChannelId: string | null) {
    const category = useMemo(() => {
        if (categoryId) {
            return getCategory(categoryId);
        } else if (initalChannelId) {
            return {
                id: globalThis.crypto?.randomUUID?.() ?? String(Date.now()),
                name: `Pin Category ${categoryLen() + 1}`,
                color: DEFAULT_COLOR,
                collapsed: false,
                channels: [initalChannelId]
            };
        }
    }, [categoryId, initalChannelId]);

    return category;
}

const hex = (color: number) => "#" + color.toString(16).padStart(6, "0");

function ColorPickerWithSwatches({ colors, value, onChange }: { colors: number[]; value: number; onChange(value: number): void; }) {
    const rows = [colors.slice(0, Math.ceil(colors.length / 2)), colors.slice(Math.ceil(colors.length / 2))];
    const [custom, setCustom] = useState(hex(value));

    return (
        <div style={{ display: "flex", flexDirection: "row", gap: 12, alignItems: "center" }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, width: 110 }}>
                <div style={{ height: 24, borderRadius: 4, background: hex(value) }} />
                <TextInput
                    value={custom}
                    placeholder="#rrggbb"
                    onChange={(v: string) => {
                        setCustom(v);
                        const m = /^#?([0-9a-f]{6})$/i.exec(v.trim());
                        if (m) onChange(parseInt(m[1], 16));
                    }}
                />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {rows.map(row => (
                    <div style={{ display: "flex", flexDirection: "row", gap: 6 }}>
                        {row.map(c => (
                            <div
                                style={{ width: 24, height: 24, borderRadius: 4, background: hex(c), color: "#ffffff", display: "flex", justifyContent: "center", alignItems: "center" }}
                                onClick={() => { onChange(c); setCustom(hex(c)); }}
                            >
                                {c === value ? "✓" : ""}
                            </div>
                        ))}
                    </div>
                ))}
            </div>
        </div>
    );
}

export function NewCategoryModal({ categoryId, modalProps, initialChannelId }: Props) {
    const category = useCategory(categoryId, initialChannelId);
    if (!category) return null;

    const [name, setName] = useState(category.name);
    const [color, setColor] = useState(category.color);

    const onSave = editorAction(() => {
        modalProps.onClose();
        category.name = name;
        category.color = color;

        if (!categoryId) {
            createCategory(category);
        }
        syncPins(false);
    });

    return (
        <Modal
            {...modalProps}
            title={`${categoryId ? "Edit" : "New"} Category`}
            actions={[{
                text: categoryId ? "Save" : "Create",
                variant: "primary",
                onClick: onSave,
                disabled: !name
            }]}
        >
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div style={{ display: "flex", flexDirection: "column" }}>
                    <Heading className={Margins.bottom8}>Name</Heading>
                    <TextInput
                        value={name}
                        onChange={e => setName(e)}
                    />
                </div>
                <div style={{ display: "flex", flexDirection: "column" }}>
                    <Heading className={Margins.bottom8}>Color</Heading>
                    <ColorPickerWithSwatches
                        colors={SWATCHES}
                        onChange={c => setColor(c)}
                        value={color}
                    />
                </div>
            </div>
        </Modal>
    );
}

export const openCategoryModal = (categoryId: string | null, channelId: string | null) =>
    openPinModal(modalProps => <NewCategoryModal categoryId={categoryId} modalProps={modalProps} initialChannelId={channelId} />);
