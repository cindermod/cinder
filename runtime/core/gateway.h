#pragma once
#include <string>
// Hands Phoenix a gateway frame the server never sent (a full {"t":...,"op":0,"d":...} JSON
// dispatch). It is decoded on the gateway's own task, just before the next inbound websocket
// message, exactly as if it had arrived first. Plugins' gateway handlers do not see it.
void gateway_inject(std::string frame);
// False until the inject hooks are installed (symbols missing for this build).
bool gateway_can_inject();
