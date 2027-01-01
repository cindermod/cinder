// Every state of a login and every event that can arrive in it, for plugins that add an activity of
// their own to your presence (cinder/activities, activitySharing). Used by the plugins' tests:
//   await sharingTable({ C, check, answers, flush, added, login, toggle, two, sole, arrive, wait, tick })
// answers: { value, held }: what GET settings-proto/1 answers (null: no settings); while held is a list,
// the answers wait in it. added(status): whether the activity is in the presence that goes out.
// login(op): the activities in what goes out with op 2 or 6. toggle(): the plugin off and on.
// two(on): a second account is connected too, until two(false).
// sole(numbers, me): what soleAccount() says (null: somebody signs in), and the id GET /users/@me answers with (left out: who signed in).
// arrive(numbers): what it said when the next events arrived (null: nothing; undefined: the same as now). wait(ms): so much time goes by. tick(): what makes the plugin ask again.
const b64 = bytes => Buffer.from(bytes).toString("base64");
export const ON = b64([0x5a, 4, 0x1a, 2, 0x08, 1]), OFF = b64([0x5a, 2, 0x1a, 0]), SILENT = b64([0x5a, 0]);
// Settings that can't be read. The last ones are whole base64, but not these settings.
export const BROKEN = {
    "cut short": OFF.slice(0, 3), "a length past the end": b64([0x5a, 2, 0x1a]), "a value cut off": b64([0x5a, 4, 0x1a, 2, 0x08]),
    "empty": "", "missing": undefined, "a number": 1, "another character": "?" + ON.slice(1), "only padding": "====",
    "three paddings": "W===", "one character and padding": "WA=A", "padding in the middle": "Wg==" + ON, "a padding too many": ON + "====",
    "bits left over": "WgB=", "field 0": b64([0, 1]), "the status as a number": b64([0x58, 1]), "the setting as a number": b64([0x5a, 2, 0x18, 1]),
    "its value as a text": b64([0x5a, 4, 0x1a, 2, 0x0a, 0]), "an endless number": b64([0x5a, 14, 0x1a, 12, 8, ...Array(10).fill(255), 1]),
};
const OFF_THEN_NOTHING = b64([0x5a, 2, 0x1a, 0, 0x5a, 0]);   // the status twice: they count as one

export async function sharingTable({ C, check, answers, flush, added, login, toggle, two, sole, arrive, wait, tick = async () => { } }) {
    const event = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
    const ready = (proto, user = "1") => event("READY", { ...(user ? { user: { id: user }, session_id: "s" } : {}), guilds: [], ...(proto === undefined ? {} : { user_settings_proto: proto }) });
    const update = (proto, partial, type = 1) => event("USER_SETTINGS_PROTO_UPDATE", { settings: { type, proto }, partial });
    const logout = () => C.http("req:POST /auth/logout", "/auth/logout", 0, "{}");
    // This client itself changes the settings, and Discord's answer to that.
    const save = (proto, id = 1) => C.http("req:PATCH /users/@me/settings-proto/:id", `/users/@me/settings-proto/${id}`, 0, JSON.stringify({ settings: proto }));
    const saved = (proto, status = 200) => C.http("res:PATCH /users/@me/settings-proto/:id", "/users/@me/settings-proto/1", status, JSON.stringify(status === 200 ? { settings: proto } : { message: "no" }));
    const other = on => { two(on); C.accountsChanged(); };
    const release = async () => { const all = answers.held ?? []; answers.held = null; for (const f of all) f(); await flush(); };

    // Each state, the column that says what the events do in it, and how to get there.
    const states = {
        "logged out": ["out", () => { ready(ON); logout(); }],
        "login sent": ["out", () => { ready(ON); login(2); }],
        "login sent after a resume": ["out", () => { ready(ON); login(6); login(2); }],
        "logged in without a user": ["out", () => { ready(ON); ready(ON, null); }],
        "logged out, turned on after": ["out", () => { ready(ON); logout(); toggle(); }],
        "login sent, turned on after": ["out", () => { ready(ON); login(2); toggle(); }],
        "resume sent, turned on after": ["resume", () => { ready(ON); login(6); toggle(); }],
        "turned on while logged in": ["open", () => { ready(ON); toggle(); }],
        "resume sent": ["resume", () => { ready(ON); login(6); }],
        "READY without settings": ["open", () => ready(undefined)],
        "READY without settings, Discord's answer broken": ["open", async () => { ready(undefined); answers.value = "===="; await release(); }],
        "resumed": ["open", () => { ready(ON); login(6); event("RESUMED", {}); }],
        "resumed, nothing seen of the resume": ["open", () => { ready(ON); event("RESUMED", {}); }],
        "account switched, READY without settings": ["open", () => { ready(ON); login(2); ready(undefined, "2"); }],
        "READY, settings without it": ["on", () => ready(SILENT)],
        "READY with it on": ["on", () => ready(ON)],
        "resumed, and Discord said on": ["on", async () => { ready(OFF); login(6); event("RESUMED", {}); answers.value = ON; await release(); await tick(); await flush(); }],
        "READY with it off": ["off", () => ready(OFF)],
        "account switched, the new one off": ["off", () => { ready(ON); login(2); ready(OFF, "2"); }],
    };
    const COLUMNS = ["out", "resume", "open", "on", "off"];
    // What goes out right after the event, and once Discord has answered what it was asked:
    // + with the activity, - without, ? as Discord's answer says (nobody asks it for a login without an id).
    const events = [
        // event                                  out  resume open  on    off
        ["nothing",                              "--", "--", "-?", "++", "--", () => { }],
        ["an update: on",                        "--", "--", "++", "++", "++", () => update(ON, false)],
        ["a partial update: on",                 "--", "--", "++", "++", "++", () => update(ON, true)],
        ["an update: off",                       "--", "--", "--", "--", "--", () => update(OFF, false)],
        ["a partial update: off",                "--", "--", "--", "--", "--", () => update(OFF, true)],
        ["the status twice, off in the first",   "--", "--", "--", "--", "--", () => update(OFF_THEN_NOTHING, false)],
        ["an update without it",                 "--", "--", "-?", "++", "-?", () => update(SILENT, false)],
        ["a partial update without it",          "--", "--", "-?", "++", "--", () => update(SILENT, true)],
        ["an update of other settings",          "--", "--", "-?", "++", "--", () => update(b64([0x1a, 0]), false, 2)],
        ["an update with nothing in it",         "--", "--", "-?", "-?", "-?", () => event("USER_SETTINGS_PROTO_UPDATE", {})],
        ["turned off and on",                    "--", "--", "-?", "-?", "-?", toggle],
        ["turned off by this client",            "--", "--", "--", "--", "--", () => save(OFF)],
        ["... then a late: on",                  "--", "--", "--", "--", "--", () => { save(OFF); update(ON, true); }],
        ["... in settings that can't be read",   "--", "--", "--", "--", "--", () => save("====")],
        ["... while another change is out",      "--", "--", "--", "--", "--", () => { save(SILENT); save(OFF); saved(ON); }],
        ["... and Discord answered",             "--", "--", "-?", "-?", "-?", () => { save(OFF); saved(OFF); }],
        ["... and Discord refused",              "--", "--", "-?", "-?", "-?", () => { save(OFF); saved(OFF, 400); }],
        ["... answered, then a late: on",        "--", "--", "-?", "-?", "-?", () => { save(OFF); saved(OFF); update(ON, true); }],
        ["... answered, then an update: off",    "--", "--", "--", "--", "--", () => { save(OFF); saved(OFF); update(OFF, true); }],
        ["... then a login is sent, answered",   "--", "--", "--", "--", "--", () => { save(OFF); login(2); saved(ON); }],
        ["... then READY: on",                   "++", "++", "++", "++", "++", () => { save(OFF); ready(ON); }],
        ["... sent twice, answered once",        "--", "--", "--", "--", "--", () => { save(OFF); save(OFF); saved(OFF); wait(9000); }],
        ["... and 10 s later",                   "--", "--", "-?", "-?", "-?", () => { save(OFF); save(OFF); saved(OFF); wait(10_000); }],
        ["... and sent again after 9 s",         "--", "--", "--", "--", "--", () => { save(OFF); wait(9000); save(OFF); wait(9000); }],
        ["... and it failed, 10 s ago",          "--", "--", "-?", "-?", "-?", () => { save(OFF); wait(10_000); }],
        ["... and turned on again meanwhile",    "--", "--", "-?", "-?", "-?", () => { save(OFF); save(OFF); saved(OFF); save(ON); saved(ON); wait(10_000); }],
        ["... then another one signs in",        "--", "--", "--", "--", "--", () => { save(OFF); login(2); wait(10_000); }],
        ["turned on by this client",             "--", "--", "-?", "++", "--", () => { save(ON); saved(ON); }],
        ["this client changes something else",   "--", "--", "-?", "++", "--", () => { save(SILENT); saved(ON); }],
        ["this client changes other settings",   "--", "--", "-?", "++", "--", () => save(OFF, 2)],
        ["READY: on",                            "++", "++", "++", "++", "++", () => ready(ON)],
        ["READY: off",                           "--", "--", "--", "--", "--", () => ready(OFF)],
        ["READY: the status twice, off first",   "--", "--", "--", "--", "--", () => ready(OFF_THEN_NOTHING)],
        ["READY: settings without it",           "++", "++", "++", "++", "++", () => ready(SILENT)],
        ["READY: no settings",                   "-?", "-?", "-?", "-?", "-?", () => ready(undefined)],
        ["READY: another account, no settings",  "-?", "-?", "-?", "-?", "-?", () => ready(undefined, "2")],
        ["READY without a user",                 "--", "--", "--", "--", "--", () => ready(ON, null)],
        ["RESUMED",                              "--", "-?", "-?", "-?", "-?", () => event("RESUMED", {})],
        ["another account connects",             "--", "--", "--", "--", "--", () => other(true)],
        ["... then an update: on",               "--", "--", "--", "--", "--", () => { other(true); update(ON, false); }],
        ["... then READY: on",                   "--", "--", "--", "--", "--", () => { other(true); ready(ON); }],
        ["... then RESUMED",                     "--", "--", "--", "--", "--", () => { other(true); event("RESUMED", {}); }],
        ["... then turned off and on",           "--", "--", "--", "--", "--", () => { other(true); toggle(); }],
        ["... and leaves",                       "--", "--", "-?", "-?", "-?", () => { other(true); other(false); }],
        ["... then an update: on, and it leaves", "--", "--", "-?", "-?", "-?", () => { other(true); update(ON, false); other(false); }],
        ["... then READY: on, and it leaves",    "-?", "-?", "-?", "-?", "-?", () => { other(true); ready(ON); other(false); }],
        ["... then RESUMED, and it leaves",      "--", "-?", "-?", "-?", "-?", () => { other(true); event("RESUMED", {}); other(false); }],
        ["... then turned on, and it leaves",    "--", "--", "-?", "-?", "-?", () => { other(true); toggle(); other(false); }],
        ["a login is sent",                      "--", "--", "--", "--", "--", () => login(2)],
        ["a login is sent, then a late: on",     "--", "--", "--", "--", "--", () => { login(2); update(ON, true); }],
        ["a login is sent, then a late RESUMED", "--", "--", "--", "--", "--", () => { login(2); event("RESUMED", {}); }],
        ["a resume is sent",                     "--", "--", "--", "--", "--", () => login(6)],
        ["a login is sent, then turned on",      "--", "--", "--", "--", "--", () => { login(2); toggle(); }],
        ["... then turned on, then a late: on",  "--", "--", "--", "--", "--", () => { login(2); toggle(); update(ON, true); }],
        ["a resume is sent, then turned on",     "--", "--", "--", "--", "--", () => { login(6); toggle(); }],
        ["... then turned on, then RESUMED",     "-?", "-?", "-?", "-?", "-?", () => { login(6); toggle(); event("RESUMED", {}); }],
        ["logged out, then turned on",           "--", "--", "--", "--", "--", () => { logout(); toggle(); }],
        ["a resume is sent, then a late: on",    "--", "--", "--", "--", "--", () => { login(6); update(ON, false); }],
        ["logged out",                           "--", "--", "--", "--", "--", logout],
        ["logged out, then a late: on",          "--", "--", "--", "--", "--", () => { logout(); update(ON, false); }],
        ["LOGOUT",                               "--", "--", "--", "--", "--", () => event("LOGOUT", {})],
        ...Object.entries(BROKEN).flatMap(([what, proto]) => [
            [`an update: ${what}`,               "--", "--", "-?", "-?", "-?", () => update(proto, false)],
            [`a partial update: ${what}`,        "--", "--", "-?", "-?", "-?", () => update(proto, true)],
            [`READY: ${what}`,                   "-?", "-?", "-?", "-?", "-?", () => ready(proto)],
        ]),
    ];
    const sign = yes => yes ? "+" : "-";
    for (const [state, [column, enter]] of Object.entries(states)) for (const [name, ...rest] of events) {
        const want = rest[COLUMNS.indexOf(column)], act = rest.at(-1);
        const wanted = [], got = [];
        for (const says of [ON, OFF, null, "===="]) {
            answers.value = says;
            answers.held = [];
            wait(120_000);   // no answers from the case before
            await enter();
            answers.held ??= [];
            await flush();
            act();
            if (want[0] === "+") await flush();   // a plugin may have to look its activity up first
            const now = added();
            answers.value = says;
            await release(); await tick(); await flush();
            const asks = says === ON && !!C.currentLogin()?.id;
            got.push(sign(now) + sign(added()) + sign(added("invisible")) + login(6).length + login(2).length);
            wanted.push(want.replace("?", sign(asks)) + "-00");
            two(false);
        }
        check(`${state}; ${name}`, got, wanted);
    }
    // A question that was out while another account connected: its answer can be that one's.
    for (const leaves of [false, true]) {
        ready(ON);
        answers.held = [];
        answers.value = ON;
        login(6); event("RESUMED", {});
        await flush();
        other(true);
        if (leaves) other(false);
        answers.held.shift()();
        await flush(); await tick(); await flush();
        check(`resumed, another account connects${leaves ? " and leaves" : ""}, then the answer comes`, added(), false);
        answers.value = OFF;
        if (!leaves) other(false);
        await release(); await tick(); await flush();
        check("... and once it has left, Discord's answer to a new question counts", added(), false);
    }
    const resume = () => { login(6); event("RESUMED", {}); };   // (the session of the last READY)
    const settle = async () => { await flush(); await tick(); await flush(); };
    // Another account signs in while one is there: it isn't connected yet, so changes aren't refused.
    for (const [name, enter, before] of [
        ["READY with it on", () => ready(ON), true],
        ["READY without settings", () => ready(undefined), false],
        ["resumed", () => { ready(ON); resume(); }, false],
    ]) {
        answers.held = [];
        answers.value = ON;
        await enter(); await flush(); await tick(); await flush();
        check(`${name}, alone`, added(), before);
        sole(null); C.accountsChanged();
        await release(); await settle();
        check(`${name}, another one signs in, and answers come: not added`, added(), false);
        update(ON, false); await settle();
        check("... nor after an update", added(), false);
        answers.held = [];
        await enter(); await settle();
        check(`another one signs in, then ${name}: not added, and nobody is asked`, [added(), answers.held.length], [false, 0]);
        answers.value = OFF; answers.held = null;
        sole([2, 2]); C.accountsChanged(); await settle();
        check("... it is over: asked again, off", added(), false);
        answers.value = ON; resume(); await settle();
        check("... and on", added(), true);
        sole([1, 0]);
    }
    // A native part that doesn't have soleAccount().
    for (const missing of [undefined, null]) {
        sole(missing); ready(ON); await settle();
        check(`soleAccount() says ${missing}: not added`, added(), false);
    }
    sole([1, 0]);
    // After an account left: what was known is forgotten, and an answer counts if it is this account's.
    ready(ON); await settle();
    answers.held = null; answers.value = ON;
    sole([2, 5], "2"); await flush();
    check("the accounts changed: what was known doesn't count", added(), false);
    C.accountsChanged(); await settle();
    check("... Discord's answers are for the other account: not added", added(), false);
    sole([2, 6], "1"); await settle();
    check("... they are for this one: added", added(), true);
    answers.held = []; resume(); await flush();
    answers.held.shift()?.(); await flush();
    sole([2, 7], "2"); answers.held.shift()?.(); await flush();
    check("another client while Discord is asked: its answer doesn't count", added(), false);
    await release(); await settle();
    check("... and it is asked whose the new one is", added(), false);
    sole([1, 0]); answers.held = null;
    // The one from before had sent the last request, and the accounts' number is still the first.
    ready(ON); login(2);
    sole([1, 5], "1"); answers.value = ON;
    ready(undefined, "2"); await settle();
    check("another account, READY without settings, the client is still the one from before: not added", added(), false);
    sole([1, 6]); answers.value = OFF; await settle();
    check("... its own client: off", added(), false);
    answers.value = ON; resume(); await settle();
    check("... and on", added(), true);
    // Whose session goes on isn't known, as its READY wasn't seen: whose an answer is can't be told then.
    event("RESUMED", {}); answers.held = []; await settle();
    check("resumed without an id: not added, and nobody is asked", [C.currentLogin().id ?? null, added(), answers.held.length], [null, false, 0]);
    answers.held = null; update(ON, false); await settle();
    check("... an update counts", added(), true);
    // Another account's client sends a request without a login, and is Phoenix's after a while.
    ready(undefined); sole([2, 9], "2"); answers.value = ON; C.accountsChanged(); await settle();
    check("READY without settings, the client is another account's: not added", added(), false);
    sole([1, 0]);
    // An event that waited while the accounts changed.
    for (const [name, event] of [["an update", () => update(ON, false)], ["READY", () => ready(ON)], ["READY, settings without it", () => ready(SILENT)]])
        for (const [when, numbers] of [["for the account before", [1, 5]], ["while two were connected", null]]) {
            ready(OFF); sole([2, 7]); answers.value = OFF; answers.held = [];
            arrive(numbers); event(); arrive(undefined); await flush();
            check(`${name}: on, arrived ${when}: not added, and Discord is asked`, [added(), answers.held.length], [false, 1]);
            await release(); await settle();
            check("... which says off", added(), false);
            answers.held = null; answers.value = ON;
            arrive(numbers); event(); arrive(undefined); await settle();
            check("... or on", added(), true);
            sole([1, 0]);
        }
    ready(ON); sole([1, 5]); answers.value = ON; answers.held = [];
    arrive([1, 3]); update(OFF, false); arrive(undefined); await settle();
    check("an update: off, the same account with another client since: off", [added(), answers.held.length], [false, 0]);
    sole([1, 0]); answers.held = null;
    // An answer to a change from before a resume or another login isn't the answer to a later one.
    for (const [name, again] of [["a resume", () => { resume(); }], ["another login", () => { login(2); ready(ON, "2"); }]]) {
        wait(120_000);
        ready(ON); answers.value = ON;
        save(SILENT); again(); await settle();
        check(`a change, then ${name}: added`, added(), true);
        save(OFF); saved(ON); await settle();
        check("... turned off, then the answer to the change before: not added", added(), false);
        answers.value = OFF; saved(OFF); await settle();
        check("... nor after its own answer", added(), false);
    }
    wait(120_000);
    ready(ON); answers.value = ON;
    save(OFF); resume(); await settle();
    answers.value = OFF; saved(OFF); await settle();
    check("turned off, a resume, then the answer: Discord is asked again", added(), false);
    wait(120_000);
    // An answer after Cinder gave up on it: Discord is asked once more.
    ready(ON);
    answers.held = null;
    answers.value = ON;
    save(OFF); wait(10_000); await flush(); await tick(); await flush();
    check("turned off, no answer: what Discord says", added(), true);
    answers.value = OFF;
    saved(OFF); await flush(); await tick(); await flush();
    check("... then the answer after all: Discord is asked again", added(), false);
    answers.held = null;
}
