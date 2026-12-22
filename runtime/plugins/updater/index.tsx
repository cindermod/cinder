/*
 * Cinder's Updater, after Vencord's Updater tab (src/components/settings/tabs/updater): the
 * version, "Check for Updates", the new release's changelog, "Update now" / "Restart" and the
 * automatic-update switch. Cinder updates itself from the launcher, not from inside Discord
 * (launcher/updater.py, docs/updater.md): the sign-in watcher checks, downloads (size and SHA-256
 * against the release manifest), and installs once Discord is closed, rolling back a release that
 * cannot patch Discord. This plugin only shows that state and hands the launcher requests through
 * __native.update* (core/updater_native.cpp); it downloads nothing itself.
 *
 * Cinder's settings pages are built natively and have no room for a plugin's own tab, so the
 * Updater is this plugin's settings (Plugins > Updater). On a Discord build where Cinder's settings
 * pages are off, the same things come as notices instead: "Cinder X is available" (Update now) in
 * notify mode, "Cinder X is ready" (Restart) once downloaded, and a toast after an update or a
 * rollback.
 */

import { showNotice } from "@api/Notices";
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
import { showToast, Toasts } from "@webpack/common";
import { gitHash, version } from "cinder/version";

const N = (globalThis as any).__native;

export interface UpdateInfo {
    supported: boolean;      // this platform has the self-update (Windows for now)
    installed: boolean;      // an installed Cinder (app\Cinder.exe), not a dev build
    build: string;           // the running Discord build ("phoenix-2.0.101321")
    pagesReady: boolean;     // Cinder's settings pages work on this build
    mode: string;            // launcher.json "updates": auto | notify | off
    requested: boolean;      // a request is waiting for the launcher
    requestedSince?: number; // when this page first saw it waiting (ms; readInfo)
    watcher?: boolean;       // while a request waits: a launcher watcher is running (busy, maybe)
    state: any;              // update.json (launcher/updater.py)
    discord?: any;           // discord-update.json (launcher/cinder.py discord_page): Discord's own update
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
export type DiscordAction = "discord-now" | "discord-skip" | "discord-restart";

export interface View {
    status: string;          // one line: where the update is
    detail?: string;         // why not, or what happens next
    action: Action;          // the main button
    busy: boolean;           // checking or downloading: poll often
    latest?: string;
    build?: string;          // the exact build of latest (update.json latest_build)
    notes?: string;
    notesUrl?: string;
    last?: { version: string; result: string; at?: string; why?: string; };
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
const OFF = "Updates are off in launcher.json (\"updates\": \"off\")."

// What the page and the notices show for a state. Pure: tested in test/updater_test.mjs.
export function describe(info: UpdateInfo | null, now = Date.now()): View {
    if (!info) return { status: "The updater is not available in this Cinder build.", action: null, busy: false };
    if (!info.supported) return { status: "Cinder updates itself on Windows only for now.", detail: "Update by running the installer again.", action: null, busy: false };
    if (!info.installed) return { status: "This Cinder is not an installed copy (a development build).", detail: "Nothing to update here.", action: null, busy: false };
    const st = info.state ?? {};
    const latest = typeof st.latest === "string" && st.latest ? st.latest : undefined;
    const build = latest && (typeof st.latest_build === "string" && st.latest_build ? st.latest_build : latest);
    const name = latest ? `Cinder ${latest}` : "A Cinder update";
    const notes = typeof st.notes === "string" && st.notes.trim() ? st.notes : undefined;
    const notesUrl = typeof st.notes_url === "string" && st.notes_url.startsWith("https://") ? st.notes_url : undefined;
    const last = st.last && typeof st.last === "object" && typeof st.last.version === "string" ? st.last : undefined;
    const error = typeof st.error === "string" && st.error ? st.error : undefined;
    const base = { latest, build, notes, notesUrl, last };
    const off = info.mode === "off";
    const check: Action = off ? null : "check";
    const checkedAt = typeof st.checked_at === "number" ? st.checked_at * 1000 : 0;
    const stale = checkedAt > 0 && now - checkedAt > (st.state === "downloading" ? DOWNLOAD_STALE_MS : STALE_MS);
    // a request nobody takes (no watcher could start): say so instead of spinning
    const waiting = info.requested && !off;
    const waited = waiting && info.requestedSince ? now - info.requestedSince : 0;
    const ignored = waited > (info.watcher ? BUSY_WATCHER_MS : REQUEST_STALE_MS);
    const busyWatcher = !ignored && info.watcher === true && waited > REQUEST_STALE_MS;
    const notTaken = { status: "The launcher did not take the request.", detail: "Check for Updates starts it again; if this stays, sign out and in again or run the Cinder installer.", action: check, busy: false };
    const applyingAt = Date.parse(st.applying?.at ?? "");
    switch (st.state) {
        case "checking":
        case "downloading":
            if (stale) return { ...base, status: "The last update check did not finish.", detail: "If updates are enabled, select Check for Updates to try again.", action: check, busy: false };
            return st.state === "checking"
                ? { ...base, status: "Checking for updates...", action: null, busy: true }
                : { ...base, status: `Downloading ${name}...`, action: null, busy: true };
        case "applying":
            if (applyingAt > 0 && now - applyingAt > APPLYING_STALE_MS)
                return { ...base, status: `Installing ${name} did not finish.`, detail: "The launcher puts the previous release back when it starts again (sign out and in, or restart the PC); if this stays, run the Cinder installer.", action: null, busy: false };
            return { ...base, status: `Installing ${name}...`, action: null, busy: true };
        case "rollback-pending":
            return { ...base, status: `${name} could not be installed.`, detail: error ?? "The launcher will try to restore your previous version of Cinder.", action: null, busy: false };
        case "staged":
            if (off) return { ...base, status: `${name} is downloaded.`, detail: `${OFF} It is not installed.`, action: null, busy: false };
            return { ...base, status: `${name} is ready.`, action: "restart", busy: false,
                detail: error ?? (info.mode === "auto" || st.wanted ? "It installs when you close Discord, or now with Restart." : "Restart to install it now.") };
        case "available":
            if (off) return { ...base, status: `${name} is available.`, detail: OFF, action: null, busy: false };
            // An error here means this release cannot go in from here (Discord build not listed yet,
            // it needs the installer...): say why, no button that cannot work.
            return error
                ? { ...base, status: `${name} is available.`, detail: error, action: check, busy: false }
                : ignored ? { ...base, ...notTaken, action: "install" as Action }
                : { ...base, status: `${name} is available.`, detail: info.mode === "auto" ? "It is downloading in the background." : undefined, action: "install", busy: info.mode === "auto" || info.requested };
        case "failed":
            return { ...base, status: "The last update check failed.", detail: error, action: check, busy: false };
        default:
            if (ignored) return { ...base, ...notTaken };
            if (busyWatcher) return { ...base, status: "Waiting for the launcher...", detail: "Close any open Cinder launcher dialogs. If the launcher is preparing a new version of Discord, it will check for updates when it finishes.", action: null, busy: true };
            if (waiting) return { ...base, status: "Checking for updates...", action: null, busy: true };
            return { ...base, status: error && !last?.why ? "Cinder cannot check for updates yet." : "Cinder is up to date.", detail: error ?? (off ? OFF : undefined), action: check, busy: false };
    }
}

// ---- Discord's own updates --------------------------------------------------------------------

export interface DiscordView { build: string; status: string; detail: string; actions: { action: DiscordAction; label: string; }[]; }
// The launcher's watcher writes the file again every few minutes: an older one is from a watcher that
// is gone, and with it the hold. Nothing is claimed then.
export const DISCORD_STALE_MS = 45 * 60 * 1000;
const day = (seconds: any) => typeof seconds === "number" && seconds > 0
    ? new Date(seconds * 1000).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) : undefined;

// What the page says about an update of Discord. null: there is nothing to say. Pure: tested.
export function describeDiscord(info: UpdateInfo | null, now = Date.now()): DiscordView | null {
    const d = info?.discord;
    if (!info?.installed || !d || typeof d.build !== "string" || !/^\d+(\.\d+)+$/.test(d.build)) return null;
    if (typeof d.written !== "number" || Math.abs(now - d.written * 1000) > DISCORD_STALE_MS) return null;
    const name = `Discord ${d.build}`, without = "Without Cinder until Cinder supports it; then Cinder comes back by itself.";
    const update = { action: "discord-now" as const, label: "Update now" }, skip = { action: "discord-skip" as const, label: "Skip this update" };
    switch (d.what) {
        case "skipped": {
            const at = day(d.at), again = day(d.again);
            return { build: d.build, status: `You skipped ${name}${at ? ` on ${at}` : ""}.`, actions: [update],
                detail: `It comes as soon as Cinder supports it.${again ? ` If that takes longer, Cinder asks again on ${again}.` : ""} Update now: ${without[0].toLowerCase()}${without.slice(1)}` };
        }
        case "asked":
            return { build: d.build, status: `${name} is out, but Cinder doesn't support it yet.`, detail: `Update now: ${without[0].toLowerCase()}${without.slice(1)}`, actions: [update, skip] };
        case "coming":
            return { build: d.build, status: `${name} is out. Discord installs it by itself.`,
                detail: d.supported ? "Cinder supports it, and gets it ready when you close Discord." : without, actions: d.supported ? [] : [skip] };
        case "installed":
            return { build: d.build, status: `${name} is installed.`, detail: "Cinder gets it ready when you close Discord, or now with a restart.",
                actions: [{ action: "discord-restart", label: "Restart with Cinder" }] };
        default:
            return null;
    }
}

export function requestDiscord(action: DiscordAction, build: string): boolean {
    if (!N.updateRequest?.(action, build)) return false;
    if (action === "discord-restart") quitDiscordSoon();
    return true;
}

// Discord closes only once the watcher has taken the request: it is what opens Discord again.
function quitDiscordSoon(tries = 10) {
    N.updateQuit?.("discord");   // returns only if Discord is not closed
    if (tries > 1) setTimeout(() => quitDiscordSoon(tries - 1), 2000);
    else showToast("Cinder could not restart Discord now. Close Discord instead: Cinder gets it ready then.", Toasts.Type.MESSAGE);
}

const OFF_REFUSED = "Updates are off in launcher.json (\"updates\": \"off\"), so Cinder installs nothing. Set it to \"notify\" or \"auto\" to install updates.";
const isOff = () => readInfo()?.mode === "off";

// The page and the notices ask the launcher to act. "failed": the request could not be written;
// "off": install and restart are refused with updates off (an older notice or page), said here.
export type Sent = "sent" | "off" | "failed";
// The release a button or notice shows, sent with Update now and Restart: the release manifest is
// not signed yet, so the launcher installs only that release and build (a check may have found
// another one by the time it reads the request; then nothing goes in and the new one is shown).
export interface Offer { version: string; build: string; }
export const offerOf = (view: View): Offer | undefined =>
    view.latest && view.build ? { version: view.latest, build: view.build } : undefined;
export function request(action: Exclude<Action, null>, offer?: Offer): Sent {
    if (action !== "check" && isOff()) {
        showToast(OFF_REFUSED, Toasts.Type.MESSAGE);
        return "off";
    }
    const sent = action !== "check" && offer ? N.updateRequest?.(action, offer.version, offer.build) : N.updateRequest?.(action);
    if (!sent) return "failed";
    if (action === "restart") quitSoon();
    if (action === "install") tellSoon();
    return "sent";
}

// updateQuit closes Discord only once a watcher holds watch.lock (core/updater_native.cpp); one the
// request just started needs a moment, so Restart tries again for about 15 s, then says so.
function quitSoon(tries = 8) {
    N.updateQuit?.();   // returns only if Discord is not closed
    if (tries > 1) setTimeout(() => quitSoon(tries - 1), 2000);
    else showToast(isOff() ? OFF_REFUSED : "Cinder couldn’t restart Discord. Quit Discord completely to install the update.", Toasts.Type.MESSAGE);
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
    soonTimer = setInterval(() => {
        const info = readInfo();
        const st = info?.state ?? {};
        const done = st.state === "staged" || st.state === "failed" || (st.state === "idle" && !info?.requested) ||
            (st.state === "available" && !!st.error);
        if (++rounds >= SOON_ROUNDS || done) stopSoon();
        tellNow(info);
    }, SOON_EVERY_MS);
}

const settings = definePluginSettings({
    page: {
        type: OptionType.COMPONENT,
        description: "Updater",
        component: () => <UpdaterPage />,
    },
    seen: {   // the last update result and the last release a notice was shown for
        type: OptionType.STRING,
        description: "",
        default: "",
        hidden: true,
    },
});

const versionLine = () => `Cinder ${version}${gitHash ? ` (${gitHash})` : ""}`;

function Notes({ view }: { view: View; }) {
    if (!view.notes && !view.notesUrl) return null;
    // Release notes are markdown; Cinder's text has no markdown here, so lines are shown as they are
    // (headings bold, list dashes kept).
    const lines = (view.notes ?? "").split(/\r?\n/).filter((l, i, a) => l.trim() || (i > 0 && a[i - 1].trim()));
    return (
        <Card className={Margins.top16}>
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

function DiscordUpdate({ view }: { view: DiscordView; }) {
    const act = (a: DiscordAction) => {
        if (!requestDiscord(a, view.build)) showToast("Cinder could not ask the launcher (see Cinder's log).", Toasts.Type.FAILURE);
        else showToast(a === "discord-now" ? "Discord updates by itself in a while." : a === "discord-skip" ? "Skipped." : "Restarting Discord...", Toasts.Type.MESSAGE);
        N.requestRedraw?.();
    };
    return (
        <Card className={Margins.top16}>
            <Heading tag="h5">Discord's update</Heading>
            <Paragraph size="md" weight="medium" className={Margins.top8}>{view.status}</Paragraph>
            <Paragraph size="sm" style={{ color: "var(--text-muted)" }}>{view.detail}</Paragraph>
            <Flex gap={8} className={Margins.top8}>
                {view.actions.map((x, i) => <Button key={x.action} size="small" variant={i ? "secondary" : undefined} onClick={() => act(x.action)}>{x.label}</Button>)}
            </Flex>
        </Card>
    );
}

export function UpdaterPage() {
    const info = readInfo();
    const discord = describeDiscord(info);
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
    const label = view.action === "restart" ? "Restart" : view.action === "install" ? "Update now" : "Check for Updates";
    const canSwitch = !!info?.installed && info.mode !== "off";
    return (
        <section>
            <Heading tag="h4">Version</Heading>
            <Paragraph size="sm">{versionLine()}</Paragraph>
            {info?.build && <Paragraph size="sm" style={{ color: "var(--text-muted)" }}>{`Discord ${info.build.replace(/^phoenix-/, "")}`}</Paragraph>}
            {info?.state?.current && <Paragraph size="sm" style={{ color: "var(--text-muted)" }}>{`Installed release: ${info.state.current}`}</Paragraph>}

            <Heading tag="h4" className={Margins.top16}>Updates</Heading>
            <Paragraph size="md" weight="medium">{view.status}</Paragraph>
            {view.detail && <Paragraph size="sm" style={{ color: "var(--text-muted)" }}>{view.detail}</Paragraph>}
            {view.last && <Paragraph size="sm" style={{ color: "var(--text-muted)" }}>{lastLine(view.last)}</Paragraph>}
            <Flex gap={8} className={Margins.top8}>
                {view.action && <Button size="small" onClick={() => act(view.action!)}>{label}</Button>}
                {view.action === "restart" && <Button size="small" variant="secondary" onClick={() => act("check")}>Check for Updates</Button>}
            </Flex>
            {discord && <DiscordUpdate view={discord} />}
            <Notes view={view} />

            <div className={Margins.top16}>
                <FormSwitch
                    title="Automatically update"
                    description={info?.mode === "off"
                        ? "Updates are off in launcher.json (\"updates\": \"off\")."
                        : "Download and install updates automatically. Leave this off to have Cinder ask first. This is the default until releases are signed."}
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

function lastLine(last: NonNullable<View["last"]>) {
    if (last.result === "ok") return `Last update: Cinder ${last.version} installed.`;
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

export interface Seen { result?: string; notice?: string; discord?: string; }
const readSeen = (): Seen => { try { return JSON.parse(settings.store.seen || "{}"); } catch { return {}; } };
const writeSeen = (s: Seen) => { settings.store.seen = JSON.stringify(s); };

// What to tell now, given the state and what was told before. Pure: tested.
export function tell(info: UpdateInfo | null, seen: Seen): { toast?: { text: string; ok: boolean; }; notice?: { key: string; text: string; button: string; action: Action; offer?: Offer; }; seen: Seen; } {
    const out: ReturnType<typeof tell> = { seen: { ...seen } };
    if (!info?.supported || !info.installed) return out;
    const st = info.state ?? {};
    const last = st.last;
    // "retry" is not final: the launcher tries again, and only its last word is told.
    if (typeof last?.version === "string" && ["ok", "rolled-back", "not-installed"].includes(last.result)) {
        const key = `${last.version}|${last.result}|${last.at ?? ""}`;
        if (seen.result !== key) {
            out.seen.result = key;
            if (seen.result !== undefined || !last.at || Date.now() - Date.parse(last.at) < 7 * 864e5)
                out.toast = last.result === "ok"
                    ? { text: `Cinder updated to ${last.version}`, ok: true }
                    : last.result === "not-installed"
                    ? { text: `Cinder ${last.version} could not be installed. Your previous version is still in place. See launcher.log for details.`, ok: false }
                    : { text: `Cinder ${last.version} couldn’t prepare Discord. Your previous version of Cinder was restored.`, ok: false };
        }
    }
    const view = describe(info);
    // (keyed by the build: a release published again under another build is told again, since a
    // yes for the old build does not install it)
    if (view.action === "restart" && view.latest) {
        const key = `staged|${view.build}`;
        if (seen.notice !== key) {
            out.seen.notice = key;
            out.notice = { key, text: info.mode === "auto" || st.wanted
                ? `Cinder ${view.latest} is ready. It installs when you close Discord.`
                : `Cinder ${view.latest} is ready. Click Restart now to install it.`, button: "Restart now", action: "restart", offer: offerOf(view) };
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

export function notificationClick(action: Action, pagesReady: boolean, offer?: Offer) {
    if (action === "restart" && pagesReady) {
        showToast("Open User Settings → Cinder Settings → Plugins → Updater and select Restart to install the update.", Toasts.Type.MESSAGE);
        return;
    }
    const sent = request("install", offer);   // (the release the notice showed)
    if (sent === "failed") showToast("Cinder couldn’t send the request to the launcher. Try again or check Cinder’s log.", Toasts.Type.FAILURE);
    if (sent !== "sent") return;
    showToast(action === "restart" ? "The Cinder update installs when you close Discord."
        : "Cinder will download the update and install it when you close Discord.", Toasts.Type.MESSAGE);
}

// Once per build: Discord has installed an update, and a restart brings it with Cinder.
function tellDiscord(info: UpdateInfo | null) {
    const view = describeDiscord(info), seen = readSeen();
    if (!view || info?.discord?.what !== "installed" || seen.discord === view.build) return;
    writeSeen({ ...seen, discord: view.build });
    showNotice({
        message: `${view.status} ${view.detail}`,
        buttonText: "Restart with Cinder",
        callback: ({ dismiss }: any) => {
            if (!requestDiscord("discord-restart", view.build)) showToast("Cinder could not ask the launcher (see Cinder's log).", Toasts.Type.FAILURE);
            dismiss?.();
        },
        // (a Windows notification, clicked anywhere, never closes Discord)
        onNotificationClick: () => showToast("Close Discord when it suits you: Cinder gets the update ready then.", Toasts.Type.MESSAGE),
    });
}

let tellTimer: any = null;
export function tellNow(given?: UpdateInfo | null) {
    const info = given !== undefined ? given : readInfo();
    tellDiscord(info);
    const seen = readSeen();
    const t = tell(info, seen);
    if (soonTimer && t.notice?.action === "install") {   // Update now was just clicked: it is downloading
        t.notice = undefined;
        t.seen.notice = seen.notice;
    }
    if (JSON.stringify(t.seen) !== JSON.stringify(seen)) writeSeen(t.seen);
    if (t.toast) showToast(t.toast.text, t.toast.ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
    // Every notice tell() gives, also with the settings pages on: in notify mode a user who never
    // opens Plugins > Updater would otherwise never hear of an update.
    if (t.notice) {
        const { action, offer } = t.notice;
        showNotice({
            message: t.notice.text,
            buttonText: t.notice.button,
            callback: ({ dismiss }: any) => {
                if (request(action!, offer) === "failed") showToast("Cinder couldn’t send the request to the launcher. Try again or check Cinder’s log.", Toasts.Type.FAILURE);
                dismiss?.();
            },
            // Without Phoenix's notice bar the notice is a Windows notification, clicked anywhere:
            // that click never closes Discord. It asks for the install (a download; it goes in when
            // Discord closes), or with the settings pages, says where to act.
            onNotificationClick: () => notificationClick(action, !!info?.pagesReady, offer),
        });
    }
}

export default definePlugin({
    name: "Updater",
    description: "Shows Cinder's version and updates, with the changelog; Cinder updates itself from its launcher",
    authors: [Devs.Ven, Devs.Inimi],
    required: true,
    settings,

    start() {
        // The first updateInfo() (here, 15 s in, once the settings pages are set up) logs "updater ui:
        // settings pages off on this build" where they are off (core/updater_native.cpp).
        setTimeout(tellNow, 15000);              // after start-up, not over the splash
        tellTimer = setInterval(tellNow, 10 * 60 * 1000);
    },
    stop() {
        if (tellTimer) clearInterval(tellTimer);
        tellTimer = null;
        stopSoon();
        stopPoll();
    },
});
