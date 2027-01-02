// The connection drops right after a sign-in: the resume goes out while READY is still being taken in, or while it or
// READY_SUPPLEMENTAL waits for its turn. Discord sends neither again, so cinder/stores must end up with all of it. A new
// login or a logout ends it instead. Made-up names and ids.
// Run: node runtime/test/resume_overtakes_ready_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const C = bootCinder({ now: () => 1000, pluginEnabled: () => false });
const S = await bundle("cinder/stores");
C.sync();
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const send = (op, d) => C.intercept("send:" + op, JSON.stringify({ op, d: { token: "t", ...d } }));
const resume = session => send(6, { session_id: session, seq: 1 });
const logout = () => C.http("req:POST /auth/logout", "/auth/logout", 0, "{}");

const many = (n, from, make) => Array.from({ length: n }, (_, i) => make(String(from + i)));
const server = id => ({ id, data_mode: "full", properties: { name: `server-${id}` }, channels: [{ id: id + "1", type: 0, name: "room" }], roles: [], threads: [] });
const ready = (user, session, more = {}) => ({
    user: { id: user, username: `user${user}` }, session_id: session, guilds: ["10", "20", "30"].map(server), users: many(600, 5000, id => ({ id, username: `user${id}` })),
    private_channels: many(300, 7000, id => ({ id, type: 1, recipient_ids: ["5001"] })), relationships: many(600, 5000, id => ({ id, type: 1 })),
    read_state: { entries: many(300, 7000, id => ({ id, last_message_id: "9" })), partial: false }, merged_members: [[{ user_id: user, roles: [] }], [], []], ...more,
});
// What a sign-in leaves to change: one server, one DM and one friend that are gone by the next.
const before = (user, session) => flux("READY", ready(user, session, { guilds: ["10", "20", "30", "40"].map(server), private_channels: [{ id: "6999", type: 1, recipient_ids: ["5001"] }], relationships: [{ id: "4999", type: 1 }] }));
const supplemental = { guilds: [], merged_members: [], merged_presences: { friends: [], guilds: [] }, lazy_private_channels: [{ id: "8000", type: 3, name: "Late tea", recipient_ids: ["5002"] }] };
const friends = () => S.RelationshipStore.getFriendIDs();
const state = () => ({
    login: S.currentLogin(), certain: S.accountCertain(), servers: Object.keys(S.GuildStore.getGuilds()).sort().join(), friends: friends().length, goneFriend: friends().includes("4999"),
    dms: S.ChannelStore.getSortedPrivateChannels().length, goneDM: !!S.ChannelStore.getChannel("6999"), lateDM: !!S.ChannelStore.getChannel("8000"),
    whole: [S.guildsComplete(), S.relationshipsComplete(), S.privateChannelsComplete()],
});

// The resume leaves after each step of READY, or not at all (-1).
function signIn(user, cutAt, cut) {
    const session = `s${user}`;
    send(2); before(user, `old${user}`); send(2);
    let k = 0;
    const reading = C.storeSteps("READY", ready(user, session));
    while (!reading.next().done) if (k++ === cutAt) cut(session);
    return k;
}
const steps = signIn("1", -1);
flux("READY_SUPPLEMENTAL", supplemental);
const whole = state();
check("a sign-in nothing comes between", whole,
    { login: { id: "1" }, certain: true, servers: "10,20,30", friends: 600, goneFriend: false, dms: 301, goneDM: false, lateDM: true, whole: [true, true, true] });
ok("READY comes in several steps", steps > 10, `${steps}`);
const wrong = [];
for (let k = 0; k < steps; k++) {
    signIn("1", k, resume);
    if (S.currentLogin() !== null || S.accountCertain()) wrong.push(`${k}: somebody is signed in before RESUMED`);
    flux("READY_SUPPLEMENTAL", supplemental);
    flux("RESUMED", {});
    if (JSON.stringify(state()) !== JSON.stringify(whole)) wrong.push(`${k}: ${JSON.stringify(state())}`);
}
check("a resume after any of them: all of it is there", wrong, []);

signIn("1", -1);
resume("s1");
flux("READY_SUPPLEMENTAL", supplemental);
flux("RESUMED", {});
check("a resume before READY_SUPPLEMENTAL's turn: its DMs are there, and who is gone is known", state(), whole);

// ---- READY itself waits, and it is another account's than before
send(2);
flux("INITIAL_GUILD", server("50"));
resume("s2");
flux("READY", ready("2", "s2"));
flux("READY_SUPPLEMENTAL", supplemental);
flux("RESUMED", {});
check("a resume before READY's turn: it is known whose session that is", [S.currentLogin(), S.accountCertain()], [{ id: "2" }, true]);
check("... and the server that came ahead of READY is there", state().servers, "10,20,30,50");
check("... and everything else", { ...state(), servers: "" }, { ...whole, login: { id: "2" }, servers: "" });
send(2);
resume("other");
flux("READY", ready("2", "s3"));
flux("RESUMED", {});
check("a resume of another session than READY's: whose it is isn't known", [S.currentLogin()?.id, S.accountCertain()], [undefined, false]);

// ---- what does end it
for (const [what, end] of [["a new login", () => send(2)], ["a logout", logout]]) {
    signIn("1", 0, end);
    check(`${what} while READY comes in: the rest of it isn't taken for a whole one`, [S.currentLogin(), friends().length, state().whole], [null, 1, [false, false, false]]);
    flux("READY_SUPPLEMENTAL", supplemental);
    flux("RESUMED", {});
    check("... nor what comes after it", [S.currentLogin(), state().lateDM, state().whole], [null, false, [false, false, false]]);
}
done();
