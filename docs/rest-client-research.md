# Sending our own REST requests through Phoenix's client (`cinder_rest`)

Static research only (sandbox-phx/Discord.exe, build 2.0.101321, image base 0x140000000). Nothing has
been run. Builds on `docs/http-hooks-research.md` (RVAs, PollOut layout, encode_body); read that first.
Confidence: **high** = read from code, several facts agree; **medium** = one inferred link; **guess** = not checked.

## TL;DR

**It is feasible.** We can build a request future with `rest_request` (`0xa472cbc`) and poll it to completion
ourselves, so the request goes through Phoenix's own client: the same TLS stack, auth/super-properties
headers, rate-limit gate, captcha handling and retries. We need:

1. `&Client`. This is a pointer to an 8-byte slot holding `Arc<ClientInner>`. We capture it from a real
   request in our existing `hook_poll`, at `self+0x18` on the first poll.
2. A tokio runtime `Handle`. We capture it by calling `Handle::try_current` (`0xad6fdee`) inside `hook_poll`,
   which runs on a Phoenix worker.
3. A Cinder worker thread. It enters the runtime with `Handle::enter` (`0xc35a5fc`), then calls
   `rest_request` with our own method, path and `RequestOpts`. Then it loops: poll with our own waker,
   wait on an event, poll again. This is exactly what tokio's own `Handle::block_on` does from a non-runtime
   thread (evidence in section 2).
4. The JSON body goes in through the **raw-body branch of RequestOpts** (`opts+0x178..+0x1b0`), the same
   one Phoenix's own raw-JSON routes use. So no `serde_json::Value` has to be built, and no hook is involved.

What comes back: `Ok` gives the status and body bytes (`out+0x60` / `out+0x68`). Any non-2xx status
(except 304) comes back as a rich `Err`. To return status and body for 4xx/5xx we need one more hook
(section 3.6).

Alternative B is to spawn our own `dyn Future` on Phoenix's runtime through libdiscord's non-generic
spawner `0xb1779c0`. It is viable but needs more unverified ABI detail. Fallback G reuses the gateway-task
waker trick and needs no new symbols.

### Key RVAs

| What | RVA | Conf. |
|---|---|---|
| `rest_request(&Client, *Method, path, len, Option<&Value>, &RequestOpts) -> Pin<Box<dyn Future>>` | `0xa472cbc` | high |
| request future vtable `{drop 0xa2b0e00, size 0x3138, align 8, poll 0xa3efee0}` | `0x15364970` | high |
| boxer (allocates the box with `0xa15bbe7(align=8, size=0x3138)`) | `0xa269514` | high |
| generic wrapper `request(...)` (0x58-byte future, poll `0xa3f6050`), 213 call sites | `0xa474ad0` | high |
| `__rust_alloc(size, align)` / `__rust_dealloc(ptr, size, align)` | `0x63e4100` / `0x63e4150` | high |
| `String::from(&str)` (out, ptr, len) | `0xaaf55` | high |
| `Bytes::from(Vec<u8>)` (out, &vec{cap,ptr,len}) | `0xf7f3fd9` | high |
| `RequestOpts::clone(out, &opts)` (0x2a0 bytes) | `0xa4913a9` | high |
| `drop_in_place::<RequestOpts>` | `0xadc5630` | medium |
| `drop_in_place::<HeaderMap>` (InnerResponse +0x00..+0x60) | `0xa2bcbd0` | high |
| tokio `Handle::try_current(out)` | `0xad6fdee` | high |
| tokio `context::set_current` ("reached max `enter` depth") | `0xc35caab` | high |
| tokio `context::try_set_current(out, &Handle)` | `0xad7bb4e` | high |
| tokio `Handle::enter(out EnterGuard, &Handle)` | `0xc35a5fc` | high |
| tokio `SetCurrentGuard::drop(&guard)` (the stub) / `drop_in_place::<EnterGuard>` | `0xad7e17d` / `0x54f5bf4` | high |
| tokio `CachedParkThread::block_on` inner loop (Context and Waker layout evidence) | `0x62d581a` | high |
| REST transport poll (raw response: status `u16` at out+0x78) | `0xa3f2cc3` | medium |
| libdiscord task spawn `spawn(&Arc<Rt>, 0, box_data, box_vtable, 0, &Location)` | `0xb1779c0` | medium |
| tokio `task::Id::next` / `scheduler::Handle::spawn` | `0xc360cad` / `0xc8d4f40` | medium |

## 1. Who calls `rest_request`, and with what

There are 98 direct call sites in 97 functions. Almost all of them are `poll` functions of route async
blocks. Another 213 call sites go through the generic wrapper `0xa474ad0`, which boxes a 0x58-byte future
whose poll (`0xa3f6050`) calls `rest_request`.

Every call site has the same shape: `rdx` = `&Method`, `r8/r9` = path ptr/len,
`[rsp+0x20]` = `Option<&Value>`, `[rsp+0x28]` = `&RequestOpts`. A table of all 98 sites
shows literal paths such as `/auth/logout`, `/users/@me/relationships`, `/science`, `/beaker` and
`/users/@me/devices`, plus formatted paths held in registers.

### 1a. Example: typing, `POST /channels/{id}/typing` (route poll `0xb454c40`, call `0xb45512f`) (high)

1. The client is `ctx + 0x7a8`, with ctx taken from the task (`0xb454f60`).
2. The path comes from the format template at `0x15495d4a`, through `0x9caf940`, as a String at task+0x48.
3. The RequestOpts (0x2a0 bytes, at +0x60 of the task) get their defaults in place: +0x000 = 2; -1 at +0x0b0, +0x100,
   +0x148, +0x160, +0x178 (no raw body), +0x1b0 (no multipart), +0x1e0, +0x1f8 and, as dwords, +0x218, +0x228, +0x238;
   an empty Vec `{0,8,0}` at +0x0d0 and +0x0e8; 0 at +0x240 to +0x280 and in the flags at +0x290 to +0x29d.
4. `rest_request` gets json = None and the static Method at `0x1547ae80` (`{2,0,0}`, POST).
5. The returned box is kept at task+0x300/+0x308 and polled through `0x36e8480`. -2 is Pending.
6. When it is done: the box is dropped (vt[0], then `__rust_dealloc` `0x63e4150` with vt[1] and vt[2]), then the response
   (`0x96d1ad0`), the opts (`0xadc5630`) and the path String.

### 1b. Example: generic wrapper `0xa474ad0` (any route, for instance GETs) (high)

`0xa474ad0(client, &Method, path, len, json, opts)` copies its arguments into a 0x58-byte future
(`client +0x28`, `Method +0x38`, `path +0x10/+0x18`, `json +0x20`, `opts +0x30`, state byte `+0x51`) and boxes
it with `0xa26062b`. On the first poll, `0xa3f6050` clones the Method (`0xa496735`), then calls
`rest_request(client, &clone, path, len, json, opts)` (`0xa3f60df`) and stores the box plus vtable
`0x15364970`. When the inner poll returns Ok, it drops the HeaderMap (`0xa2bcbd0` at `0xa3f61e6`) and builds
`Response { path: String::from (0xaaf55), method, body: Bytes, status: u16 }` (layout in
http-hooks-research section 4).

### 1c. Example: a route that sends raw JSON (`0xa39f980`, call `0xa3a09c7`) (high)

This route builds `String::from("application/json")` (`0xa39fe18`) and `Bytes::from(Vec)` (`0xa39fe41`)
together. That pair is the raw-body option that `encode_body` reads at `opts+0x178..`. The route also passes
`json = (r12 != -1) ? r9+0x78 : NULL`, an optional `&Value`.

### 1d. Where `&Client` comes from (high for the layout, medium for "ctx")

- `&Client` points at an **8-byte `Arc<ClientInner>` slot**. Every use we saw dereferences only qword 0:
  - REST poll `0xa3effea: mov rdi,[rax]`, and `0xa3f02d0`;
  - header builder `0xa474e57: mov rdx,[r14]; add rdx,0x10` (ArcInner data).
  - ClientInner fields we saw: `+0x3a8` a lock, `+0x3b0/+0x3b8` `Option<Arc<dyn RequestObserver>>`, `+0x1e0`.
- The slot is a field of libdiscord's big per-account client object, at `+0x7a8`. 34 call paths compute
  `X + 0x7a8`. The typing task gets `X` by awaiting a boxed future first (`0xb454c85..0xb454d50`). We found
  no global or static path to it. Capturing it at runtime is simpler and survives updates.
- The future stores `&Client` at `+0x18` before the first poll (`hook_poll` already reads `+0x00/+0x20/+0x28`).

### 1e. Argument types

- **Method**: 24 bytes `{tag u8, ...}`, moved into the future. For tags 0..9 there is no heap data, so
  `{tag,0,0}` is valid. GET=1, POST=2, PUT=3, DELETE=4, PATCH=8.
- **Path**: a borrowed `&str` relative to the API root. Any memory works if it outlives the future.
  Phoenix builds formatted paths with the fmt-template formatter `0x9caf940` (Phoenix allocator
  `0x63e4100` -> `0x80e9023(&GLOBAL 0x1c7e2ac0, ...)`).
- **RequestOpts**: 0x2a0 bytes, borrowed for the life of the future. Size evidence: `rep movsb 0x2a0` in
  the clone at `0xa3f0537`; science memcpy. Defaults are listed in 1a. `RequestOpts::clone` is `0xa4913a9`
  and its drop is `0xadc5630`.
- **Body**: `Option<&serde_json::Value>`. Value has a niche-packed tag in qword 0: if bit 63 is set, the
  variant is `q ^ (1<<63)` (0 Null, 1 Bool, 2 Number, 3 String, 4 Array); otherwise it is the Object
  variant (5), with the map inline (`to_vec` `0xa2bd9d1`: `btc rcx,0x3f; cmovs`). **Not needed for us**,
  see 3.3.
- **Return**: `rax:rdx = Pin<Box<dyn Future<Output = Result<InnerResponse, http::Error>>>>`. The data is
  0x3138 bytes allocated by `0xa15bbe7(8, 0x3138)`. The vtable is always `0x15364970`, so a C++ caller can
  ignore `rdx`. PollOut is 0x88 bytes: `-2` Pending, `-1` Err (payload at +8), otherwise Ok with
  `HeaderMap +0x00..+0x60`, `u16 status +0x60`, `Bytes body +0x68`.

### 1f. Non-2xx responses become `Err` (high)

The executor checks `status - 200 < 100` at `0xa488570`. 304 is also treated as success when
`opts+0x160` (If-None-Match) is set (`0xa488582`). Every other status goes through error parsing:

- 400 captcha (`captcha_key...`),
- 401,
- 429 `retry-after`,
- JSON `code` / `message` / `error` (`0xa488da8..0xa488e3f`).

So the `Ok` arm only ever carries 2xx/304.

## 2. How the futures are driven, and what a foreign thread needs

- **Awaited inline.** `rest_request`'s box is polled by the route future that created it (typing:
  `0x36e8480` -> `[vt+0x18]`; wrapper: `call [vt+0x18]` at `0xa3f6114`). Nothing spawns it separately.
- **Route futures are spawned** through libdiscord's non-generic spawner `0xb1779c0` (868 call sites).
  Example: the typing future is boxed with vtable `0x15472be0 {drop 0xb21a170, size 0x318, align 8,
  poll 0xb454c40}` and spawned at `0xb844714`: `spawn(rcx=&Arc<Rt>, edx=0, r8=box, r9=vtable,
  [rsp+0x20]=0, [rsp+0x28]=&Location)`. The JoinHandle is dropped right away (`0xc362a27`, detach).
  Inside `0xb1779c0`, with `rbx = [rcx]` (ArcInner):
  - `rbx+0x10` = tokio `scheduler::Handle`,
  - `0xc360cad` = `task::Id::next`,
  - `0xc8d4f40(rbx+0x10, &task, id)` = `Handle::spawn`,
  - `0xc2bdfd0` registers the task in libdiscord's registry at `[rbx+0xfa8]`.
- **Runtime context is required.** hyper, tokio IO and timers take the runtime from tokio's thread-local
  `CONTEXT`. Timers and IO registration panic "there is no reactor running, must be called from the
  context of a Tokio 1.x runtime" (`0x15ed766f`, panic fn `0xc36254d`) when no handle is set. A bare foreign
  thread therefore cannot poll the future.
- **Task-locals are not a blocker.** The only task-local panic site (`0xa26c38f`, "cannot access a
  task-local storage value...") is the *restore* path of a `TaskLocalFuture::poll` (`0xa26bde6`). That
  function sets the scope itself around an inner transport future (chain
  `0xa3f2cc3 -> 0xa3ef7e1 -> 0xa3f1ff3 -> 0xa35e3a2 -> 0xa3f4b42 -> 0xa48e3c3 -> 0xa26bde6`). It does not
  need a scope from outside. The panic strings for tokio `task::id()` and `block_in_place` are not present.

### Option (b): poll on our own thread inside the runtime (recommended)

tokio supports this directly: `Handle::block_on` on a non-runtime thread is `enter()` followed by
`CachedParkThread::block_on`. The pieces:

- `Handle::try_current(out)` `0xad6fdee`:
  - `0xad80fc0` = the CONTEXT TLS getter, `0xad7b63f` = borrow, `0x3123013` = Handle clone;
  - `out = {tag, Arc}`; `tag == 2` means Err, with the kind byte at +8;
  - `Handle` = `{u64 tag (flavor), Arc*}`, 16 bytes.
- `Handle::enter(out, &Handle)` `0xc35a5fc`:
  - calls `try_set_current` `0xad7bb4e`, which calls `set_current` `0xc35caab`;
  - `EnterGuard` = `SetCurrentGuard {prev: Option<Handle> (tag 2 = None), depth}`, 24 bytes;
  - panics at `0x1145e224` if the TLS is destroyed.
- Leave the context with `SetCurrentGuard::drop` `0xad7e17d`
  (it passes the TLS key, the guard and guard + 0x10 to `0xc3558cc`). `0xc3558cc` restores the previous handle
  and `depth-1`. It panics "`EnterGuard` values dropped out of order" when guards are not dropped LIFO on
  the same thread.
- **Context and Waker layout**, from tokio's own loop `0x62d581a`:
  - `waker()` returns `rax:rdx`, stored as `{[+0]=rax, [+8]=rdx}`; it is dropped with
    `call [[+0]+0x18]([+8])`;
  - so **`Waker` = `{vtable @0, data @8}`** (rustc puts the non-null vtable reference first);
  - `RawWakerVTable` = `{clone, wake, wake_by_ref, drop}`;
  - `Context` = `{&waker, &waker (local_waker), ext = 0}` (`0x62d586e..0x62d5875`);
  - the loop is: poll (`0x63ba07d`); if -2, park (`0xad747d7`) and repeat.
  - This matches what the gateway injection found (Phoenix's clone returns `rax = vtable`).

### Option (a): spawn on Phoenix's runtime

Possible through `0xb1779c0`. We would capture `&Arc<Rt>` from its `rcx` (for example with a prehook) and
pass our own C++ `dyn Future`. Its box must be allocated with `__rust_alloc`, because tokio frees it with
`vt.drop` followed by `__rust_dealloc(ptr, vt.size, vt.align)`.

This costs more than (b):

- The `Poll<()>` return encoding has to be confirmed (guess: `al`, 0 = Ready, 1 = Pending).
- The meaning of the second and fifth arguments is unknown.
- The task becomes visible in libdiscord's task registry and watchdog (`errmon/watchdog.rs`), with our
  Location as its name.

Keep (a) as a fallback.

### Fallback G: gateway task piggyback (no new symbols)

Poll our futures from `ws_next_hook` (it runs on the gateway task, inside the runtime) with that task's
own `cx`. Use `wake_gateway()` to get polled.

Downsides:

- It stalls while the gateway is disconnected.
- REST work runs on the gateway task.

## 3. Plan: `cinder_rest(method, path, json_body) -> (status, body)`

### 3.1 Symbols to add to `phxpatch.SYMBOLS` (locator ideas)

| symbol | locator |
|---|---|
| `tokio_set_current` | the only function that references `"reached max \`enter\` depth"` (`0xc35caab`) |
| `tokio_try_set_current` | caller of set_current that is smaller than 0x60 bytes and whose first `call` is the CONTEXT getter, followed by `cmp qword [rbx],-1` (`0xad7bb4e`) |
| `tokio_enter` | caller of try_set_current that is smaller than 0x40 bytes and contains a test of the result against -1, then a call that never returns (`0xc35a5fc`). The other caller (`0xad8094c`, Runtime drop) is 0x65 bytes and calls `0xc35cc89`. |
| `tokio_guard_drop` | the only `jmp rel32` into the function that references "`EnterGuard` values dropped out of order" (`0xad7e18b`). The stub starts 0xe bytes earlier. |
| `tokio_try_current` | caller of the CONTEXT getter (the first callee of try_set_current) that stores 2 at [rsi] and 1 at [rsi+8], and compares [rax] with 2 (`0xad6fdee`) |
| `rust_dealloc` | callee in the Box<dyn> drop idiom (size and align from the vtable, called when the size isn't 0), for example in the typing route at `0xb454d2e..0xb454d3b` and `0xb45524c..0xb455259` (`0x63e4150`) |
| `rust_alloc` (optional) | `0x63e4100`, the callee of the boxer's `0xa15bbe7` wrapper (`call 0x57f3a0 -> 0x63e4100`) |
| `string_from_str` | in the poll of the wrapper that calls rest_request (`0xa3f6050`), the `call` after the loads of pointer and length at +0x10 and +0x18 (`0xaaf55`) |
| `bytes_from_vec` | `encode_body`: the call right before `lea rdx,"application/json"` (`0xf7f3fd9`) |
| `header_map_drop` | `0xa3f6050`: the first `call` after the test against -1 (`0xa2bcbd0`) |
| `rest_opts_drop` (optional) | typing route (references the `"\n/channels/\xc0"` template with `/typing`): `call` on `lea rcx,[rax+0x60]` after the response drop (`0xadc5630`) |
| `rest_transport_poll` (for 4xx/5xx) | the E8 callee of the executor that has exactly 2 callers (executor plus multipart poll `0xa3f6960`) and whose result is checked `cmp dword [rbp+X],-2` and then `rep movsb 0x80` (`0xa3f2cc3`) |

`rest_request`, `rest_future_poll`/`drop`, `rest_encode_body` and `bytes_static_clone` already exist.
Read the future vtable address from the boxer's `lea rdx,[rip+vt]`, or reuse `_rest_future()["vtable"]`.

### 3.2 Capture at runtime (in the existing `hook_poll`, first poll, Phoenix worker thread)

```cpp
// once: the runtime handle (we keep one strong ref forever; never dropped)
if (!g_rt.arc) { Handle h; try_current(&h); if (h.tag != 2) g_rt = h; }
// client: from a UI-driven, user-authenticated route (typing, GET /channels/:id/messages, ...)
if (route matches) {
    void* inner = **(void***)(self + 0x18);            // ArcInner*
    if (inner != g_client) { _InterlockedIncrement64((LONG64*)inner); g_client = inner; }  // old ref leaked on purpose
}
```

Copy `g_client` into a variable of the request's own and pass its address as `&Client`: the future keeps that
address and reads it at every poll and retry, so it has to live as long as the future and must not change when
another account's client is captured meanwhile. This works because `Client` is just the Arc, which all observed derefs support. Fallback: pass the captured
`self[0x18]` pointer itself. It stays valid while that account's client object lives.

### 3.3 Build the arguments (Cinder worker thread)

- `Method m = {tag, 0, 0}` (24 bytes on our stack; moved in).
- `path`: our heap copy, freed after the future is dropped. Query strings: putting `?a=b` in the path has
  not been checked. The safe alternative is `0xa2765de(opts, key, klen, val)` (it appends to the opts query
  Vec and allocates with Phoenix's allocator), followed by `rest_opts_drop`.
- `opts` (0x2a0, our heap, zeroed). Write the defaults from 1a. Alternative that follows each build:
  in `hook_poll`, keep a `RequestOpts::clone` (`0xa4913a9`) of a typing request's opts as a template, then
  clone that template per request.
- **JSON body through the raw-body branch of encode_body** (`0xa4731c0`: if `opts+0x1b0 == -1` and
  `opts+0x178 != -1`, it builds `HeaderValue::from_str(opts+0x180, opts+0x188)` and clones the `Bytes` at
  `opts+0x190`, kind 1, provided `opts+0x258 == 0`):
  - `+0x178 = 0`: String cap. 0 means it is never freed; any value other than -1 selects the branch.
  - `+0x180 = "application/json"`, `+0x188 = 16`: static text in our DLL.
  - `+0x190..+0x1b0 = Bytes`. Either:
    - (preferred) `buf = rust_alloc(n,1)`, memcpy, `bytes_from_vec(&b, &Vec{n,buf,n})`, and drop it at the
      end with `vt[4](&b.data, b.ptr, b.len)`; or
    - `{STATIC_VTABLE, our_buf, n, 0}` with `our_buf` kept until the future is dropped.
  - Pass `json = NULL`. The result is the same request shape that Phoenix's raw-JSON routes produce
    (1c), and no `serde_json::Value` is needed.

### 3.4 Run it

```cpp
static void* g_wake_vt[4] = { clone_stub, wake, wake_by_ref, noop_drop }; // clone_stub returns its argument in both registers
// data == vtable pointer: robust to either RawWaker field order; clone returns (rax=vt, rdx=data) as Phoenix's does.
// wake / wake_by_ref: SetEvent(g_rest_event). The waker lives forever, so stale clones held by tokio
// only cause spurious wakes.
void* waker[2] = { g_wake_vt, g_wake_vt };
void* cx[3]    = { waker, waker, nullptr };

EnterGuard g; tokio_enter(&g, &g_rt);                    // once per worker thread, kept for its lifetime
void* client = g_client;                                 // this request's own, until fut is freed
void* fut = rest_request(&client, &m, path, len, nullptr, opts);   // rax only (vtable is known)
int64_t out[0x11];
for (;;) {
    g_poll(out, fut, cx);                                // trampoline: skip plugin hooks for our own requests
    if (out[0] != -2) break;
    WaitForSingleObject(g_rest_event, deadline_left);    // on timeout: drop the future (cancels the request)
}
// Ok: status = *(uint16_t*)((u8*)out+0x60); body = copy of Bytes at +0x68; then
//     Bytes drop vt[4](&b[3], b[1], b[2]) and header_map_drop(out).
// Err (-1): see 3.6.
rest_future_drop(fut); rust_dealloc(fut, 0x3138, 8);     // same as Phoenix's Box<dyn> drop
free path/opts (or rest_opts_drop(opts) if Phoenix allocated anything in it); drop body Bytes.
// thread exit: tokio_guard_drop(&g)
```

A single worker can run several requests at once: on each wake it polls every in-flight future, like a
`FuturesUnordered`. JS gets results asynchronously, through a promise resolved from the worker. The
blocking loop must **never** run on a Phoenix thread or inside a hook. Doing so would block a tokio worker
and could deadlock.

### 3.5 Hooks we already have

- Our own futures go through `rest_encode_body`. `hook_encode` only acts when `t_cur` is set, and
  `hook_poll` sets it, so poll through the trampoline `g_poll` to keep plugins from seeing Cinder's own
  requests. Or poll through the hook on purpose, so plugin handlers do apply.

### 3.6 Status and body for non-2xx (optional, v2)

The executor runs synchronously inside our poll on our thread. A hook on `rest_transport_poll`
(`0xa3f2cc3(out 0x80, self, cx)`) can therefore check a thread-local "Cinder request in progress" flag and
record the last attempt's raw response:

- `out[0] == -1` means a transport error;
- `-2` means Pending;
- otherwise the status is a `u16` at `+0x78`. Evidence: the executor copies the 0x80 bytes to
  `state+0x628` (`0xa48848a`) and reads the status from `state+0x6a0` (`0xa48849e`).

The body offset inside that struct still has to be found with a probe. Until then, return `(0, "")` with
`ok=false` for an `Err`, and leak the `Err` payload (rare; its drop fn is not identified yet).

### 3.7 Risks

1. **Wrong account.** With multi-account, the last captured client may belong to another account.
   Capture only from UI-driven routes (typing, message fetch of the visible channel) and expose
   `getClientAge()`. Prefer refusing to send until a client has been captured in this session.
2. **Arc lifetime.** We hold a strong ref to ClientInner and one to the runtime Handle, and never release
   them, so the objects outlive a logout. A logged-out client sends with a dead token: it gets a 401 and
   is not a crash.
3. **Panics on our thread.** A Rust panic in the future (for example the timer panic "A Tokio 1.x context
   was found, but it is being shutdown" while Phoenix exits) unwinds into our C++ frame as an MSVC C++
   exception:
   - Phoenix's panic hook runs first;
   - catch it with `catch(...)` or SEH;
   - treat the worker as poisoned: Rust's panic count is left raised and the EnterGuard is not restored;
   - end it and start a new one;
   - stop the worker at shutdown.
4. **Side effects.** The requests go through Phoenix's own client, with its headers, TLS, rate-limit gate
   and retries. So:
   - our routes count in `route_stats` and the devtools capture;
   - `X-Failed-Requests` counts our failures;
   - captchas for our requests open Phoenix's captcha flow.
5. **Build drift.** These offsets change per build: opts layout and defaults (0x2a0, +0x178/+0x190), Value
   tag, PollOut offsets (+0x60/+0x68), `self+0x18`, the Waker/Context layout. The patcher must re-locate
   the symbols, and the runtime should check them: Handle tag in {0,1}, status in 100..599, vtable equals
   the expected one.
6. **Raw-body field semantics are medium.** That `+0x178` is a String cap (any value except -1 selects
   the branch) comes from encode_body's reads and route `0xa39f980`. It was not followed field by field
   into the opts copy. Verify with the existing encode_body hook: the body bytes and `application/json`
   content type must show up.
7. **Paths with `?` are unverified.** Use the opts query Vec if a direct query string misbehaves.
8. **Cancellation.** Dropping an in-flight future cancels the request; hyper may close the connection.
   That is normal tokio behaviour but adds noise.

### 3.8 First runtime checks (sandbox, test account)

1. Log `try_current` (tag, Arc) and `self+0x18 -> inner` from `hook_poll`.
2. `cinder_rest(GET, "/users/@me")`: expect status 200 and JSON. This also confirms that entering the
   runtime from a Cinder thread works.
3. `cinder_rest(POST, "/channels/<own DM>/typing")`: expect 204. With the encode_body hook enabled,
   `cinder_rest(PATCH, "/users/@me/settings-proto/...")` or a harmless JSON POST should show the body and
   `application/json` coming through the raw-body branch.
4. A request that returns 404, to probe the `rest_transport_poll` output (body offset).

## 4. Linux (2.0.101686 and 2.0.101989)

Three of the functions above have no body of their own in the Linux builds: `rest_request`,
`Handle::enter` and `Handle::try_current` are inlined into every caller. What they do is small enough
to do in Cinder, so nothing has to be called (`runtime/platform/linux/rest_request.h`, used by
`core/rest.cpp`). `scanner/src/finders/rest.rs` checks each layout below on the build it scans, and
leaves its field out of the map when one differs; RestAPI is then off, with the reason in
`cindercore.log`.

**The request future.** `rest_request` only moves its arguments into a boxed future. The poll's first
state reads them back, at the offsets Windows has: Method (24 bytes) at `+0x00`, `&Client` at `+0x18`,
path pointer and length at `+0x20`/`+0x28`, `&RequestOpts` at `+0x30`, `Option<&Value>` at `+0x38`.
The state byte is the last field (`size - 8`; the size, `rest_future_size`, is in the future's vtable:
`0x1ef8` on 101686, `0x1f10` on 101989), and 0 means unstarted. So Cinder allocates that many zeroed
bytes and fills in five fields. Phoenix's heap is glibc's here, so the finished future goes to
`rest_future_drop` and then `free`.

**RequestOpts** has the same layouts as on Windows: `0x2a0` bytes on 101686, `0x2b8` on 101989
(one more field at `+0x210`). The map's `rest_opts_size` comes from `rest_encode_body`, which reads
`+0x258` in the first and `+0x270` in the second. 2.0.102220 has the third, `0x2e0`. `rest_encode_body`
reads it like the second, so the finder also looks at `rest_future_poll`: it clones the opts and moves the
copy into the future with a memcpy of that many bytes (`mov edx, 0x2b8` on 101989 and 102204, `0x2e0` since
2.0.102220). The defaults a Linux route writes inline (`0x18eecdbb` on 101989) are the ones
`default_opts` writes.

**The runtime handle.** tokio's `CONTEXT` is a thread-local in the main program, so it lies at one
fixed offset from the thread pointer (`tokio_context`: `-0x13e0` on 101686, `-0x1450` on 101989).
`try_set_current` (`tokio_enter` in the map) shows the offset and the state byte, `set_current` the rest:

| offset | what |
|---|---|
| `+0x00` | RefCell borrow count, below 0 while it is being changed |
| `+0x08` | the current `Handle`: tag (0 or 1 for the scheduler, 2 for none), then its Arc |
| `+0x18` | enter depth |
| `+0x48` | state: 0 in use, 1 not used yet on this thread, 2 destroyed |

On Phoenix's REST thread Cinder reads the handle and takes one reference on the Arc, which is all
`try_current` does.

**Entering it.** `try_set_current(guard, &Handle)` is a function of its own, and `enter` is that plus a
panic when the guard's first word is `-1`. Cinder calls it directly and turns RestAPI off in that case.

**Two smaller differences.** The waker's `clone` returns two words in `rax:rdx`, which is how a C
function returns a 16-byte struct here, so it needs no generated code. A Rust panic arrives in
Cinder's thread as a C++ foreign exception instead of a structured one. Rust aborts the process if
somebody else's `catch` releases one, so the guards end it with Rust's own function for that
(`core/seh.h`, symbol `rust_panic_cleanup`). Every later request is refused.
