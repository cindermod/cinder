// notify(title, body, id): shown while the app is open; a tap says "clicked". The log of notifications
// (notifLogAdd, notifLogGet) needs a file, so only a system half has it. Without it @api/Notifications
// keeps the log until the app closes.
export default host => {
    let focused = true;
    return {
        native: {
            notify: (title, body, id) => host.send("show", String(title), String(body), String(id)),
            appFocused: () => focused,
        },
        from: {
            focus(on) { focused = !!on; },
            clicked(id) { host.cinder("notificationClick", id); },
        },
        connected: () => host.send("watch"),
        disconnected() { focused = true; },
    };
};
