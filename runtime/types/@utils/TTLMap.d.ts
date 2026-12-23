/** A Map whose entries go away after expiryMs. The timers are the plugin's that set them. */
export class TTLMap<K, V> extends Map<K, V> {
    constructor(expiryMs: number, onExpire?: (key: K, value: V) => void);
    expiryMs: number;
}
