#pragma once
#include <string>
// Hands Phoenix a gateway frame the server never sent (a full {"t":...,"op":0,"d":...} JSON
// dispatch). The gateway task is woken and decodes it right away on its own task, exactly as
// if it had arrived from the server (if the waker is unknown: with the next real message).
// Plugins' gateway handlers do not see it. Injected frames carry no "s" (sequence number).
void gateway_inject(std::string frame);
// False until the inject hooks are installed (symbols missing for this build).
bool gateway_can_inject();
