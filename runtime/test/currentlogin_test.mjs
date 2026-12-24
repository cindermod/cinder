// Node test: cinder/stores currentLogin(), the login Discord has confirmed. From when a login or a resume
// is sent, or somebody logs out, there is none until READY or RESUMED, also with no plugin turned on.
// Run: node runtime/test/currentlogin_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const wants = [];
const C = bootCinder({ now: () => 1000, pluginEnabled: () => false, gatewayWant: key => wants.push(key) });
const [{ currentLogin, accountCertain, UserStore }] = await bundle(["cinder/stores"]);
const event = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const ready = (id, session) => event("READY", { ...(id ? { user: { id, username: "u" + id } } : {}), session_id: session, guilds: [] });
const send = (op, d) => C.intercept("send:" + op, JSON.stringify({ op, d: { token: "t", ...d } }));
const logout = () => C.http("req:POST /auth/logout", "/auth/logout", 0, "{}");

check("the host is asked for these by the stores themselves", ["send:2", "send:6", "req:POST /auth/logout"].filter(k => !wants.includes(k)), []);
check("nobody yet", currentLogin(), null);
event("RESUMED", {});
check("RESUMED without a login: nobody", currentLogin(), null);
ready("1", "s1");
const first = currentLogin();
check("READY", first, { id: "1" });
event("RESUMED", {});
check("one account, RESUMED without its resume seen: still that one, a new object", [currentLogin(), currentLogin() === first, accountCertain()], [{ id: "1" }, false, true]);
check("a login is sent: it goes out unchanged, nobody is logged in", [send(2), currentLogin()], ["", null]);
check("... and it isn't certain whose answers come", accountCertain(), false);
check("... the last account is still in the store", UserStore.getCurrentUser().id, "1");
event("RESUMED", {});
check("... a late RESUMED changes nothing", currentLogin(), null);
ready("2", "s2");
check("READY of the next account", currentLogin(), { id: "2" });
check("... certain", accountCertain(), true);
event("RESUMED", {});
check("two accounts, RESUMED without its resume seen: whose it is isn't known", [currentLogin() !== null, currentLogin()?.id, accountCertain()], [true, undefined, false]);
send(6, { session_id: "s2" });
check("a resume is sent: nobody", currentLogin(), null);
event("RESUMED", {});
check("RESUMED: the account of that session", currentLogin(), { id: "2" });
send(6, { session_id: "s1" }); event("RESUMED", {});
check("a session of the first account is resumed: that one", currentLogin(), { id: "1" });
check("each login is an object of its own", currentLogin() === first, false);
send(6, { session_id: "other" }); event("RESUMED", {});
check("a session nobody saw begin: logged in, whose it is isn't known", currentLogin() !== null && currentLogin().id === undefined, true);
ready("1", "s3"); logout();
check("logged out", currentLogin(), null);
ready(undefined, "s4");
check("READY without a user: nobody", currentLogin(), null);

// The first account's session is long gone from the ones kept for resumes: still two accounts.
ready("1", "s5");
for (let i = 0; i < 25; i++) ready("2", `n${i}`);
event("RESUMED", {});
check("many sessions of the second account later: still not known", [currentLogin()?.id, accountCertain()], [undefined, false]);

done();
