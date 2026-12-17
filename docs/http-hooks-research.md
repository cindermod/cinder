# HTTP request/response hook points in Phoenix (Discord.exe)

Static research only. Nothing here has been verified at runtime yet. All RVAs are for the
`sandbox-phx\Discord.exe` build that was analysed (image base 0x140000000). Confidence levels:

- **high**: read directly from the disassembly, and several independent facts agree.
- **medium**: read from code, but one link in the chain is inferred.
- **guess**: plausible, not checked. Verify with `runtime/core/probe.cpp` before relying on it.

## TL;DR

| # | What | RVA | Hook type | Confidence |
|---|------|-----|-----------|------------|
| 1 | `rest_request` entry (method, path, JSON value, opts) | `0xa472cbc` | pre-hook (observe) | high |
| 2 | `encode_body` (final request body `Bytes` + content-type) | `0xa47315d` | full hook (rewrite or block) | high |
| 3 | `rest_request` future poll (complete response body `Bytes` + status) | `0xa3efee0` | full hook (observe or replace) | high (layout), medium (status/body offsets) |
| 4 | REST executor poll (anchor only, do not hook) | `0xa485c9e` | locator anchor | high |
| 5 | Instrumented executor poll (alternative response point) | `0xa3f251a` | full hook | medium |

The recommended setup is three hooks:

1. A pre-hook on `0xa472cbc` reads the method, path, JSON value and `opts` pointer for each request.
2. A hook on `0xa47315d` (encode_body) rewrites or blocks the serialized body. It is keyed by the same `opts` pointer.
3. A hook on `0xa3efee0` (the poll of the boxed request future) sees and replaces the raw response body before any deserialization.

None of the three needs an `rax:rdx` return thunk. Each one has a plain signature you can declare in C++.

## 1. Request funnel (how a REST call flows)

```
route fn (e.g. typing 0xb454c40, science 0xbbdb090, relationships 0xa377310, 97 direct callers)
   |                                     client.rs generic monomorphs (196 of 213 callers)
   |                                        -> 0xa474ad0 (boxes 0x58 future, poll 0xa3f6050)
   |                                              -> calls 0xa472cbc with a cloned Method
   v                                              v
0xa472cbc  rest_request(client, method, path, json, opts) -> Pin<Box<dyn Future>>  (0x3138-byte future)
   vtable 0x15364970 = {drop 0xa2b0e00, size 0x3138, align 8, poll 0xa3efee0}
   poll 0xa3efee0 -> 0xa3f251a (tracing Instrumented poll, state byte +0x2c03)
                   -> 0xa485c9e executor poll (state byte +0x2b88; retries, rest gate, captcha)
                        -> 0xa474de9 header builder (X-Fingerprint, X-Installation-ID, x-client-trace-id, ...)
                        -> 0xa47315d encode_body (once per attempt)
                        -> 0xa3f2cc3 -> 0xa3ef7e1 -> 0xa3f1ff3 -> 0xa35e3a2 (response_cache.rs)
                             -> 0xa3f4b42 (transport.rs) -> test-route check 0xa453ac9 / net layer (pool.rs, hyper)
```

Other entries that do NOT go through `0xa472cbc`:

- `0xa4510c7` (3 callers) boxes a 0x2f68 future. Its poll is `0xa3deda0`, which goes to `0xa3df0a0` and then `0xa3f251a`, so it still reaches the executor. encode_body (hook 2) sees it. Hooks 1 and 3 do not.
- `0xa472ae0` (24 callers) is the streaming/multipart/upload entry: a 0x2928 future with poll `0xa3f6960`. It calls `0xa3f2cc3` directly and skips the executor and encode_body. **None of the three hooks sees these requests.** Attachment uploads, and probably message sends that carry attachments (multipart `payload_json`), take this path (guess). TextReplace-style rewriting of messages with attachments therefore needs separate work on this path.

### 1a. Method enum (http::Method, 24 bytes)

Tag byte at +0x00, confirmed from the `Method::as_str` jump table (`0xa3ff031`, table at `0x15388e30`):

| tag | method | tag | method |
|---|---|---|---|
| 0 | OPTIONS | 5 | HEAD |
| 1 | GET | 6 | TRACE |
| 2 | POST | 7 | CONNECT |
| 3 | PUT | 8 | PATCH |
| 4 | DELETE | 9 | QUERY |

Tags of 10 and above are extension methods (inline or allocated string). To print any method, call `0xa3ff031(&method)`, which returns `rax = ptr, rdx = len`. It is a Rust-ABI scalar pair: read rdx right after the call, from an asm stub, or reimplement the 0..9 table in C++. The table is simpler.

## 2. Candidate 1: `rest_request` entry, RVA 0xa472cbc (high)

Disassembly (complete function, 0x5c bytes):

```
0xa472cbc mov eax, 0x3158 ; call __chkstk(0x10e87560) ; sub rsp, rax
          mov r10, [rsp+0x3188]        ; arg6 (entry rsp+0x30)
          mov r11, [rsp+0x3180]        ; arg5 (entry rsp+0x28)
          lea rax, [rsp+0x20]          ; future on stack
          mov [rax+0x18], rcx          ; client
          movups xmm0,[rdx]; movaps [rax],xmm0; mov rcx,[rdx+0x10]; mov [rax+0x10],rcx   ; Method (24 bytes, moved)
          mov [rax+0x20], r8 ; mov [rax+0x28], r9                                          ; path ptr/len
          mov [rax+0x38], r11 ; mov [rax+0x30], r10                                         ; json, opts
          mov byte [rax+0x3130], 0     ; generator state = Unresumed
          mov rcx, rax ; call 0xa269514 (Box::pin, uses vtable 0x15364970)
          add rsp, 0x3158 ; ret
```

Calling convention (Rust ABI on Win64):

| arg | reg/slot | meaning |
|---|---|---|
| 1 | rcx | `&Client` (client[0] = Arc inner ptr) |
| 2 | rdx | `*const Method` (24 bytes, ownership moves into the future) |
| 3 | r8 | path ptr (UTF-8, e.g. `/science`, `/channels/123/typing`). The path starts at the API root, without host or `/api/vN`. |
| 4 | r9 | path len |
| 5 | [entry_rsp+0x28] | `Option<&serde_json::Value>` JSON body, NULL when the body is absent or comes from opts |
| 6 | [entry_rsp+0x30] | `&RequestOpts` (borrowed, about 0x2a0 bytes, lives in the caller's pinned future so the pointer is stable for the request's lifetime) |
| ret | rax:rdx | `Pin<Box<dyn Future>>` (data ptr, vtable ptr) |

Because the return value is a fat pointer in rax:rdx, an ordinary C++ detour that calls the original and returns cannot pass rdx through. Use the existing `make_prehook_stub` (prehook.h) for observation only: `cb(ctx, rcx, rdx, r8, r9, entry_rsp)`, with arg5 at `*(u64*)(entry_rsp+0x28)` and arg6 at `*(u64*)(entry_rsp+0x30)`.

Example evidence (science route `0xbbdb090`):

```
mov rdi, [rdx+0x2a0]          ; client
lea rbx, [rdx+0x2a8]          ; opts inside the caller's future (0x2a0 bytes memcpy'd)
mov [rsp+0x28], rbx           ; arg6 = &opts
mov qword [rsp+0x20], 0       ; arg5 = None  (science body is NOT a JSON Value arg)
lea rdx, [0x15500e08]         ; &Method::POST
lea r8, "/science" ; mov r9d, 8
call 0xa472cbc
```

So arg5 is not a reliable place to read the body. Science, and probably other routes, pass the body through `RequestOpts`. Use encode_body for the actual bytes.

### RequestOpts layout (partial; medium unless stated)

| off | meaning |
|---|---|
| +0x000 | enum tag (2 = default) |
| +0x0b0 | some timeout/Option (`-1` dword = None), copied into executor state |
| +0x0d0 | `Vec<QueryParam>` `{cap, ptr, len}`; entry 0x30 bytes, key ptr/len at +0x08/+0x10, value ptr/len at +0x20/+0x28. Helper `0xa2765de(opts, key, keylen, val)` appends a param. |
| +0x178, +0x190, +0x1b0, +0x258 | alternative body sources (raw bytes, form, etc.), consumed by encode_body (guess on exact variants) |
| +0x1b8/+0x1c0 | content-type override str |
| +0x220/+0x228 | Duration (secs u64 / nanos u32, `-1` nanos = None), likely the per-request timeout |
| +0x293, +0x296..+0x298, +0x29d | bool flags copied into the executor state |
| +0x295 | append query params into the URL |
| +0x29c | small enum (selects a value from `0x30001 >> (x*8)`) |

### Locator recipe (phxpatch style)

The most robust method: find the instrumented poll, then the boxed-future vtable, then the box helper and its caller.

1. `exec = sole function that references both "rest gate: waiting out the route's pause" and "retries"`. Today that is `0xa485c9e`, and the string has one ref, at `0xa487b61`.
2. `inst = sole E8 caller of exec`, which is `0xa3f251a`.
3. Callers of `inst` are `0xa3efee0` and `0xa3df0a0`. `poll = the caller that references "captcha: retry answered"`, which is `0xa3efee0` (ref `0xa3f0b4b`).
4. `vt = qword in .rdata whose [3] == base+poll and [1] is a size around 0x3000` (`0x15364970`, size 0x3138).
5. `boxer = function that RIP-references vt` (`0xa269514`). `rest_request = its single E8 caller` (`0xa472cbc`).
6. Shape check: it starts with `B8 ?? ?? 00 00 E8` (`mov eax, imm32; call __chkstk`), contains `C6 80 ?? ?? 00 00 00` (`mov byte [rax+state], 0`), and is shorter than 0x80 bytes.

Shortcut, cross-checked at the same time: in the function that references the exact string `/science` with `mov r9d, 8` (`0xbbdb090`), the next E8 after the `lea r8, "/science"` is `call rest_request`. Six functions reference `/science`; pick the one where the lea sits right before `mov r9d,8 ; mov rcx,... ; call`.

## 3. Candidate 2: `encode_body`, RVA 0xa47315d (high)

Anchors: both references to the string `invalid Content-Type` (`0xa4731aa`, `0xa4731f1`) are in this function, and it also references `application/json`. It has one caller: the executor at `0xa486275`.

Signature (Rust ABI, large return through an sret pointer):

```c
// returns out (rax = out, like all sret fns)
void* __fastcall encode_body(EncodedBody* out, const void* /*Option<&serde_json::Value>*/ json, RequestOpts* opts);
```

The executor calls it as `lea rcx,[rbp+0x390]; mov rdx,[rbp+0x720]; mov r8,[state+0x328]; call 0xa47315d`, where `state+0x328` holds the same `opts` pointer that was passed to `rest_request`. Use that pointer as the correlation key with hook 1.

It is called **once per attempt**: a retried request encodes its body again. Make the plugin's decision idempotent, or cache it per `opts`.

Output layout:

| off | meaning |
|---|---|
| +0x00 | `i64` result tag: `-1` = Ok; anything else = Err (seen: 2, 9) |
| +0x08 | body kind: 0 = empty, 1 = `Bytes`, 3/4 = other (stream/multipart; guess) |
| +0x10 | body `Bytes.vtable` |
| +0x18 | body `Bytes.ptr` |
| +0x20 | body `Bytes.len` |
| +0x28 | body `Bytes.data` (AtomicPtr) |
| +0x40..+0x68 | content-type `Option<HeaderValue>` (HeaderValue = `{Bytes(0x20), is_sensitive u8 @+0x20}`; the byte at +0x60 == 2 means None) |

For JSON bodies the function does `serde_json::to_vec` (`0xa2bd9d1`), then `Bytes::from(Vec<u8>)` (`0xf7f3fd9`), then content-type `application/json`.

### Rewrite (e.g. TextReplace on `POST /channels/:id/messages`)

Call the original, then check `out[0] == -1 && out[8] == 1`. Read `ptr`/`len` at +0x18/+0x20, parse the JSON, change `content`, and serialize again. Replace the body `Bytes` (see section 6 for how to construct one), then drop the old `Bytes`. hyper sets Content-Length from the new `Bytes` length, so nothing else needs to change.

### Block (e.g. `POST /channels/:id/typing`, `POST /science`)

Do not call the original. Write an error result, which mirrors the existing "invalid Content-Type" path:

```
tmp[0x20];  0xa924b64(tmp, msg_ptr, msg_len)   // builds String-backed error, kind byte 0x0b at tmp+0x18
out[0] = 2; memcpy(out+8, tmp, 0x20)
```

`0xa924b64(out rcx, ptr rdx, len r8)` calls `0xaaf55` (String::from(&str)), then sets `byte [out+0x18] = 0x0b` and returns `out`.

How the executor handles it (medium): at `0xa4862f8` it checks `cmp r12,-1; je ok`. On non-Ok it moves the error into locals and jumps to `0xa486ea7`. That path drops the per-attempt state and finishes the future with Err. I saw no loop back to a retry from that branch, so no network I/O happens.

Caveats (guesses):

- The caller gets an Err. For typing and science, Phoenix most likely ignores it. For message sends the UI would show a failure.
- The client keeps a failed-request observer (`inner+0x238/+0x240`), and the header builder emits `X-Failed-Requests` (`0xa475659`, from an optional value at `[rsi+0x148]`). Blocked requests might be counted and reported to Discord in that header on later requests. Check this with the devtools capture before shipping a blocker.
- Option B, which avoids the error surfacing: let the request through but rewrite it into something harmless. That is not possible for typing or science. The test-routes facility (section 7) can `fulfill` with a fake 204 and might be the cleanest blocker if it can be driven from the DLL.

## 4. Candidate 3: response body, RVA 0xa3efee0 (`rest_request` future poll)

This is the `poll` slot of vtable `0x15364970`. Every future returned by `rest_request` is polled through it. It is a normal function, so MinHook can hook it with a C++-declarable signature:

```c
// Rust Future::poll with sret; returns rax = out
void* __fastcall rest_future_poll(PollOut* out /*0x88 bytes*/, RestFuture* self, void* cx);
```

`self` is the box returned by `0xa472cbc`. Its layout:

| off | field (valid while state == 0, i.e. before the first poll) |
|---|---|
| +0x00 | Method (24 bytes) |
| +0x18 | `&Client` |
| +0x20 / +0x28 | path ptr / len |
| +0x30 | `&RequestOpts` (correlation key shared with encode_body) |
| +0x38 | `Option<&serde_json::Value>` |
| +0x3130 | generator state byte (0 = unresumed) |

Once the generator has started, the upvar slots may be moved or reused. **Capture method and path on the first poll** (`self[0x3130] == 0`) before calling the original, and keep them in a map keyed by `self`. Erase the entry when the future completes. Also hook the drop fn `0xa2b0e00(self)` to erase entries for futures that are cancelled.

Output (`PollOut`, 0x88 bytes; high for the tags, medium for the field offsets):

| `out[0]` (i64) | meaning |
|---|---|
| -2 | Poll::Pending |
| -1 | Ready(Err(e)), error at +0x08 |
| anything else | Ready(Ok(InnerResponse)); the qword is the first word of the HeaderMap (niche) |

`InnerResponse` (Ok case):

| off | field |
|---|---|
| +0x00..+0x60 | HeaderMap (guess, but consistent: its drop glue `0xa2bcbd0` drops three owned fields at +0x18, +0x30, +0x48, which matches http 1.x HeaderMap `{danger, indices, entries, extra_values}`) |
| +0x60 | `u16` HTTP status |
| +0x68 | body `Bytes.vtable` |
| +0x70 | body `Bytes.ptr` |
| +0x78 | body `Bytes.len` |
| +0x80 | body `Bytes.data` |

These are the complete, already-decompressed response bytes before any serde deserialization. The decode functions read the body from the downstream `Response` (see below), so replacing it here changes what Phoenix parses.

Replacing works the same way as in section 3: build a new `Bytes`, drop the old one, and write the four qwords at +0x68.

### Downstream `Response` (after the `0xa474ad0` / `0xa3f6050` wrapper), for reference (high)

`Result` with `-1` = Ok, payload at +0x08:

| off (in payload) | field |
|---|---|
| +0x00 | path `String {cap, ptr, len}` |
| +0x18 | Method |
| +0x30 | body Bytes (vtable +0x30, ptr +0x38, len +0x40, data +0x48) |
| +0x50 | `u16` status |

Evidence:

- The drop glue `0xb1c0c3` drops a String at +0, a Method at +0x18, and Bytes (`0x90b0`) at +0x30.
- The decoder `0xa2dfc18` parses `resp+0x38/+0x40`, and falls back to `"null"` when the body is empty.
- The `decode failed` event (client.rs:1381, fields `message, method, route, status, shape`) reads `resp+0x18/+0x50`.

This is a second response hook point, but it is generic (one decode function per response type). Prefer hook 3.

### Alternative: 0xa3f251a (instrumented executor poll, medium)

- Signature: `void* poll(out, self, cx)`. Its output is the executor's 0x88-byte result (the executor ends with `rep movsb` of 0x88 bytes into `out`).
- It has 2 callers (`0xa3efee0`, `0xa3df0a0`), so it also covers the `0xa4510c7` entry.
- Request info is harder to reach from `self` here (nested offset unknown). Correlate by setting a thread-local `current_self` before calling the original. encode_body runs synchronously inside it and can map `current_self -> opts`.

Use this point only if the `0xa4510c7` requests matter.

## 5. Bytes and allocator facts (high unless stated)

`bytes::Bytes` = `{vtable, ptr, len, data}` (0x20 bytes), confirmed. The vtable has 5 entries `{clone, to_vec, to_mut, is_unique, drop}`, and every call passes `(&data, ptr, len)`:

- clone (`0x17cad2`): `vtable[0](out, &data, ptr, len)`.
- drop (`0x90b0`): `vtable[4](&data, ptr, len)`, so call `((void(*)(void*,const u8*,size_t))vt[4])(&b->data, b->ptr, b->len)`.

Known vtables:

- `STATIC_VTABLE` = `0x1537ac40`: `[0xf7f3860, 0xf7f38b0, 0xf7f38a0, 0x10fe20, 0x1320]`. Its drop is `0x1320` = `ret` (no-op). `HeaderValue::from_static` (`0xa4312b5`, anchor `HeaderValue::from_static with invalid bytes`) references it. Twelve other copies exist for other crate instances; use this one.
- `SHARED_VTABLE` = `0x1676c9d8`.

Constructors and allocator:

- `Bytes::from(Vec<u8>)` = `0xf7f3fd9(Bytes* out, Vec<u8>* v)`, with Vec = `{cap, ptr, len}`.
  - If `cap == len` it takes the promotable path (`0xf7f40a1`).
  - Otherwise it allocates a 0x18-byte `Shared {buf, cap, refcnt=1}`.
- Global allocator: Phoenix uses its own tracking allocator. I found no mimalloc, jemalloc or snmalloc strings.
  - `__rust_alloc` = `0x63e4100(size rcx, align rdx) -> ptr`. It checks init via `0x63e4b21`, allocates via `0x80e9023(&GLOBAL 0x1c7e2ac0, size, align)`, and falls back to `0x115c9f30`.
  - `__rust_dealloc` = `0x63e4150(ptr rcx, size rdx, ...)`. It calls `0x80e9052(&GLOBAL, ptr, ..., size)` and decrements an atomic byte counter at `0x1c7e2a88` (guess on the exact third argument).
  - Wrapper `0xa15bbe7(rcx, rdx)` goes through `0x57f3a0`, which calls `0x63e4100` with the arguments swapped.

### How to build a replacement body

- **Preferred (owned, no leak):** allocate `len` bytes with `0x63e4100(len, 1)` and memcpy. Then build `Vec{cap=len, ptr, len}` and call `0xf7f3fd9(&newBytes, &vec)`. Phoenix frees the buffer with its own allocator. Never hand Phoenix a buffer from the CRT heap through an owning vtable.
- **Simplest:** `{STATIC_VTABLE, buf, len, data=0}` with a buffer that lives forever. Clone and drop are then no-ops. Bodies can be retained, e.g. by `response_cache.rs`, so a ring buffer like the gateway `g_kept` deque is NOT safe here. The buffer must truly leak, or you must use the owned path.
- Drop the old body through its own vtable (`vt[4]`) after swapping, unless you still need its bytes.

## 6. Correlation design (how the three hooks fit together)

```
pre-hook 0xa472cbc:      key = opts (arg6). store {method tag, path copy, json ptr}.
                         (a Value* is only valid during the call; read it now if needed)
hook 0xa3efee0 first poll: if self[0x3130]==0: map self -> key=self[0x30] (opts) and the request info.
hook 0xa47315d:           look up opts (r8) -> {method, path}. Ask the plugin: pass / rewrite / block.
hook 0xa3efee0 Ready:     look up self -> {method, path}. Ask the plugin: pass / replace body. Erase.
hook 0xa2b0e00 (drop):    erase self.
```

All three run on Phoenix's async worker threads. Keep callbacks short and synchronous. Wrap them in SEH the way `on_gateway_message_safe` does.

## 7. Other findings useful later

- **Header builder** `0xa474de9`. Anchors: `X-Fingerprint`, `X-Installation-ID`, `x-client-trace-id`, `X-Context-Properties`, `X-Captcha-*`, `X-Audit-Log-Reason`, `X-Failed-Requests`, `If-None-Match`, `X-Discord-Original-MD5`. Its only caller is the executor, so it is a possible point for header edits. Header insert helper: `0xa47bdf3(map, name_ptr, name_len, value...)`.
- **Route shape** `0xa478633` (route_stats.rs:241) normalizes paths to `:id`. If plugins want route patterns rather than raw paths, reuse it (or reimplement it).
- **Client observers.** `inner+0x3b0/+0x3b8` is an `Option<Arc<dyn RequestObserver>>`, called with `(&method, url, json)` through vtable+0x28 (devtools/network capture). `inner+0x238/+0x240` is called on Err.
- **Test routes (devtools, Playwright-like).** Ops `route / media_route / socket_route / unroute / unroute_all / route_hits / requests`. Actions `fulfill{status,headers,json,body_base64}`, `abort`, `continue{headers}`, `hold/hold_ms`, `times`, `then`, `request_body`.
  - Parser `0xa454e88`, action parser `0xa461132`, check `0xa453ac9`. The check is called from transport.rs `0xa3f4b42`, error "connection aborted by a test route".
  - Record serializer `0xa4799f4` (test_routes.rs:1183/1195). Fields: id, method (+0xe8), path (+0x10), query (+0x28), body (+0x58), status (+0x110), finished (+0x114), response (+0xa0).
  - If the DLL can register routes in this table, it gets block (`abort`) and fake response (`fulfill`) for free, including at the transport level. That needs a separate investigation into how routes are registered and whether the feature is compiled in or gated in release builds.
- **Net-layer capture.** `pool.rs:406` `0xcc502e6` goes to request_log `0xd72ddb3` (`http request` span). The capture Record serializer is `0xcc4c29d`. These are too low-level for body rewriting (post-hyper).
- **Path templates** use the new rustc fmt byte-coded templates. Example: `"\n/channels/\xc0\x07/typing"` at `0x15495d4a`. Search raw bytes such as `b"/channels/\xc0"` and take the refs to the template start, 1 to 3 bytes earlier.

## 8. Open questions / next steps

1. Verify at runtime with probe.cpp. Hook `0xa472cbc` and `0xa47315d`, send a message containing the marker `CNDRPRB`, and confirm that path and body show up where described.
2. Confirm that an encode_body error neither retries nor shows up in `X-Failed-Requests`.
3. Confirm the InnerResponse offsets (+0x60 status, +0x68 body) on a `GET /channels/:id/messages`.
4. Map the multipart/stream entry `0xa472ae0` (24 callers) if message sends with attachments need content rewriting.
5. Policy note: docs/inprocess-design.md says nothing may change what is sent to Discord in a way an official client would not send. Rewriting message content is within that rule. Blocking typing and science is too, since the official client can be configured not to send them. Keep any header or body changes inside that limit.

## Bytes vtable calling convention (verified 2026-12-14)

Phoenix's `bytes` vtable is `{clone, to_vec, to_mut, is_unique, drop}` (STATIC_VTABLE at
`0x1676c930`, SHARED at `0x1676c9d8`, promotable ones right after), but the arguments are not what
the Rust signatures suggest:

| entry | call |
|---|---|
| clone | `clone(Bytes* out, AtomicPtr* &data, ptr, len)` (SHARED clone starts `mov rdx, [rdx]`) |
| is_unique | `is_unique(AtomicPtr* &data)` (`mov rcx, [rcx]`) |
| drop | `drop(void* data, ptr, len)`: the data **word itself**. Phoenix's Bytes drop (`0x90b0`) loads `[bytes+0x18]` before the call, SHARED drop does `lock dec [rcx+0x10]` on it directly. |

Passing `&data` to drop (as bytes' source reads) corrupted the heap: a SHARED body's drop then
decremented a "ref count" inside our own struct and freed garbage.

## macOS arm64 (mac-2.0.101652, verified live 2026-12-17)

The same hooks and Cinder REST run on the Mac build (`platform/mac/http_mac.cpp`,
`rest_mac.cpp`, `guard_mac.cpp`; locators in `patcher/mac_symbols.py`). Layouts match Windows;
the calling conventions do not:

| symbol | arm64 call | Windows |
|---|---|---|
| `rest_future_poll` | `poll(self x0, cx x1)`, 0x88-byte result through x8 | `poll(out, self, cx)` |
| `rest_encode_body` | `encode(json x0, opts x1)`, result through x8 | `encode(out, json, opts)` |
| `rest_request` | `(client, &method, path, len, json, opts)` -> `Pin<Box<dyn>>` in x0:x1 | same, rax:rdx |
| `tokio_try_current` | `try_current()`, 16-byte `{tag, arc}` / `{2, kind}` **through x8** (not x0:x1) | `try_current(out)` |
| `tokio_enter` | `enter(&Handle x0)`, 24-byte guard through x8 | `enter(guard, h)` |
| `rust_dealloc` | `(ptr, size, align)` | same |
| Bytes drop (vtable slot 4) | `drop(data word, ptr, len)` (callers do `ldr x0, [&data]` first) | same |
| waker `clone` | returns RawWaker in x0:x1: a plain C function | needs a generated `mov rax, rcx; mov rdx, rcx` stub |

Checked from mac code: future vtable `{drop, 0x3138, 8, poll}`, state byte at +0x3130 (rest_request's
`mov w8, #0x3130; strb wzr, [sp, x8]`, drop's first instruction); Method/&Client/path at
+0x00/+0x18/+0x20/+0x28; RequestOpts defaults field for field (typing route); encode result
`{-1, kind 1, Bytes at +0x10}`; Bytes `{vtable, ptr, len, data}` at response +0x68 (a route's
drop sequence). Live: response status at +0x60 (200 for `GET /users/@me`), the Err payload
(variant 1, code +0x10, message +0x18, status +0x78) on a 403. Phoenix catches crashes with
signal handlers on an alternate stack (SEGV, BUS, ILL, TRAP, ABRT); with crash reports off, the
only task exception port seen was EXC_RESOURCE (probably the system's). Cinder's REST thread has a thread-level Mach exception port that recovers faults
inside guarded calls (tested: bad access and `brk` caught) and passes all others on.
