import type { ReactNode } from "react";

/** What a setting's isValid said, as a text for the user, or null. */
export function resolveError(valid: boolean | string): string | null;
export interface SettingsSectionProps { id: string; name?: string; description?: ReactNode; error?: string | null; inlineSetting?: boolean; children?: ReactNode; }
export function SettingsSection(props: SettingsSectionProps): ReactNode;
