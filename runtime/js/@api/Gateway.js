// Cinder extension (Vencord patches webpack instead): see and change gateway dispatches before
// Phoenix handles them. The handler gets the raw payload `d` (snake_case, as Discord sends it);
// return a new object to replace it, null (or false) to drop the event, or nothing to leave it as is.
// Plugins can also use the `gateway: { MESSAGE_CREATE(d) {...} }` field of definePlugin.
const C = globalThis.__cinder;

// The native side counts the handlers per type and only copies a frame into JS while one is left
// (each want is matched by one unwant), so a removed interceptor costs nothing per event.
// watch: the handler only reads the frame (watchGatewayDispatch), counted apart natively.
function add(key, fn, watch = false) {
    if (!C.gatewayInterceptors.has(key)) C.gatewayInterceptors.set(key, new Set());
    const set = C.gatewayInterceptors.get(key);
    if (set.has(fn)) return;
    set.add(C.claim(fn));   // runs under the owner it was added under (js/cinder.js "owners")
    globalThis.__native.gatewayWant(key, watch);
}
function remove(key, fn, watch = false) {
    if (C.gatewayInterceptors.get(key)?.delete(fn)) globalThis.__native.gatewayUnwant?.(key, watch);
}

export function addGatewayInterceptor(type, fn) {
    add(type, fn);
    return () => removeGatewayInterceptor(type, fn);
}

export function removeGatewayInterceptor(type, fn) {
    remove(type, fn);
}

// Cinder core (the stores): see dispatches of a type without changing them. What fn returns is
// ignored, so Phoenix's gateway thread waits less for JS on this type when no plugin rewrites it
// (core/js_lock.h js_gateway_wait_ms). fn runs unowned. Returns the remove function.
export function watchGatewayDispatch(type, fn) {
    const watch = C.unowned(d => { fn(d); });
    add(type, watch, true);
    return () => remove(type, watch, true);
}

// Commands Phoenix sends to the main gateway (op 3 presence, op 2 identify, ...). `op` is a number or
// a name from GatewayOpcodes. Return a new `d` to change the command, or nothing to send it as is.
// Plugins can use the `gatewaySend: { PRESENCE_UPDATE(d) {...} }` field instead.
export const GatewayOpcodes = C.GatewayOpcodes;

export function addGatewaySendInterceptor(op, fn) {
    const key = C.sendKey(String(op));
    add(key, fn);
    return () => remove(key, fn);
}

// What your PRESENCE_UPDATE handler adds or hides has changed (a new song): others see it in a moment, without waiting for
// Phoenix's next presence. The one it sent last goes through all handlers again. Call it as often as you like: several calls
// make one update, one that says nothing new isn't sent, and Discord's limit is kept. Cinder calls it itself when the plugin
// starts or stops, when one of its options changes, and after a sign-in. False where Cinder can't (canRefreshPresence):
// there it shows with the next presence Phoenix sends.
export const refreshPresence = () => C.refreshPresence();
export const canRefreshPresence = () => C.canRefreshPresence();
