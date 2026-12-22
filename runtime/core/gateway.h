#pragma once
#include <string>
// Hands Phoenix a gateway frame the server never sent (a full {"t":...,"op":0,"d":...} JSON
// dispatch). The gateway task is woken and decodes it right away on its own task, exactly as
// if it had arrived from the server (if the waker is unknown: with the next real message).
// Plugins' gateway handlers do not see it. Injected frames carry no "s" (sequence number).
void gateway_inject(std::string frame);
// False until the inject hooks are installed (symbols missing for this build).
bool gateway_can_inject();

// Outgoing gateway frames (core/gateway_out.cpp): lets JS plugins change commands sent to Discord.
void gateway_out_install();
// Whether this command comes from the main gateway's websocket alone, so that websocket is it: IDENTIFY (2), or after a
// lost connection RESUME (6), which comes over a new one. Voice websockets send neither.
inline bool gateway_op_starts_main(int op) { return op == 2 || op == 6; }

// REST bodies for JS plugins (core/http.cpp).
void http_install();
