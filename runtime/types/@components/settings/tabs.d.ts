import type { ComponentType, ReactNode } from "react";

// Vencord's tabs are Cinder's page in Discord's settings, which only the user can open.
/** @deprecated Draws nothing: see Cinder's page. */
export function VencordTab(): null;
/** @deprecated Draws nothing: see Cinder's page. */
export function PluginsTab(): null;
/** @deprecated Draws nothing: see Cinder's page. */
export function ThemesTab(): null;
/** @deprecated Draws nothing: see Cinder's page. */
export function UpdaterTab(): null;
/** @deprecated Draws nothing: see Cinder's page. */
export function BackupAndRestoreTab(): null;
/** @deprecated Draws nothing: see Cinder's page. */
export function CloudTab(): null;
/** @deprecated Draws nothing: see Cinder's page. */
export function PatchHelperTab(): null;
/** @deprecated Does nothing here. */
export function openPluginModal(...args: any[]): void;
/** @deprecated Does nothing here. */
export function openContributorModal(...args: any[]): void;
/** What a tab of a plugin's own is in. */
export function SettingsTab(props: { children?: ReactNode }): ReactNode;
/** The component in an ErrorBoundary. */
export function wrapTab<P>(component: ComponentType<P>, name: string): ComponentType<P>;
/** Opens a plugin's own tab in a window. */
export function openSettingsTabModal(Tab: ComponentType<any>): void;
