#pragma once
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>

// A frame's text on its way to those that read it later, on another thread (the plugins, MessageLogger): one
// copy for all of them, made when the first one asks.
class GatewayText {
public:
    GatewayText(const uint8_t* p, size_t n) : ptr(p), len(n) {}
    explicit GatewayText(std::shared_ptr<const std::string> text) : ptr((const uint8_t*)text->data()), len(text->size()), kept_(std::move(text)) {}
    const uint8_t* const ptr;
    const size_t len;
    const std::shared_ptr<const std::string>& kept() {
        if (!kept_) kept_ = std::make_shared<const std::string>((const char*)ptr, len);
        return kept_;
    }

private:
    std::shared_ptr<const std::string> kept_;
};

// One inbound gateway text frame (JSON) before Phoenix parses it. Returns the frame Phoenix should
// parse instead (a stable pointer, kept alive for the parsed value's borrows), or nullptr to keep
// it. Call from the parser hooks; frames Cinder injects itself pass straight through.
const std::string* cinder_gateway_frame(const uint8_t* ptr, size_t len);
// Event name ("t") of a frame, "(no t)" if none.
std::string cinder_gateway_event_name(const uint8_t* p, size_t len);
// When the gateway hooks went in (plat::now_ms()): the log says how long before READY.
void cinder_gateway_hooks_in(uint64_t now_ms);
// True while the session's READY was missed (the first event seen was a later one) and no new READY came.
bool cinder_gateway_ready_missed();
// True while the session's READY was partial (its IDENTIFY kept Phoenix's cached versions) and no complete one came.
bool cinder_gateway_ready_partial();
// The outgoing hook is made: from here an IDENTIFY that doesn't pass it counts as left unchanged.
void cinder_gateway_identify_watched();
// An IDENTIFY that leaves on the main gateway, as it goes (after any rewrite): what it asks for.
void cinder_gateway_identify_sent(const uint8_t* text, size_t len);
// Marks frames decoded on this thread as Cinder's own (injection) while on.
void cinder_gateway_set_injecting(bool on);
// Keeps a frame alive like the replacements (Phoenix may borrow from it); returns its stable copy.
const std::string* cinder_gateway_keep(std::string frame);
const std::string* cinder_gateway_keep(std::shared_ptr<const std::string> frame);
// CINDER_DIAG: time spent per frame (by event type) on the gateway thread; report logs the totals.
void cinder_gateway_diag(bool on);
void cinder_gateway_diag_report();
