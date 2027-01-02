/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's CustomRPC profile editor (RpcSettings.tsx): the same fields, labels,
 * validation and options. The preview follows the fields. The first profile gets a direct Add button,
 * a disabled field is shown as text (Cinder's text field has no disabled state), and the notes
 * Vencord shows above the settings are at the top of the editor.
 */

import { isPluginEnabled } from "@api/PluginManager";
import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { ConfirmModal } from "@components/ConfirmModal";
import { Divider } from "@components/Divider";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { openModal } from "@utils/modal";
import { useAwaiter } from "@utils/react";
import { ActivityType } from "@vencord/discord-types/enums";
import { Select, TextInput, useState } from "@webpack/common";

import CustomRPCPlugin, { ActivityConfig, activitySharingEnabled, getProfiles, previewActivity, RpcProfile, selectedProfile, selectProfile, setRpc, settings, TimestampMode } from ".";

type SettingsKey = keyof ActivityConfig;

interface TextOption<T> {
    settingsKey: SettingsKey;
    label: string;
    disabled?: boolean;
    transform?: (value: string) => T;
    isValid?: (value: T) => true | string;
}

interface SelectOption<T> {
    settingsKey: SettingsKey;
    label: string;
    disabled?: boolean;
    options: { label: string; value: T; default?: boolean; }[];
}

const makeValidator = (maxLength: number, isRequired = false) => (value: string) => {
    if (isRequired && !value) return "This field is required.";
    if (value.length > maxLength) return `Must be not longer than ${maxLength} characters.`;
    return true;
};

const maxLength128 = makeValidator(128);

function isAppIdValid(value: string) {
    if (value && !/^\d{16,21}$/.test(value)) {
        return "Must be a valid Discord ID.";
    }
    return true;
}

// Vencord: @shared/debounce (300 ms).
function debounce(fn: () => void, ms = 300) {
    let timer: any;
    return () => { clearTimeout(timer); timer = setTimeout(fn, ms); };
}

// Vencord waits 300 ms. A change shows at the next presence update on Cinder anyway, so it waits
// for typing to stop: an image link is sent to Discord once, not once per half-typed link.
const updateRPC = debounce(() => {
    if (isPluginEnabled(CustomRPCPlugin.name)) {
        setRpc();
    }
}, 1500);

// Phoenix sends text changes asynchronously. Keep a field stable while
// typing, and retire it on a profile switch even if the layout is identical.
let showing: string | undefined, formNumber = 0;
const fieldId = (key: SettingsKey | "label") => `rpc-${key}`;

function editProfile(id: string, changes: Partial<RpcProfile>) {
    if (selectedProfile()?.id !== id) return;
    settings.store.profiles = getProfiles().map(profile =>
        profile.id === id ? { ...profile, ...changes } : profile
    );
    updateRPC();
}

function isStreamLinkValid(value: string) {
    if (!/https?:\/\/(www\.)?(twitch\.tv|youtube\.com)\/\w+/.test(value)) return "Streaming link must be a valid URL.";
    if (value && value.length > 512) return "Streaming link must be not longer than 512 characters.";
    return true;
}

function parseNumber(value: string) {
    return value ? parseInt(value, 10) : 0;
}

function isNumberValid(value: number) {
    if (isNaN(value)) return "Must be a number.";
    if (value < 0) return "Must be a positive number.";
    return true;
}

function isUrlValid(value: string) {
    if (!value) return true;
    try {
        if (/^https?:\/\/\S+$/i.test(value) && new URL(value).hostname) return true;
    } catch { }
    return "Must be a valid URL.";
}

const buttonText = makeValidator(31);
export function isButtonReady(label?: string, url?: string) {
    return typeof label === "string" && !!label.trim() && buttonText(label) === true
        && typeof url === "string" && !!url && isUrlValid(url) === true;
}

function isImageKeyValid(value: string) {
    if (/https?:\/\/(cdn|media)\.discordapp\.(com|net)\//.test(value)) return "Don't use a Discord link. Use an Imgur image link instead.";
    if (/https?:\/\/(?!i\.)?imgur\.com\//.test(value)) return "Imgur link must be a direct link to the image (e.g. https://i.imgur.com/...). Right click the image and click 'Copy image address'";
    if (/https?:\/\/(?!media\.)?tenor\.com\//.test(value)) return "Tenor link must be a direct link to the image (e.g. https://media.tenor.com/...). Right click the GIF and click 'Copy image address'";
    return true;
}

// Vencord: resolveError from its settings page.
const resolveError = (valid: true | string) => valid === true ? null : valid;

const row = { display: "flex", alignItems: "flex-start", gap: 16 };
const column = { display: "flex", flexDirection: "column", gap: 8, width: "100%" };
const errorStyle = { color: "var(--text-danger, #f23f43)" };
// As large as a text field, so a pair stays even when one of them is disabled.
const disabledStyle = { color: "var(--text-muted, #80848e)", width: "100%", padding: "8px 12px", borderRadius: 4, background: "var(--background-mod-normal, #1e1f22)" };

function PairSetting<T>(props: { data: [TextOption<T>, TextOption<T>]; }) {
    const [left, right] = props.data;

    return (
        <div style={row}>
            <SingleSetting {...left} />
            <SingleSetting {...right} />
        </div>
    );
}

function SingleSetting<T>({ settingsKey, label, disabled, isValid, transform }: TextOption<T>) {
    // Vencord resets this state through the card's key when the profile changes; Cinder keeps hook
    // state by position, so the profile id is kept with it.
    const profile = selectedProfile()!;
    const [state, setState] = useState<{ id: string; value: any; error: string | null; }>({ id: profile.id, value: profile[settingsKey] ?? "", error: null });
    const current = state.id === profile.id ? state : { id: profile.id, value: profile[settingsKey] ?? "", error: null };

    function handleChange(newValue: any) {
        if (selectedProfile()?.id !== profile.id) return;
        if (transform) newValue = transform(newValue);

        const valid = isValid?.(newValue) ?? true;

        setState({ id: profile.id, value: newValue, error: resolveError(valid) });

        if (valid === true) {
            editProfile(profile.id, { [settingsKey]: newValue });
        }
    }

    return (
        <div style={column}>
            <Heading>{label}</Heading>
            {disabled
                ? <Paragraph style={disabledStyle}>{String(current.value) || "Enter a value"}</Paragraph>
                : <TextInput
                    id={fieldId(settingsKey)} inputRevision={formNumber}
                    type="text"
                    placeholder={"Enter a value"}
                    value={String(current.value)}
                    onChange={handleChange}
                />}
            {current.error && <Paragraph style={errorStyle}>{current.error}</Paragraph>}
        </div>
    );
}

function SelectSetting<T>({ settingsKey, label, options, disabled }: SelectOption<T>) {
    const profile = selectedProfile()!;
    return (
        <div style={column}>
            <Heading>{label}</Heading>
            <Select
                placeholder={"Select an option"}
                options={options}
                maxVisibleItems={5}
                closeOnSelect={true}
                select={v => {
                    editProfile(profile.id, { [settingsKey]: v });
                }}
                isSelected={v => v === (profile[settingsKey] ?? options.find(option => option.default)?.value)}
                serialize={v => String(v)}
                isDisabled={disabled}
            />
        </div>
    );
}

// Vencord: ActivityPreview, Discord's activity card (ActivityView) for the profile. Cinder draws its
// own card from the same activity: header, images, name, details, state with party, time, buttons.
const VERBS = { 0: "Playing", 1: "Streaming", 2: "Listening to", 3: "Watching", 5: "Competing in" };
const clock = (ms: number) => {
    const t = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = t % 60;
    const pad = (n: number) => String(n).padStart(2, "0");
    return h ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
};
const muted = { color: "var(--text-muted, #949ba4)", fontSize: 12 };

function ActivityPreview({ profile }: { profile: RpcProfile; }) {
    // Keyed on the contents: the store may hand out a new object on every render. A link's picture
    // is there once Discord has answered.
    const key = JSON.stringify([profile, settings.store.externalAssets]);
    const [activity] = useAwaiter(() => previewActivity(profile), { fallbackValue: undefined, deps: [key] });
    if (!activity) return null;

    const { large_image, small_image } = activity.assets ?? {};
    const { start, end } = activity.timestamps ?? {};
    const time = end ? `${clock(end - Date.now())} left` : start ? `${clock(Date.now() - start)} elapsed` : null;
    const party = activity.party?.size ? ` (${activity.party.size[0]} of ${activity.party.size[1]})` : "";

    return (
        <div style={{ ...column, gap: 8, padding: 12, borderRadius: 8, background: "var(--background-mod-muted, #2b2d31)", maxWidth: 284 }}>
            <Paragraph style={{ ...muted, fontWeight: 600 }}>{VERBS[activity.type] ?? "Playing"}</Paragraph>
            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                {large_image && <img src={large_image} alt="" style={{ width: 64, height: 64, borderRadius: 8 }} />}
                {small_image && <img src={small_image} alt="" style={{ width: 20, height: 20, borderRadius: 10 }} />}
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <Paragraph style={{ fontWeight: 600 }}>{activity.name}</Paragraph>
                    {activity.details && <Paragraph style={muted}>{activity.details}</Paragraph>}
                    {(activity.state || party) && <Paragraph style={muted}>{(activity.state ?? "") + party}</Paragraph>}
                    {time && <Paragraph style={muted}>{time}</Paragraph>}
                </div>
            </div>
            {activity.buttons?.map((label: string) => <Button variant="secondary" size="small">{label}</Button>)}
        </div>
    );
}

// Vencord: crypto.randomUUID (no crypto on Cinder).
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function RPCSettings() {
    const { enablePresence } = settings.store;
    const profiles = getProfiles();
    const profile = selectedProfile();

    if (showing !== profile?.id) {
        showing = profile?.id;
        formNumber++;
    }

    function addProfile() {
        const id = newId();
        const newProfile = { id, label: "New profile" };
        settings.store.profiles = [...getProfiles(), newProfile];
        selectProfile(id);
    }

    function deleteProfile(target: RpcProfile) {
        openModal(props => (
            <ConfirmModal
                {...props}
                title="Delete profile"
                subtitle={`Delete "${target.label}"?`}
                confirmText="Delete"
                onConfirm={() => {
                    settings.store.profiles = getProfiles().filter(p => p.id !== target.id);
                    selectProfile(selectedProfile()?.id);
                }}
            />
        ));
    }

    return (
        <div style={{ ...column, gap: 12 }}>
            {!enablePresence && (
                <Card variant="warning" defaultPadding>
                    <Heading tag="h4" weight="bold">Custom RPC disabled</Heading>
                    <Paragraph>The "Enable Presence" setting is disabled, so your presence won't show. If this was unintentional, enable it below.</Paragraph>
                    <Button variant="overlayPrimary" onClick={() => settings.store.enablePresence = true}>
                        Enable Presence
                    </Button>
                </Card>
            )}
            {!activitySharingEnabled() && (
                <Card variant="danger" defaultPadding>
                    <Heading tag="h4" weight="bold">Activity Sharing disabled</Heading>
                    <Paragraph>Activity Sharing isn't enabled, so people won't be able to see your custom rich presence!</Paragraph>
                    <Paragraph>Turn on "Share your detected activities with others" in Discord's Activity Privacy settings.</Paragraph>
                </Card>
            )}
            <Card defaultPadding>
                <Heading>Images</Heading>
                <Paragraph>To use an image link, you need to upload it to imgur first: go to Imgur (imgur.com/upload) and upload your image, right-click it and click "Copy image address", and use the copied link as your image link.</Paragraph>
                <Paragraph>To use application assets: create an application in the Discord Developer Portal (discord.com/developers/applications) to get its application ID, then upload your images in its "Rich Presence" tab.</Paragraph>
            </Card>
            <Card variant="warning" defaultPadding>
                <Heading>Warning</Heading>
                <Paragraph>You can't see your own buttons on your profile, but everyone else can see them fine.</Paragraph>
                <Paragraph>Some weird unicode text ("fonts" 𝖑𝖎𝖐𝖊 𝖙𝖍𝖎𝖘) may cause the rich presence to not show up, try using normal letters instead.</Paragraph>
                <Paragraph>On Cinder, changes show at your next presence update: when Discord connects, when you change your status, or when a game starts or stops.</Paragraph>
            </Card>

            <Heading>Profile</Heading>
            {profiles.length === 0 ? (
                <Button onClick={addProfile}>Add profile</Button>
            ) : (
                <Select
                    placeholder="Select a profile"
                    options={[
                        ...profiles.map(p => ({ label: p.label || "Unnamed profile", value: p.id })),
                        { label: "Add profile", value: "add" }
                    ]}
                    select={id => {
                        if (id === "add") {
                            addProfile();
                        } else {
                            selectProfile(id);
                        }
                    }}
                    isSelected={id => id === profile?.id}
                    serialize={id => id}
                    closeOnSelect
                />
            )}
            {profile && (
                <Card defaultPadding style={{ ...column, gap: 12 }}>
                    <Heading>Profile name</Heading>
                    <TextInput id={fieldId("label")} inputRevision={formNumber} value={profile.label} onChange={label => editProfile(profile.id, { label })} />

                    <ActivityEditor profile={profile} />
                    {/* Vencord has it above the fields. It comes with the first letter and grows with the
                        activity, so there it moves the fields away under the mouse. */}
                    <ActivityPreview profile={profile} />

                    <Button variant="dangerSecondary" onClick={() => deleteProfile(profile)}>
                        Delete profile
                    </Button>
                </Card>
            )}
        </div>
    );
}

function ActivityEditor({ profile: s }: { profile: RpcProfile; }) {
    const playing = (s.type ?? ActivityType.PLAYING) === ActivityType.PLAYING;
    const unfinished = [[s.buttonOneText, s.buttonOneURL], [s.buttonTwoText, s.buttonTwoURL]]
        .flatMap(([text, url], i) => (text || url) && !isButtonReady(text, url) ? [i + 1] : []);
    return (
        <div style={{ ...column, gap: 12 }}>
            <SelectSetting
                settingsKey="type"
                label="Activity Type"
                options={[
                    {
                        label: "Playing",
                        value: ActivityType.PLAYING,
                        default: true
                    },
                    {
                        label: "Streaming",
                        value: ActivityType.STREAMING
                    },
                    {
                        label: "Listening",
                        value: ActivityType.LISTENING
                    },
                    {
                        label: "Watching",
                        value: ActivityType.WATCHING
                    },
                    {
                        label: "Competing",
                        value: ActivityType.COMPETING
                    }
                ]}
            />

            <PairSetting data={[
                { settingsKey: "appID", label: "Application ID (optional)", isValid: isAppIdValid },
                { settingsKey: "appName", label: "Application Name", isValid: makeValidator(128, true) },
            ]} />

            <PairSetting data={[
                { settingsKey: "details", label: "Detail (line 1)", isValid: maxLength128 },
                { settingsKey: "detailsURL", label: "Detail URL", isValid: isUrlValid },
            ]} />

            <PairSetting data={[
                { settingsKey: "state", label: "State (line 2)", isValid: maxLength128 },
                { settingsKey: "stateURL", label: "State URL", isValid: isUrlValid },
            ]} />

            <SingleSetting
                settingsKey="streamLink"
                label="Stream Link (Twitch or YouTube, only if activity type is Streaming)"
                disabled={s.type !== ActivityType.STREAMING}
                isValid={isStreamLinkValid}
            />

            <PairSetting data={[
                {
                    settingsKey: "partySize",
                    label: "Party Size",
                    transform: parseNumber,
                    isValid: isNumberValid,
                    disabled: !playing,
                },
                {
                    settingsKey: "partyMaxSize",
                    label: "Maximum Party Size",
                    transform: parseNumber,
                    isValid: isNumberValid,
                    disabled: !playing,
                },
            ]} />

            <Divider />

            <PairSetting data={[
                { settingsKey: "imageBig", label: "Large Image URL/Key", isValid: isImageKeyValid },
                { settingsKey: "imageBigTooltip", label: "Large Image Text", isValid: maxLength128 },
            ]} />
            <SingleSetting settingsKey="imageBigURL" label="Large Image clickable URL" isValid={isUrlValid} />

            <PairSetting data={[
                { settingsKey: "imageSmall", label: "Small Image URL/Key", isValid: isImageKeyValid },
                { settingsKey: "imageSmallTooltip", label: "Small Image Text", isValid: maxLength128 },
            ]} />
            <SingleSetting settingsKey="imageSmallURL" label="Small Image clickable URL" isValid={isUrlValid} />

            <Divider />

            <PairSetting data={[
                { settingsKey: "buttonOneText", label: "Button1 Text", isValid: buttonText },
                { settingsKey: "buttonOneURL", label: "Button1 URL", isValid: isUrlValid },
            ]} />
            <PairSetting data={[
                { settingsKey: "buttonTwoText", label: "Button2 Text", isValid: buttonText },
                { settingsKey: "buttonTwoURL", label: "Button2 URL", isValid: isUrlValid },
            ]} />

            <Paragraph style={unfinished.length ? errorStyle : muted}>
                {unfinished.length
                    ? `Incomplete ${unfinished.length === 1 ? "button" : "buttons"} ${unfinished.join(" and ")}. Add text and a valid URL.`
                    : "Each button needs text and a valid URL."}
            </Paragraph>

            <Divider />

            <SelectSetting
                settingsKey="timestampMode"
                label="Timestamp Mode"
                options={[
                    {
                        label: "None",
                        value: TimestampMode.NONE,
                        default: true
                    },
                    {
                        label: "Since discord open",
                        value: TimestampMode.NOW
                    },
                    {
                        label: "Same as your current time (not reset after 24h)",
                        value: TimestampMode.TIME
                    },
                    {
                        label: "Custom",
                        value: TimestampMode.CUSTOM
                    }
                ]}
            />

            <PairSetting data={[
                {
                    settingsKey: "startTime",
                    label: "Start Timestamp (in milliseconds)",
                    transform: parseNumber,
                    isValid: isNumberValid,
                    disabled: s.timestampMode !== TimestampMode.CUSTOM,
                },
                {
                    settingsKey: "endTime",
                    label: "End Timestamp (in milliseconds)",
                    transform: parseNumber,
                    isValid: isNumberValid,
                    disabled: s.timestampMode !== TimestampMode.CUSTOM,
                },
            ]} />
        </div>
    );
}
