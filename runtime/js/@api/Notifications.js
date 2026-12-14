// Vencord's showNotification, shown as a Windows notification. onClick runs when it is clicked.
const C = globalThis.__cinder;
const N = globalThis.__native;

let nextId = 1;
const clicks = new Map();
C.notificationClick = id => {
    const fn = clicks.get(id);
    clicks.delete(id);
    try { fn?.(); } catch (e) { C.report("notification click", e); }
};

export function showNotification({ title, body, onClick, permanent, noPersist, icon, image, color, richBody, dismissOnClick, onClose } = {}) {
    const id = String(nextId++);
    if (onClick) {
        clicks.set(id, onClick);
        if (clicks.size > 64) clicks.delete(clicks.keys().next().value);
    }
    N.notify(String(title ?? "Cinder"), String(body ?? ""), id);
}

export async function requestPermission() { return true; }
export function getNotificationLog() { return []; }
export function useLogs() { return []; }
