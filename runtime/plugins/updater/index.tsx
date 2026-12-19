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
    state: any;              // update.json (launcher/updater.py)
}

export function readInfo(): UpdateInfo | null {
    try {
        const s = N.updateInfo?.();
        return s ? JSON.parse(s) : null;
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
    notes?: string;
    notesUrl?: string;
    last?: { version: string; result: string; at?: string; why?: string; };
}

// What the page and the notices show for a state. Pure: tested in test/updater_test.mjs.
export function describe(info: UpdateInfo | null): View {
    if (!info) return { status: "The updater is not available in this Cinder build.", action: null, busy: false };
    if (!info.supported) return { status: "Cinder updates itself on Windows only for now.", detail: "Update by running the installer again.", action: null, busy: false };
    if (!info.installed) return { status: "This Cinder is not an installed copy (a development build).", detail: "Nothing to update here.", action: null, busy: false };
    const st = info.state ?? {};
    const latest = typeof st.latest === "string" ? st.latest : undefined;
    const notes = typeof st.notes === "string" && st.notes.trim() ? st.notes : undefined;
    const notesUrl = typeof st.notes_url === "string" && st.notes_url.startsWith("https://") ? st.notes_url : undefined;
    const last = st.last && typeof st.last === "object" && st.last.version ? st.last : undefined;
    const error = typeof st.error === "string" && st.error ? st.error : undefined;
    const base = { latest, notes, notesUrl, last };
    const check: Action = info.mode === "off" ? null : "check";
    switch (st.state) {
        case "checking":
            return { ...base, status: "Checking for updates...", action: null, busy: true };
        case "downloading":
            return { ...base, status: `Downloading Cinder ${latest}...`, action: null, busy: true };
        case "staged":
            return { ...base, status: `Cinder ${latest} is ready.`, detail: error ?? "It installs when you close Discord, or now with Restart.", action: "restart", busy: false };
        case "available":
            // An error here means this release cannot go in from here (Discord build not listed yet,
            // it needs the installer...): say why, no button that cannot work.
            return error
                ? { ...base, status: `Cinder ${latest} is available.`, detail: error, action: check, busy: false }
                : { ...base, status: `Cinder ${latest} is available.`, detail: info.mode === "auto" ? "It is downloading in the background." : undefined, action: "install", busy: info.mode === "auto" || info.requested };
        case "failed":
            return { ...base, status: "The last update check failed.", detail: error, action: check, busy: false };
        default:
            if (info.requested) return { ...base, status: "Checking for updates...", action: null, busy: true };
            return { ...base, status: error && !last?.why ? "Cinder cannot check for updates yet." : "Cinder is up to date.", detail: error, action: check, busy: false };
    }
}

// The settings page asks the launcher to act; false when the request could not be written.
export function request(action: Exclude<Action, null>): boolean {
    if (!N.updateRequest?.(action)) return false;
    if (action === "restart") N.updateQuit?.();   // returns only if Discord is not closed
    return true;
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

export function UpdaterPage() {
    const info = readInfo();
    const view = describe(info);
    poll(view.busy ? 2000 : 15000);
    const act = (a: Exclude<Action, null>) => {
        if (!request(a)) showToast("Cinder could not ask the launcher (see Cinder's log).", Toasts.Type.FAILURE);
        else if (a === "check") showToast("Checking for updates...", Toasts.Type.MESSAGE);
        else if (a === "install") showToast("Downloading the update...", Toasts.Type.MESSAGE);
        else showToast("Close Discord to install the update.", Toasts.Type.MESSAGE);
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
            <Notes view={view} />

            <div className={Margins.top16}>
                <FormSwitch
                    title="Automatically update"
                    description={info?.mode === "off"
                        ? "Updates are off in launcher.json (\"updates\": \"off\")."
                        : "Download new Cinder releases in the background; they install when you close Discord. Off (the default until releases are signed): Cinder asks first."}
                    value={info?.mode === "auto"}
                    disabled={!canSwitch}
                    onChange={(v: boolean) => {
                        if (!N.updateSetMode?.(v ? "auto" : "notify")) showToast("Cinder could not change launcher.json (see Cinder's log).", Toasts.Type.FAILURE);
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
    if (last.result === "rolled-back") return `Cinder ${last.version} could not start Discord here and was rolled back.`;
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

export interface Seen { result?: string; notice?: string; }
const readSeen = (): Seen => { try { return JSON.parse(settings.store.seen || "{}"); } catch { return {}; } };
const writeSeen = (s: Seen) => { settings.store.seen = JSON.stringify(s); };

// What to tell now, given the state and what was told before. Pure: tested.
export function tell(info: UpdateInfo | null, seen: Seen): { toast?: { text: string; ok: boolean; }; notice?: { key: string; text: string; button: string; action: Action; }; seen: Seen; } {
    const out: ReturnType<typeof tell> = { seen: { ...seen } };
    if (!info?.supported || !info.installed) return out;
    const st = info.state ?? {};
    const last = st.last;
    if (last?.version && last.result) {
        const key = `${last.version}|${last.result}|${last.at ?? ""}`;
        if (seen.result !== key) {
            out.seen.result = key;
            if (seen.result !== undefined || !last.at || Date.now() - Date.parse(last.at) < 7 * 864e5)
                out.toast = last.result === "ok"
                    ? { text: `Cinder updated to ${last.version}`, ok: true }
                    : { text: `Cinder ${last.version} could not start Discord here; Cinder stays at the previous release`, ok: false };
        }
    }
    const view = describe(info);
    if (view.action === "restart" && view.latest) {
        const key = `staged|${view.latest}`;
        if (seen.notice !== key) {
            out.seen.notice = key;
            out.notice = { key, text: `Cinder ${view.latest} is ready. It installs when you close Discord.`, button: "Restart now", action: "restart" };
        }
    } else if (view.action === "install" && info.mode === "notify" && view.latest) {
        const key = `available|${view.latest}`;
        if (seen.notice !== key) {
            out.seen.notice = key;
            out.notice = { key, text: `Cinder ${view.latest} is available.`, button: "Update now", action: "install" };
        }
    }
    return out;
}

let tellTimer: any = null;
function tellNow() {
    const info = readInfo();
    const t = tell(info, readSeen());
    writeSeen(t.seen);
    if (t.toast) showToast(t.toast.text, t.toast.ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
    // With the settings pages on, the page has the buttons: a notice only for a ready release.
    if (t.notice && (!info?.pagesReady || t.notice.action === "restart")) {
        const { action } = t.notice;
        showNotice(t.notice.text, t.notice.button, ({ dismiss }: any) => {
            if (!request(action!)) showToast("Cinder could not ask the launcher (see Cinder's log).", Toasts.Type.FAILURE);
            dismiss?.();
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
        stopPoll();
    },
});
