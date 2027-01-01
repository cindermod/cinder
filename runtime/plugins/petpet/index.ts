/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's petpet (Devs.Ven, Devs.u32).
 *
 * Same command, options, frames and drawing; the GIF is encoded with gifenc as in Vencord. Phoenix
 * has no <canvas>, so the frames are drawn with Cinder's canvas (cinder/canvas, images decoded by
 * Windows). The GIF is sent to the channel right away (Vencord adds it to the message box first).
 * Typed as "/petpet user:@someone", "/petpet url:https://..." or "/petpet image": the "image"
 * (attachment) option opens the system Open dialog for the picture when the command runs, since
 * Phoenix's message box cannot take a file for Cinder's commands (@api/Commands).
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { sendFiles, uploadSession } from "@api/Upload";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { DraftType, GuildMemberStore, UploadAttachmentStore, UploadManager, UserUtils } from "@webpack/common";
import { Canvas, loadImage } from "cinder/canvas";
import { GIFEncoder, nearestColorIndex, quantize } from "gifenc";

const DEFAULT_DELAY = 20;
const DEFAULT_RESOLUTION = 128;
const FRAMES = 10;

let frames: Promise<any[]> | null = null;
const getFrames = () => frames ??= Promise.all(
    Array.from(
        { length: FRAMES },
        (_, i) => loadImage(`https://raw.githubusercontent.com/VenPlugs/petpet/main/frames/pet${i}.gif`)
    )
).catch(e => { frames = null; throw e; });

// PNG versions of Discord avatar URLs (Windows cannot always decode WebP).
const asPng = (url: string) => url.replace(/\.(webp|gif)(\?|$)/, ".png$2");

async function resolveImage(options: any[], ctx: any, noServerPfp: boolean, current: () => boolean): Promise<File | string | null> {
    for (const opt of options) {
        switch (opt.name) {
            case "image":
                const upload = UploadAttachmentStore.getUpload(ctx.channel.id, opt.name, DraftType.SlashCommand);
                if (upload) {
                    if (!upload.isImage) {
                        UploadManager.clearAll(ctx.channel.id, DraftType.SlashCommand);
                        throw "Upload is not an image";
                    }
                    return upload.item.file;
                }
                break;
            case "url":
                return opt.value;
            case "user":
                try {
                    const user = await UserUtils.getUser(opt.value);
                    if (!current()) return null;
                    const member = !noServerPfp && ctx.guild?.id ? GuildMemberStore.getMember(ctx.guild.id, user.id) : null;
                    if (member?.avatar)
                        return `https://cdn.discordapp.com/guilds/${ctx.guild.id}/users/${user.id}/avatars/${member.avatar}.png?size=2048`;
                    return asPng(user.getAvatarURL(undefined, 2048)).replace(/\?size=\d+$/, "?size=2048");
                } catch (err) {
                    if (!current()) return null;
                    console.error("[petpet] Failed to fetch user\n", err);
                    UploadManager.clearAll(ctx.channel.id, DraftType.SlashCommand);
                    throw "Failed to fetch user. Check the console for more info.";
                }
        }
    }
    UploadManager.clearAll(ctx.channel.id, DraftType.SlashCommand);
    return null;
}

function rgb888_to_rgb565(r: number, g: number, b: number): number {
    return ((r << 8) & 0xf800) | ((g << 3) & 0x07e0) | (b >> 3);
}

function applyPaletteTransparent(data: Uint8Array | Uint8ClampedArray, palette: number[][], cache: number[], threshold: number): Uint8Array {
    const index = new Uint8Array(Math.floor(data.length / 4));
    for (let i = 0; i < index.length; i += 1) {
        const r = data[4 * i];
        const g = data[4 * i + 1];
        const b = data[4 * i + 2];
        const a = data[4 * i + 3];
        if (a < threshold) {
            index[i] = 255;
        } else {
            const key = rgb888_to_rgb565(r, g, b);
            index[i] = key in cache ? cache[key] : (cache[key] = nearestColorIndex(palette, [r, g, b]));
        }
    }
    return index;
}

export async function makePetpet(source: string | ArrayBuffer | Blob, delay = DEFAULT_DELAY, resolution = DEFAULT_RESOLUTION): Promise<Uint8Array> {
    const image = source instanceof Blob ? await source.arrayBuffer() : source;
    const [frameImages, avatar] = await Promise.all([getFrames(), loadImage(image)]);

    const gif = GIFEncoder();

    const paletteImageSize = Math.min(120, resolution);
    // Ensure there is sufficient space for the palette generation image
    const ctx = new Canvas(resolution, Math.max(resolution, 2 * paletteImageSize));

    // Generate palette from an image where hand and avatar are fully visible
    ctx.drawImage(avatar, 0, paletteImageSize, 0.8 * paletteImageSize, 0.8 * paletteImageSize);
    ctx.drawImage(frameImages[0], 0, 0, paletteImageSize, paletteImageSize);
    const { data } = ctx.getImageData(0, 0, paletteImageSize, 2 * paletteImageSize);
    const palette = quantize(data, 255);
    const cache = new Array(2 ** 16);

    for (let i = 0; i < FRAMES; i++) {
        ctx.clearRect(0, 0, ctx.width, ctx.height);

        const j = i < FRAMES / 2 ? i : FRAMES - i;
        const width = 0.8 + j * 0.02;
        const height = 0.8 - j * 0.05;
        const offsetX = (1 - width) * 0.5 + 0.1;
        const offsetY = 1 - height - 0.08;

        ctx.drawImage(avatar, offsetX * resolution, offsetY * resolution, width * resolution, height * resolution);
        ctx.drawImage(frameImages[i], 0, 0, resolution, resolution);

        const { data } = ctx.getImageData(0, 0, resolution, resolution);
        const index = applyPaletteTransparent(data, palette, cache, 1);

        gif.writeFrame(index, resolution, resolution, {
            transparent: true,
            transparentIndex: 255,
            delay,
            palette: i === 0 ? palette : undefined,
        });
    }

    gif.finish();
    return gif.bytes();
}

export default definePlugin({
    name: "petpet",
    description: "Adds a /petpet slash command to create headpet gifs from any image",
    tags: ["Fun", "Commands"],
    authors: [Devs.Ven, Devs.u32],
    privacy: [
        { text: "Loads the hand pictures from GitHub, and your picture from the address you give.",
          contacts: ["raw.githubusercontent.com"] },
    ],
    security: [],
    requires: ["image.decode", "gateway.inject"],   // it says what went wrong in the chat
    makePetpet,
    commands: [
        {
            inputType: ApplicationCommandInputType.BUILT_IN,
            name: "petpet",
            description: "Create a petpet gif. You can only specify one of the image options",
            options: [
                {
                    name: "delay",
                    description: "The delay between each frame in ms. Rounded to nearest 10ms. Defaults to the minimum value of 20.",
                    type: ApplicationCommandOptionType.INTEGER
                },
                {
                    name: "resolution",
                    description: "Resolution for the gif. Defaults to 120. If you enter an insane number and it freezes Discord that's your fault.",
                    type: ApplicationCommandOptionType.INTEGER
                },
                {
                    name: "image",
                    description: "Image attachment to use",
                    type: ApplicationCommandOptionType.ATTACHMENT
                },
                {
                    name: "url",
                    description: "URL to fetch image from",
                    type: ApplicationCommandOptionType.STRING
                },
                {
                    name: "user",
                    description: "User whose avatar to use as image",
                    type: ApplicationCommandOptionType.USER
                },
                {
                    name: "no-server-pfp",
                    description: "Use the normal avatar instead of the server specific one when using the 'user' option",
                    type: ApplicationCommandOptionType.BOOLEAN
                }
            ],
            execute: async (opts: any[], cmdCtx: any) => {
                const current = uploadSession();
                if (!current()) return;
                const noServerPfp = findOption(opts, "no-server-pfp", false);
                let url: File | string | null;
                try {
                    url = await resolveImage(opts, cmdCtx, noServerPfp, current);
                    if (!current()) return;
                    if (!url) throw "No Image specified!";
                } catch (err) {
                    if (!current()) return;
                    UploadManager.clearAll(cmdCtx.channel.id, DraftType.SlashCommand);
                    sendBotMessage(cmdCtx.channel.id, {
                        content: String(err),
                    });
                    return;
                }

                const delay = findOption(opts, "delay", DEFAULT_DELAY);
                // Frame delays < 20ms don't function correctly on chromium and firefox
                if (delay < 20) return sendBotMessage(cmdCtx.channel.id, { content: "Delay must be at least 20." });

                const resolution = findOption(opts, "resolution", DEFAULT_RESOLUTION);
                UploadManager.clearAll(cmdCtx.channel.id, DraftType.SlashCommand);
                const gif = await makePetpet(url, delay, resolution);
                if (!current()) return;
                await sendFiles(cmdCtx.channel.id, [{ name: "petpet.gif", data: gif }]);
            },
        },
    ]
});
