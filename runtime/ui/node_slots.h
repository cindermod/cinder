// Cinder's elements inside what Phoenix builds with its node API (Rc node handles; docs/ui-inject-research.md), where no
// GPUI element is returned that could be wrapped: the slot "<prefix><message id>" as one more child of a node. A slot there
// is only one of has its whole name as the prefix, and the id 0.
#pragma once
#include <atomic>
#include <cstdint>
#include <memory>
#include "json.hpp"

// One place such a slot goes to. All of it is used on Phoenix's UI thread only, except `off`.
struct NodeSlot {
    const char* prefix;                 // the slot's name before the message's id
    const char* what;                   // for the log: "message top", ...
    void (*drawn)(uint64_t id);         // a tree of this slot was built (each time); may be nullptr
    void (*failed)();                   // this place was turned off, once; may be nullptr
    const char* instead = nullptr;      // the slot drawn for a message whose own is empty; may be nullptr
    std::atomic<bool> off{false};
};

// The three functions of Phoenix's this needs, from the symbol map. False: not on this build.
bool node_slots_ready(const char* what);
std::shared_ptr<const nlohmann::json> node_slot_for(const NodeSlot& slot, uint64_t id);
uint64_t node_slot_version(const std::shared_ptr<const nlohmann::json>& node);   // changes with the slot's content
void node_slot_fail(NodeSlot& slot, const char* why);
// Adds the element to `parent` (moved in; the handle returned is the one to use from here on). 0 on failure.
// Its closure reads the slot each time Phoenix lays it out, and draws nothing while the slot is empty.
uint64_t node_slot_add(uint64_t parent, NodeSlot& slot, uint64_t id, uint64_t version);
bool snowflake_like(uint64_t id);       // whether it can be a message's id
