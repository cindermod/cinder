/** @internal What Phoenix has nothing for. The first use is said in the log, once per thing. */
export function notHere(what: string, instead?: string): void;
/** @internal */
export function noComponent(what: string, instead?: string): (...args: any[]) => null;
/** @internal */
export function noFunction<T = undefined>(what: string, value?: T, instead?: string): (...args: any[]) => T;
/** @internal */
export function noAction(what: string, instead?: string): (...args: any[]) => Promise<never>;
/** @internal */
export function noStore(name: string): any;
/** @internal */
export const inventory: Set<any>;
