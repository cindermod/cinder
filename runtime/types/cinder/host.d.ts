import type { HostFeature } from "@utils/types";

/** Can Cinder do this on this system, now or once Discord has loaded it? Most plugins don't need to ask: see `requires`. */
export function hostHas(feature: HostFeature | (string & {})): boolean;
/** `"starting"`: once Discord has loaded it. `"missing"`: this version of Discord broke it. */
export function hostState(feature: HostFeature | (string & {})): "yes" | "starting" | "no" | "missing";
/** The system that Discord runs on. */
export function hostPlatform(): "windows" | "macos" | "linux" | "ios" | "android" | "unknown";
/** What Cinder's part for this system says about itself. */
export function hostInfo(): {
    platform?: string;
    /** Discord's own version. */
    clientVersion?: string;
    [field: string]: unknown;
} | null;
