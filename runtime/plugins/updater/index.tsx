/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder's Updater, after Vencord's Updater tab (src/components/settings/tabs/updater): the
 * version, "Check for Updates", the new release's changelog, "Update now" / "Restart" and the
 * automatic-update switch. Cinder updates itself from the launcher, not from inside Discord
 * (launcher/updater.py, docs/updater.md): its watcher, there while Discord is open, checks, downloads (size and SHA-256
 * against the release manifest), and installs once Discord is closed, rolling back a release that
 * cannot patch Discord. This plugin only shows that state and hands the launcher requests through
 * __native.update* (core/updater_native.cpp); it downloads nothing itself.
 *
 * Cinder's settings pages are built natively and have no room for a plugin's own tab, so the
 * Updater is this plugin's settings (Plugins > Updater). On a Discord build where Cinder's settings
 * pages are off, the same things come as notices instead: "Cinder X is available" (Update now) in
 * notify mode, "Cinder X is ready" (Restart) once downloaded, and a toast after an update or a
 * rollback. No notice comes while the user is in a voice call.
 */

import { removeNotices, showNotice } from "@api/Notices";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Flex } from "@components/Flex";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Link } from "@components/Link";
import { Margins } from "@components/margins";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { SelectedChannelStore, showToast, Toasts } from "@webpack/common";
import { gitHash, version } from "cinder/version";

import { askDiscord, describeEnd, endOf, startEnd, stopEnd, tellEnd } from "./discord";

const N = (globalThis as any).__native;

export interface UpdateInfo {
    supported: boolean;      // this platform has the self-update (Windows and Linux for now)
    platform?: string;       // "windows", "linux", "macos" (absent from older runtimes: Windows)
    handlesLinks?: boolean;  // Windows Stable in Replace mode
    installed: boolean;      // an installed Cinder (app\Cinder.exe; Linux: a one-line installer install), not a dev build
    build: string;           // the running Discord build ("phoenix-2.0.101321")
    pagesReady: boolean;     // Cinder's settings pages work on this build
    mode: string;            // launcher.json "updates": auto | notify | off (without one: auto on Windows and Linux)
    chosen?: boolean;        // whether launcher.json has one
    requested: boolean;      // a request is waiting for the launcher
    requestedSince?: number; // when this page first saw it waiting (ms; readInfo)
    watcher?: boolean;       // while a request waits: a launcher watcher is running (busy, maybe)
    state: any;              // update.json (launcher/updater.py)
    discord?: any;           // discord-end.json: when this Discord stops working (./discord.ts)
}

let requestedSince = 0;
export function readInfo(now = Date.now()): UpdateInfo | null {
    try {
        const s = N.updateInfo?.();
        const info: UpdateInfo | null = s ? JSON.parse(s) : null;
        if (info) {
            if (!info.requested) requestedSince = 0;
            else if (!requestedSince) requestedSince = now;
            info.requestedSince = requestedSince || undefined;
        }
        return info;
    } catch {
        return null;
    }
}

export type Action = "check" | "install" | "restart" | null;

export interface View {
    status: string;          // one line: where the update is
    detail?: string;         // why not, or what happens next
    action: Action;          // the main button
    busy: boolean;           // checking or downloading: poll often
    latest?: string;
    build?: string;          // the exact build of latest (update.json latest_build)
    notes?: string;
    notesUrl?: string;
    startupAdvice?: string;
    last?: { version: string; result: string; at?: string; why?: string; kept?: string; left?: string; crashed?: boolean; };
}

// A "checking" or "downloading" this old means the launcher stopped (killed, signed out) midway.
export const STALE_MS = 15 * 60 * 1000;
export const DOWNLOAD_STALE_MS = 60 * 60 * 1000;   // a slow line may take a while
// The watcher reads a request within seconds; this long means none is taking it. A watcher that
// is running but busy (patching a new Discord build: up to 30 min) gets BUSY_WATCHER_MS.
export const REQUEST_STALE_MS = 2 * 60 * 1000;
export const BUSY_WATCHER_MS = 40 * 60 * 1000;
// An install (patch at most 30 min, then the rollback) running this long has stopped.
export const APPLYING_STALE_MS = 45 * 60 * 1000;
// The buttons, also as the texts name them: a text never names one that isn't there.
const LABELS = { check: "Check for Updates", install: "Update now", restart: "Restart" };
const isLinux = (info: UpdateInfo | null) => info?.platform === "linux";
// How to change it: on Linux a command does it, elsewhere it is in a file.
const command = (mode: string) => `~/.local/bin/cinder --updates ${mode} in a terminal`;
const offLine = (info: UpdateInfo | null) => isLinux(info) ? `Updates are off. To turn them on, run ${command("auto")}.`
    : "Updates are off in launcher.json (\"updates\": \"off\").";

// A 1.0.1 self-update leaves Windows sign-in as it was. A later manual install
// can leave the same history on disk, so the update has to be the one to the running version.
function startupAdvice(info: UpdateInfo) {
    const last = info.state?.last;
    if (info.platform === "windows" && info.handlesLinks === true &&
        last?.result === "ok" && last.version === version && typeof last.from === "string" && /^1[.]0[.]1(?:[+][0-9a-f]+)?$/.test(last.from))
        return `If Discord starts without Cinder at sign-in, open the ${version} installer, keep Replace selected and choose Repair / Update.`;
}

// What the page and the notices show for a state. Pure: tested in test/updater_test.mjs.
export function describe(info: UpdateInfo | null, now = Date.now()): View {
    if (!info) return { status: "The updater is not available in this Cinder build.", action: null, busy: false };
    if (!info.supported) return { status: "Cinder updates itself on Windows and Linux only for now.", detail: "Update by running the installer again.", action: null, busy: false };
    // Linux: no watcher; each request starts one check, and a release goes in when Discord starts
    const linux = isLinux(info), OFF = offLine(info);
    if (!info.installed) return linux
        ? { status: "This Cinder updates with `cinder --update`.", detail: "It is installed from a checkout (or by hand), not by the one-line installer.", action: null, busy: false }
        : { status: "This Cinder is not an installed copy (a development build).", detail: "Nothing to update here.", action: null, busy: false };
    const st = info.state ?? {};
    const latest = typeof st.latest === "string" && st.latest ? st.latest : undefined;
    const build = latest && (typeof st.latest_build === "string" && st.latest_build ? st.latest_build : latest);
    const urgent = st.urgent === true && (st.state === "available" || st.state === "staged");
    const name = latest ? `Cinder ${latest}${urgent ? " (urgent)" : ""}` : "A Cinder update";
    const notes = typeof st.notes === "string" && st.notes.trim() ? st.notes : undefined;
    const notesUrl = typeof st.notes_url === "string" && st.notes_url.startsWith("https://") ? st.notes_url : undefined;
    const last = st.last && typeof st.last === "object" && typeof st.last.version === "string" ? st.last : undefined;
    const error = typeof st.error === "string" && st.error ? st.error : undefined;
    const base = { latest, build, notes, notesUrl, last, startupAdvice: startupAdvice(info) };
    const off = info.mode === "off";
    const check: Action = off ? null : "check";
    const checkedAt = typeof st.checked_at === "number" ? st.checked_at * 1000 : 0;
    const stale = checkedAt > 0 && now - checkedAt > (st.state === "downloading" ? DOWNLOAD_STALE_MS : STALE_MS);
    // a request nobody takes (no watcher could start): say so instead of spinning
    const waiting = info.requested && !off;
    const waited = waiting && info.requestedSince ? now - info.requestedSince : 0;
    const ignored = waited > (info.watcher ? BUSY_WATCHER_MS : REQUEST_STALE_MS);
    const busyWatcher = !ignored && info.watcher === true && waited > REQUEST_STALE_MS;
    const notTaken = (action: Action) => ({ status: "The launcher did not take the request.",
        detail: `${action ? `Select ${LABELS[action]} to try again. ` : ""}If this stays, ${linux
            ? "launcher.log in Cinder's data folder (~/.local/share/cinder) says why."
            : "close Discord and open it again, or run the Cinder installer."}`, action, busy: false });
    const applyingAt = Date.parse(st.applying?.at ?? "");
    switch (st.state) {
        case "checking":
        case "downloading":
            if (stale) return { ...base, status: "The last update check did not finish.", detail: off ? OFF : "Select Check for Updates to try again.", action: check, busy: false };
            return st.state === "checking"
                ? { ...base, status: "Checking for updates...", action: null, busy: true }
                : { ...base, status: `Downloading ${name}...`, action: null, busy: true };
        case "applying":
            if (applyingAt > 0 && now - applyingAt > APPLYING_STALE_MS)
                return { ...base, status: `Installing ${name} did not finish.`, detail: linux
                    ? "The launcher puts the previous release back the next time Discord starts; if this stays, run the one-line installer again."
                    : "Close Discord and open it again. If this stays, run the Cinder installer.", action: null, busy: false };
            return { ...base, status: `Installing ${name}...`, action: null, busy: true };
        case "rollback-pending":
            return { ...base, status: `${name} could not be installed.`, detail: error ?? "The launcher will try to restore your previous version of Cinder.", action: null, busy: false };
        case "staged":
            // ("off": `cinder --update-now` asked for this one while updates were off, patcher/linux_update.py lets_in)
            if (off && st.wanted === "off") return { ...base, status: `${name} is ready.`, detail: error ?? "It installs the next time Discord starts.", action: null, busy: false };
            if (off) return { ...base, status: `${name} is downloaded.`, detail: linux ? `It is not installed. ${OFF}` : `${OFF} It is not installed.`, action: null, busy: false };
            return { ...base, status: `${name} is ready.`, action: "restart", busy: false,
                detail: error ?? (info.mode === "auto" || st.wanted
                    ? (linux ? "It installs the next time Discord starts, or now with Restart." : "It installs when you close Discord, or now with Restart.")
                    : "Restart to install it now.") };
        case "available":
            if (off) return { ...base, status: `${name} is available.`, detail: OFF, action: null, busy: false };
            // An error here means this release cannot go in from here (Discord build not listed yet,
            // it needs the installer...): say why, no button that cannot work.
            return error
                ? { ...base, status: `${name} is available.`, detail: error, action: check, busy: false }
                : ignored ? { ...base, ...notTaken("install") }
                : { ...base, status: `${name} is available.`, detail: info.mode === "auto" ? "It is downloading in the background." : undefined, action: "install", busy: info.mode === "auto" || info.requested };
        case "failed":
            return { ...base, status: "The last update check failed.", detail: error, action: check, busy: false };
        default:
            if (ignored) return { ...base, ...notTaken(check) };
            if (busyWatcher) return { ...base, status: "Waiting for the launcher...", detail: "Close any open Cinder launcher dialogs. If the launcher is preparing a new version of Discord, it will check for updates when it finishes.", action: null, busy: true };
            if (waiting) return { ...base, status: "Checking for updates...", action: null, busy: true };
            // Up to date only after a look that found nothing newer: not before the first one, and not when
            // the newest release was taken back (its line below says why).
            if (error && !last?.why) return { ...base, status: "Cinder cannot check for updates yet.", detail: error, action: check, busy: false };
            if (latest && last?.version === latest && (last.result === "rolled-back" || last.result === "not-installed"))
                return { ...base, status: last.crashed ? `${name} was taken back.` : `${name} could not be installed.`, detail: "You still have the previous version. Cinder offers the next release, or this one again after a Discord update.", action: check, busy: false };
            return { ...base, status: checkedAt ? "Cinder is up to date." : "Cinder has not checked for updates yet.", detail: error ?? (off ? OFF : undefined), action: check, busy: false };
    }
}

const offRefused = () => isLinux(readInfo()) ? `Updates are off, so Cinder installs nothing. To turn them on, run ${command("auto")}.`
    : "Updates are off in launcher.json (\"updates\": \"off\"), so Cinder installs nothing. Set it to \"notify\" or \"auto\" to install updates.";
const isOff = () => readInfo()?.mode === "off";
// When a downloaded release goes in by itself: Windows' launcher waits for Discord to close, Linux'
// installs before it starts Discord.
const installsWhen = (info: UpdateInfo | null) => info?.platform === "linux" ? "the next time Discord starts" : "when you close Discord";

// The page and the notices ask the launcher to act. "failed": the request could not be written;
// "off": install and restart are refused with updates off (an older notice or page), said here.
export type Sent = "sent" | "off" | "failed";
// The release a button or notice shows, sent with Update now and Restart: the launcher
// installs only that release and build (a check may have found
// another one by the time it reads the request; then nothing goes in and the new one is shown).
export interface Offer { version: string; build: string; }
export const offerOf = (view: View): Offer | undefined =>
    view.latest && view.build ? { version: view.latest, build: view.build } : undefined;
export function request(action: Exclude<Action, null>, offer?: Offer): Sent {
    if (action !== "check" && isOff()) {
        showToast(offRefused(), Toasts.Type.MESSAGE);
        return "off";
    }
    const sent = action !== "check" && offer ? N.updateRequest?.(action, offer.version, offer.build) : N.updateRequest?.(action);
    if (!sent) return "failed";
    if (action === "restart") quitSoon(offer);
    if (action === "install") tellSoon();
    return "sent";
}

// updateQuit closes Discord only once a watcher holds watch.lock (core/updater_native.cpp); one the
// request just started needs a moment, so Restart tries again for about 15 s, then says so.
// The release goes along: on Linux the install helper compares it, whether or not a check has
// already taken the request.
function quitSoon(offer?: Offer, tries = 8) {
    N.updateQuit?.(...(offer ? [offer.version, offer.build] : []));   // returns only if Discord is not closed
    if (tries > 1) setTimeout(() => quitSoon(offer, tries - 1), 2000);
    else showToast(isOff() ? offRefused() : `Cinder couldn’t restart Discord. ${readInfo()?.platform === "linux" ? "Quit Discord completely and start it again" : "Quit Discord completely"} to install the update.`, Toasts.Type.MESSAGE);
}

// After Update now the launcher downloads the release: tell "ready" (or stop on a failure) as soon
// as it is there, not at the next 10-minute round. Every 15 s for up to 15 minutes, and not past
// the point where nothing more comes: staged, failed, idle with no request waiting, or available
// with a reason it cannot go in. Meanwhile the "available [Update now]" notice is not shown again.
export const SOON_EVERY_MS = 15 * 1000, SOON_ROUNDS = 60;
let soonTimer: any = null;
export function stopSoon() {
    if (soonTimer) clearInterval(soonTimer);
    soonTimer = null;
}
function tellSoon() {
    stopSoon();
    let rounds = 0;
    // An older failure can still stand there until the launcher takes the request; each check has its own time.
    const before = readInfo()?.state?.checked_at;
    soonTimer = setInterval(() => {
        const info = readInfo();
        const st = info?.state ?? {};
        const failed = st.state === "failed" && st.checked_at !== before;
        const done = st.state === "staged" || failed || (st.state === "idle" && !info?.requested) ||
            (st.state === "available" && !!st.error);
        if (++rounds >= SOON_ROUNDS || done) stopSoon();
        // The click took the notice away, so nothing else says this. (The wish stays: the launcher tries again.)
        if (failed) showToast(`${st.latest ? `Cinder ${st.latest}` : "The Cinder update"} couldn’t be downloaded. Cinder tries again later. ` +
            (info!.pagesReady ? "User Settings → Cinder Settings → Plugins → Updater says why." : "See launcher.log for the reason."), Toasts.Type.FAILURE);
        tellNow(info);
    }, SOON_EVERY_MS);
}

const settings = definePluginSettings({
    page: {
        type: OptionType.COMPONENT,
        description: "Updater",
        component: () => <UpdaterPage />,
    },
    seen: {   // the last update result that was told, and the last release whose notice the user closed or answered
        type: OptionType.STRING,
        description: "",
        default: "",
        hidden: true,
    },
});

const versionLine = () => `Cinder ${version}${gitHash ? ` (${gitHash})` : ""}`;

function DiscordLine({ info }: { info: UpdateInfo | null; }) {
    const v = describeEnd(endOf(info));
    if (!v) return null;
    return (
        <>
            <Paragraph size="sm" style={{ color: v.last ? "var(--text-danger)" : "var(--text-muted)" }}>{v.detail ? `${v.text} ${v.detail}` : v.text}</Paragraph>
            {v.action && <Button size="small" className={Margins.top8} onClick={() => { askDiscord(v.action!); N.requestRedraw?.(); }}>{v.button}</Button>}
        </>
    );
}

function Notes({ view }: { view: View; }) {
    if (!view.notes && !view.notesUrl) return null;
    // Release notes are markdown; Cinder's text has no markdown here, so lines are shown as they are
    // (headings bold, list dashes kept).
    const lines = (view.notes ?? "").split(/\r?\n/).filter((l, i, a) => l.trim() || (i > 0 && a[i - 1].trim()));
    return (
        <Card defaultPadding className={Margins.top16}>
            <Heading tag="h5">{`What's new in Cinder ${view.latest}`}</Heading>
            <Flex flexDirection="column" gap={2} className={Margins.top8}>
                {lines.map((l, i) => /^#+\s/.test(l)
                    ? <Paragraph key={i} size="md" weight="semibold">{l.replace(/^#+\s*/, "")}</Paragraph>
                    : <Paragraph key={i} size="sm">{l}</Paragraph>)}
            </Flex>
            {view.notesUrl && <Link href={view.notesUrl} className={Margins.top8}>Full changelog</Link>}
        </Card>
    );
}

export function UpdaterPage() {
    const info = readInfo();
    const view = describe(info);
    poll(view.busy ? 2000 : 15000);
    const act = (a: Exclude<Action, null>) => {
        const sent = request(a, offerOf(view));   // (the release this page shows)
        if (sent === "failed") showToast("Cinder couldn’t send the request to the launcher. Try again or check Cinder’s log.", Toasts.Type.FAILURE);
        else if (sent === "off") { /* request() said why */ }
        else if (a === "check") showToast("Checking for updates...", Toasts.Type.MESSAGE);
        else if (a === "install") showToast("Downloading the update...", Toasts.Type.MESSAGE);
        else showToast("Cinder will try to restart Discord to install the update.", Toasts.Type.MESSAGE);
        N.requestRedraw?.();
    };
    const label = LABELS[view.action ?? "check"];
    const canSwitch = !!info?.installed && info.mode !== "off";
    return (
        <section>
            <Heading tag="h4">Version</Heading>
            <Paragraph size="sm">{versionLine()}</Paragraph>
            {info?.build && <Paragraph size="sm" style={{ color: "var(--text-muted)" }}>{`Discord ${info.build.replace(/^phoenix-/, "")}`}</Paragraph>}
            <DiscordLine info={info} />
            {info?.state?.current && <Paragraph size="sm" style={{ color: "var(--text-muted)" }}>{`Installed release: ${info.state.current}`}</Paragraph>}

            <Heading tag="h4" className={Margins.top16}>Updates</Heading>
            <Paragraph size="md" weight="medium">{view.status}</Paragraph>
            {view.detail && <Paragraph size="sm" style={{ color: "var(--text-muted)" }}>{view.detail}</Paragraph>}
            {view.last && <Paragraph size="sm" style={{ color: "var(--text-muted)" }}>{lastLine(view.last)}{filesLine(view.last)}{view.startupAdvice && " " + view.startupAdvice}</Paragraph>}
            <Flex gap={8} className={Margins.top8}>
                {view.action && <Button size="small" onClick={() => act(view.action!)}>{label}</Button>}
                {view.action === "restart" && <Button size="small" variant="secondary" onClick={() => act("check")}>Check for Updates</Button>}
            </Flex>
            <Notes view={view} />

            <div className={Margins.top16}>
                <FormSwitch
                    title="Automatically update"
                    description={info?.mode === "off"
                        ? offLine(info)
                        : `Download updates in the background and install them ${installsWhen(info)}. With this off, Cinder tells you about an update and installs it only after you select Update now.` +
                          (info?.platform === "linux" ? " If Cinder downloaded your Discord, the same goes for its new versions (about 340 MB, at least every two weeks)." : "")}
                    value={info?.mode === "auto"}
                    disabled={!canSwitch}
                    onChange={(v: boolean) => {
                        if (!N.updateSetMode?.(v ? "auto" : "notify")) showToast("Cinder couldn’t save your update preference in launcher.json. Check Cinder’s log for details.", Toasts.Type.FAILURE);
                        N.requestRedraw?.();
                    }}
                    hideBorder
                />
            </div>
        </section>
    );
}

// What the launcher found in Cinder's app folder that isn't Cinder's (launcher/updater.py set_aside): never deleted.
export function filesLine(last: NonNullable<View["last"]>) {
    return (last.kept ? ` The files in Cinder’s app folder that aren’t Cinder’s are now in ${last.kept}.` : "") +
        (last.left ? ` Some files of yours are still in ${last.left}. Cinder tries to move them again with the next update.` : "");
}
export function lastLine(last: NonNullable<View["last"]>) {
    if (last.result === "ok") return `Last update: Cinder ${last.version} installed.`;
    if (last.crashed) return `Cinder ${last.version} was taken back: Discord crashed right after it was installed. Your previous version of Cinder was restored, and ${last.version} isn’t installed again.`;
    if (last.result === "rolled-back") return `Cinder ${last.version} couldn’t prepare Discord. Your previous version of Cinder was restored.`;
    if (last.result === "retry") return `Cinder ${last.version} couldn’t be installed. The launcher will try again later.`;
    if (last.result === "not-installed") return `Cinder ${last.version} could not be installed: ${last.why ?? "see launcher.log"}.`;
    return `Cinder ${last.version} failed to install: ${last.why ?? "see launcher.log"}.`;
}

// Redraw the page while it is open (it reads update.json when drawn), faster while something is
// under way. Once the page has not been drawn for a while (closed), the timer stops.
let pollTimer: any = null, pollEvery = 0, drawnAt = 0;
function poll(ms: number) {
    drawnAt = Date.now();
    if (pollTimer && pollEvery === ms) return;
    stopPoll();
    pollEvery = ms;
    pollTimer = setInterval(() => {
        if (Date.now() - drawnAt > pollEvery + 5000) stopPoll();
        else N.requestRedraw?.();
    }, ms);
}
function stopPoll() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    pollEvery = 0;
}

// ---- notices and toasts (always; the only UI where the settings pages are off) ----------------

export interface Seen {
    result?: string; notice?: string;
    auto?: boolean;                                 // knows that updates are automatic, or never had it otherwise
    discord?: { key: string; at: number; };         // the notice about the end of this Discord (./discord.ts)
}
const readSeen = (): Seen => { try { return JSON.parse(settings.store.seen || "{}"); } catch { return {}; } };
const writeSeen = (s: Seen) => { settings.store.seen = JSON.stringify(s); };

// What to tell now, given the state and what was told before (seen: what that is once the user has seen it). Pure: tested.
export function tell(info: UpdateInfo | null, seen: Seen): { toast?: { text: string; ok: boolean; }; notice?: { key: string; text: string; button: string; action: Action; offer?: Offer; quiet?: boolean; }; line?: string; seen: Seen; } {
    const out: ReturnType<typeof tell> = { seen: { ...seen } };
    if (!info?.supported || !info.installed) return out;
    if (info.mode === "auto" && info.chosen === false && !seen.auto)
        out.line = `Cinder now updates by itself. You can change that ${info.pagesReady ? "in Plugins → Updater" : isLinux(info) ? `with ${command("notify")}` : "with \"updates\": \"notify\" in launcher.json"}.`;
    const st = info.state ?? {};
    const last = st.last;
    const view = describe(info);
    const advice = view.startupAdvice;
    // "retry" is not final: the launcher tries again, and only its last word is told.
    if (typeof last?.version === "string" && ["ok", "rolled-back", "not-installed"].includes(last.result)) {
        const key = `${last.version}|${last.result}|${last.at ?? ""}`;
        if (seen.result !== key) {
            out.seen.result = key;
            if (advice || seen.result !== undefined || !last.at || Date.now() - Date.parse(last.at) < 7 * 864e5)
                out.toast = last.result === "ok"
                    ? { text: `Cinder updated to ${last.version}${advice ? ". " + advice : ""}`, ok: true }
                    : last.result === "not-installed"
                    ? { text: `Cinder ${last.version} could not be installed. Your previous version is still in place. See launcher.log for details.`, ok: false }
                    : { text: lastLine(last as NonNullable<View["last"]>), ok: false };
        }
    }
    // (keyed by the build: a release published again under another build is told again, since a
    // yes for the old build does not install it)
    if (view.action === "restart" && view.latest) {
        const key = `staged|${view.build}`;
        // One that goes in by itself is told once, whatever the user does with the notice (quiet): when Discord closes, or, when
        // Windows was shut down with Discord open, before Discord's next start (launcher/cinder.py install_before_start). On Linux
        // always before Discord's next start.
        const byItself = info.mode === "auto" || !!st.wanted;
        if (seen.notice !== key) {
            out.seen.notice = key;
            out.notice = { key, text: !byItself
                ? `Cinder ${view.latest} is ready to install.`
                : `Cinder ${view.latest} is ready. You don’t need to do anything: it installs ${installsWhen(info)}.${info.pagesReady && (view.notes || view.notesUrl) ? " What’s new: Plugins → Updater." : ""}`, button: "Restart now", action: "restart", offer: offerOf(view), quiet: byItself };
        }
    } else if (view.action === "install" && info.mode === "notify" && view.latest) {
        const key = `available|${view.build}`;
        if (seen.notice !== key) {
            out.seen.notice = key;
            out.notice = { key, text: `Cinder ${view.latest} is available.`, button: "Update now", action: "install", offer: offerOf(view) };
        }
    }
    return out;
}

export function notificationClick(action: Action, pagesReady: boolean, offer?: Offer): Sent {
    if (action === "restart" && pagesReady) {
        showToast("To install it now: Cinder Settings → Plugins → Updater → Restart.", Toasts.Type.MESSAGE);
        return "sent";
    }
    const sent = request("install", offer);   // (the release the notice showed)
    if (sent === "failed") showToast("Cinder couldn’t send the request to the launcher. Try again or check Cinder’s log.", Toasts.Type.FAILURE);
    if (sent !== "sent") return sent;
    const when = installsWhen(readInfo());
    showToast(action === "restart" ? `The Cinder update installs ${when}.`
        : `Cinder will download the update and install it ${when}.`, Toasts.Type.MESSAGE);
    return sent;
}

let tellTimer: any = null;
// The notices of this session: each comes once per start, until the user closed it or pressed its button.
const toldNow = new Set<string>();
// The ones that were closed or answered since the start: not again before the next one, whatever happens to the release.
const answeredNow = new Set<string>();
// Takes back the notices that offer something else than key; that one may be told again.
const takeBack = (key?: string) => removeNotices((n: any) =>
    n.updateKey !== undefined && n.updateKey !== key && (toldNow.delete(n.updateKey), true));
// A check that runs or failed, or a state that can't be read, says nothing about the release on offer.
const isUnsettled = (info: UpdateInfo | null) => !info?.state?.state || ["checking", "downloading", "failed"].includes(info.state.state);
export function tellNow(given?: UpdateInfo | null) {
    const info = given !== undefined ? given : readInfo();
    const seen = readSeen();
    const t = tell(info, seen);
    // What a notice would offer now. Not while Update now was just clicked: it is downloading.
    const now = tell(info, { ...seen, notice: undefined }).notice;
    const offered = soonTimer && now?.action === "install" ? undefined : now?.key;
    if (offered || soonTimer || !isUnsettled(info)) takeBack(offered);   // (one that still offers what is no longer so)
    if (t.seen.result !== seen.result) writeSeen({ ...seen, result: t.seen.result });
    if (t.toast) showToast(t.toast.text, t.toast.ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
    if (SelectedChannelStore.getVoiceChannelId()) return;   // nothing over a call: a later round tells it
    if (t.line && !toldNow.has("auto")) {
        toldNow.add("auto");
        showNotice({ message: t.line, everyAccount: true, toast: true, onShown: () => writeSeen({ ...readSeen(), auto: true }) });
    }
    // Every notice tell() gives, also with the settings pages on: in notify mode a user who never
    // opens Plugins > Updater would otherwise never hear of an update.
    if (t.notice && t.notice.key === offered && !toldNow.has(t.notice.key) && !answeredNow.has(t.notice.key)) {
        const { action, offer, key, quiet } = t.notice;
        toldNow.add(key);
        const answered = () => { answeredNow.add(key); writeSeen({ ...readSeen(), notice: key }); };
        const notice = {
            message: t.notice.text,
            buttonText: t.notice.button,
            updateKey: key,
            everyAccount: true,
            onShown: quiet ? () => writeSeen({ ...readSeen(), notice: key }) : undefined,
            onClosed: answered,
            callback: ({ dismiss }: any) => {
                if (request(action!, offer) === "failed")   // (the notice stays, to try again)
                    return showToast("Cinder couldn’t send the request to the launcher. Try again or check Cinder’s log.", Toasts.Type.FAILURE);
                answered();
                dismiss?.();
            },
            // Without Phoenix's notice bar (also on the login page) the notice is a system notification, clicked anywhere:
            // that click never closes Discord. It asks for the install (a download; it goes in when
            // Discord closes), or with the settings pages, says where to act. One that goes in by itself needs no click: without
            // those pages it names none.
            notificationButton: action !== "restart" ? undefined
                : info?.pagesReady ? "See how to install it now" : quiet ? "" : `Install ${installsWhen(info)}`,
            onNotificationClick: () => {
                if (notificationClick(action, !!info?.pagesReady, offer) !== "failed") answered();
            },
        };
        showNotice(notice);
    }
}

export default definePlugin({
    name: "Updater",
    description: "Shows Cinder's version and updates, with the changelog; Cinder updates itself from its launcher",
    authors: [Devs.Ven, Devs.Inimi],
    privacy: [
        { text: "Cinder gets patch maps and updates from its own server, on Windows and Linux by itself. launcher.json can turn updates off.",
          contacts: ["cinder.inimi.dev"] },
    ],
    security: [],
    required: true,
    settings,

    start() {
        // The first updateInfo() (here, 15 s in, once the settings pages are set up) logs "updater ui:
        // settings pages off on this build" where they are off (core/updater_native.cpp).
        // Somebody who starts Cinder for the first time (the welcome comes later) has never known updates that ask first.
        if (!readSeen().auto && N.settingGet?.("Cinder", "welcomeSeen") !== "true") writeSeen({ ...readSeen(), auto: true });
        setTimeout(tellNow, 15000);              // after start-up, not over the splash
        tellTimer = setInterval(tellNow, 10 * 60 * 1000);
        setTimeout(() => tellEnd(readInfo()), 20000);
        startEnd(readInfo, { get: () => readSeen().discord, set: discord => writeSeen({ ...readSeen(), discord }) });
    },
    stop() {
        if (tellTimer) clearInterval(tellTimer);
        tellTimer = null;
        stopSoon();
        stopEnd();
        stopPoll();
    },
});
