"""The desktop of a run: reads the client's accessibility tree, and stands in for the parts of a
desktop the client talks to over the session bus (notifications, the light/dark setting, opening links,
the file dialog). Orders come as one JSON object per line on stdin; each gets one line back, "ok <json>"
or "error <text>". What the client asked for goes to /out/desktop.jsonl."""
import json, os, sys, threading, time

import dbus, dbus.bus, dbus.lowlevel, dbus.mainloop.glib, dbus.service
import gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib

OUT = "/out/desktop.jsonl"
PORTAL = "org.freedesktop.portal.Desktop"
state = {"dark": True, "files": []}


def note(kind, **more):
    with open(OUT, "a") as f:
        f.write(json.dumps({"at": int(time.time() * 1000), "kind": kind, **more}) + "\n")


def plain(v):
    """A D-Bus value as JSON can hold it."""
    if isinstance(v, dict):
        return {str(k): plain(x) for k, x in v.items()}
    if isinstance(v, (bytes, dbus.ByteArray)):
        return f"<{len(v)} bytes>"
    if isinstance(v, (list, tuple)):
        return f"<{len(v)} bytes>" if len(v) > 64 and isinstance(v[0], dbus.Byte) else [plain(x) for x in v]
    if isinstance(v, bool) or isinstance(v, dbus.Boolean):
        return bool(v)
    if isinstance(v, int):
        return int(v)
    if isinstance(v, float):
        return float(v)
    return str(v)


class Notifications(dbus.service.Object):
    API = "org.freedesktop.Notifications"
    last = 0

    @dbus.service.method(API, in_signature="susssasa{sv}i", out_signature="u")
    def Notify(self, app, replaces, icon, title, body, actions, hints, timeout):
        n = int(replaces)
        if not n:
            Notifications.last += 1
            n = Notifications.last
        note("notification", id=n, app=str(app), title=str(title), body=str(body), actions=plain(actions), hints=plain(hints))
        return dbus.UInt32(n)

    @dbus.service.method(API, in_signature="u")
    def CloseNotification(self, n):
        note("notification-closed", id=int(n))
        self.NotificationClosed(n, 3)

    @dbus.service.method(API, out_signature="as")
    def GetCapabilities(self):
        return ["actions", "body", "body-markup", "icon-static", "persistence"]

    @dbus.service.method(API, out_signature="ssss")
    def GetServerInformation(self):
        return ("cinder-replay", "cinder", "1", "1.2")

    @dbus.service.signal(API, signature="uu")
    def NotificationClosed(self, n, reason):
        pass

    @dbus.service.signal(API, signature="us")
    def ActionInvoked(self, n, action):
        pass


class Portal(dbus.service.Object):
    """The portal calls the client makes: settings, OpenURI and FileChooser."""

    def request(self, options, results):
        # The answer comes as a signal on an object named after the caller, once the call has returned.
        sender = str(self.sender).lstrip(":").replace(".", "_")
        path = f"/org/freedesktop/portal/desktop/request/{sender}/{options.get('handle_token', 'cinder')}"
        def answer():
            msg = dbus.lowlevel.SignalMessage(path, "org.freedesktop.portal.Request", "Response")
            msg.append(dbus.UInt32(0 if results is not None else 1), dbus.Dictionary(results or {}, signature="sv"), signature="ua{sv}")
            bus.send_message(msg)
            return False
        GLib.timeout_add(50, answer)
        return dbus.ObjectPath(path)

    @dbus.service.method("org.freedesktop.DBus.Properties", in_signature="ss", out_signature="v")
    def Get(self, interface, name):
        return dbus.UInt32({"org.freedesktop.portal.FileChooser": 3, "org.freedesktop.portal.OpenURI": 4}.get(str(interface), 1))

    @dbus.service.method("org.freedesktop.DBus.Properties", in_signature="s", out_signature="a{sv}")
    def GetAll(self, interface):
        return {"version": self.Get(interface, "version")}

    def setting(self, space, key):
        if space == "org.freedesktop.appearance" and key == "color-scheme":
            return dbus.UInt32(1 if state["dark"] else 2)
        raise dbus.exceptions.DBusException("no such setting", name="org.freedesktop.portal.Error.NotFound")

    @dbus.service.method("org.freedesktop.portal.Settings", in_signature="ss", out_signature="v")
    def ReadOne(self, space, key):
        return self.setting(space, key)

    @dbus.service.method("org.freedesktop.portal.Settings", in_signature="ss", out_signature="v")
    def Read(self, space, key):
        return self.setting(space, key)

    @dbus.service.method("org.freedesktop.portal.Settings", in_signature="as", out_signature="a{sa{sv}}")
    def ReadAll(self, spaces):
        return {"org.freedesktop.appearance": {"color-scheme": self.setting("org.freedesktop.appearance", "color-scheme")}}

    @dbus.service.signal("org.freedesktop.portal.Settings", signature="ssv")
    def SettingChanged(self, space, key, value):
        pass

    @dbus.service.method("org.freedesktop.portal.OpenURI", in_signature="ssa{sv}", out_signature="o", sender_keyword="sender")
    def OpenURI(self, parent, uri, options, sender=None):
        self.sender = sender
        note("open", uri=str(uri))
        return self.request(options, {})

    # The file dialog: answers with the files that `pick` was given, else as if it was closed.
    @dbus.service.method("org.freedesktop.portal.FileChooser", in_signature="ssa{sv}", out_signature="o", sender_keyword="sender")
    def OpenFile(self, parent, title, options, sender=None):
        self.sender = sender
        files, state["files"] = state["files"], []
        note("file-dialog", title=str(title), files=files)
        return self.request(options, {"uris": dbus.Array([f"file://{f}" for f in files], signature="s")} if files else None)

    @dbus.service.method("org.freedesktop.portal.FileChooser", in_signature="ssa{sv}", out_signature="o", sender_keyword="sender")
    def SaveFile(self, parent, title, options, sender=None):
        self.sender = sender
        files, state["files"] = state["files"], []
        note("save-dialog", title=str(title), files=files, options=plain(options))
        return self.request(options, {"uris": dbus.Array([f"file://{f}" for f in files[:1]], signature="s")} if files else None)


STATE = Atspi.StateType
STATES = {STATE.FOCUSED: "focused", STATE.SELECTED: "selected", STATE.CHECKED: "checked", STATE.EXPANDED: "expanded", STATE.EDITABLE: "editable", STATE.PRESSED: "pressed"}
SPI = "org.a11y.atspi."
reader = None   # the accessibility bus


def tree():
    """Every element of the client's windows, in order, with its depth. The client hands out the whole tree in
    one answer (Cache.GetItems); only places and texts are asked for one by one, all at once."""
    global reader
    if not reader:
        address = dbus.Interface(bus.get_object("org.a11y.Bus", "/org/a11y/bus"), "org.a11y.Bus").GetAddress()
        reader = dbus.bus.BusConnection(str(address))
    link = reader
    items, waiting = {}, set()
    wait = GLib.MainLoop()
    call = lambda name, path, interface, method, signature, args: link.call_blocking(name, path, interface, method, signature, args, timeout=20)
    for app, _ in call(SPI + "Registry", "/org/a11y/atspi/accessible/root", SPI + "Accessible", "GetChildren", "", ()):
        try:
            found = call(app, "/org/a11y/atspi/cache", SPI + "Cache", "GetItems", "", ())
        except dbus.DBusException:
            continue   # it ended meanwhile
        for (_, path), _, (_, parent), index, _, interfaces, name, role, description, (low, high) in found:
            states = int(low) | int(high) << 32
            has = lambda s: bool(states >> int(s) & 1)
            e = {"role": Atspi.role_get_name(Atspi.Role(int(role))), "name": str(name), "x": 0, "y": 0, "w": 0, "h": 0, "states": [n for s, n in STATES.items() if has(s)]}
            if not has(STATE.ENABLED) and not has(STATE.SENSITIVE):
                e["states"].append("disabled")
            if description:
                e["description"] = str(description)
            items[app, path] = (e, (app, parent) if parent != path else None, int(index))

            def ask(interface, method, signature, args, got, key):
                waiting.add(key)
                def over(*_):
                    waiting.discard(key)
                    if not waiting:
                        wait.quit()
                link.call_async(app, path, SPI + interface, method, signature, args, lambda *v: (got(*v), over()), over, timeout=10)
            if SPI + "Component" in interfaces:
                ask("Component", "GetExtents", "u", (0,), lambda r, e=e: e.update(zip("xywh", map(int, r))), (path, 1))
            if SPI + "Text" in interfaces:
                ask("Text", "GetText", "ii", (0, -1), lambda t, e=e: str(t) != e["name"] and t and e.update(text=str(t)), (path, 2))
    if waiting:
        wait.run()
    children = {}
    for key, (_, parent, index) in items.items():
        children.setdefault(parent if parent in items else None, []).append((index, key))
    out = []
    def walk(parent, depth):
        for _, key in sorted(children.get(parent, []), key=lambda c: c[0]):
            items[key][0]["depth"] = depth
            out.append(items[key][0])
            walk(key, depth + 1)
    walk(None, 0)
    return out


def act(order):
    what = order["do"]
    if what == "tree":
        return tree()
    if what == "notification-action":
        notifications.ActionInvoked(dbus.UInt32(order["id"]), order.get("action", "default"))
        return True
    if what == "files":   # for the next file dialog
        state["files"] = order["files"]
        return True
    if what == "dark":
        state["dark"] = bool(order["on"])
        portal.SettingChanged("org.freedesktop.appearance", "color-scheme", dbus.UInt32(1 if state["dark"] else 2))
        return True
    raise ValueError(f"no such order: {what}")


def answer(line):
    try:
        print("ok " + json.dumps(act(json.loads(line))), flush=True)
    except Exception as e:
        print("error " + str(e).replace("\n", " "), flush=True)
    return False


def read_orders():
    for line in sys.stdin:
        GLib.idle_add(answer, line)
    GLib.idle_add(loop.quit)


dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
names = [dbus.service.BusName(n, bus) for n in ("org.freedesktop.Notifications", PORTAL)]
notifications = Notifications(bus, "/org/freedesktop/Notifications")
portal = Portal(bus, "/org/freedesktop/portal/desktop")
# Applications only build an accessibility tree while somebody says a reader is there.
status = dbus.Interface(bus.get_object("org.a11y.Bus", "/org/a11y/bus"), "org.freedesktop.DBus.Properties")
if os.environ.get("REPLAY_A11Y", "1") == "1":
    status.Set("org.a11y.Status", "IsEnabled", True)
    status.Set("org.a11y.Status", "ScreenReaderEnabled", True)
loop = GLib.MainLoop()
threading.Thread(target=read_orders, daemon=True).start()
print("ok true", flush=True)
loop.run()
