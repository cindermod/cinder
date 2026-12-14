// Cinder extension (Vencord patches webpack instead): see and change gateway dispatches before
// Phoenix handles them. The handler gets the raw payload `d` (snake_case, as Discord sends it);
// return a new object to replace it, null to drop the event, or nothing to leave it as is.
// Plugins can also use the `gateway: { MESSAGE_CREATE(d) {...} }` field of definePlugin.
const C = globalThis.__cinder;

export function addGatewayInterceptor(type, fn) {
    if (!C.gatewayInterceptors.has(type)) C.gatewayInterceptors.set(type, new Set());
    C.gatewayInterceptors.get(type).add(fn);
    globalThis.__native.gatewayWant(type);
    return () => removeGatewayInterceptor(type, fn);
}

export function removeGatewayInterceptor(type, fn) {
    C.gatewayInterceptors.get(type)?.delete(fn);
}

// Commands Phoenix sends to the main gateway (op 3 presence, op 2 identify, ...). `op` is a number or
// a name from GatewayOpcodes. Return a new `d` to change the command, or nothing to send it as is.
// Plugins can use the `gatewaySend: { PRESENCE_UPDATE(d) {...} }` field instead.
export const GatewayOpcodes = C.GatewayOpcodes;

export function addGatewaySendInterceptor(op, fn) {
    const key = C.sendKey(String(op));
    if (!C.gatewayInterceptors.has(key)) C.gatewayInterceptors.set(key, new Set());
    C.gatewayInterceptors.get(key).add(fn);
    globalThis.__native.gatewayWant(key);
    return () => C.gatewayInterceptors.get(key)?.delete(fn);
}
