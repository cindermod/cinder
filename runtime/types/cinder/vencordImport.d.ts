/** @internal What a Vencord export would change here. */
export interface ImportPlan {
    matched: number;
    on: string[];
    off: string[];
    options: { plugin: string; key: string; from: any; to: any }[];
    unknownOn: string[];
    unknownOff: string[];
    unknownOptions: { plugin: string; key: string; why: string }[];
    other: string[];
}
/** @internal null when the text isn't an export. */
export function planImport(text: string): ImportPlan | null;
/** @internal */
export function applyImport(plan: ImportPlan, withOff?: boolean): { ok: boolean; backup?: string };
