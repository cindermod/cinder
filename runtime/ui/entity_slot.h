#pragma once
// Whether a slot of App's entities still holds one (Linux), apart from Phoenix so test/entity_slot_test.cpp
// runs it. For ui/modal.cpp's find_workspace, which looks again when a Workspace has gone (a sign-out).
//
// slot: {u8 0 taken / 1 empty, u32 generation at +4, the entity's data and vtable at +8 and +16}. ref: the
// ref-count map's slot of the same index: {u64 count, u32 generation at +8}. Phoenix empties a slot by its first
// word only, so data and vtable of what was there stay. And an empty ref-count slot has the index of the next empty
// one in the place of the count. So neither says that something is there: a handle made from such a slot is
// for an entity that doesn't exist, and Phoenix ends when it is asked to update that. Its own check before an
// update (0x16638e10 on 2.0.101989) reads the first two; one that is being updated right now counts as empty.
#include <cstdint>
#include <cstring>

inline bool entity_slot_taken(const uint8_t* slot, const uint8_t* ref) {
    uint32_t gen, ref_gen;
    uint64_t count;
    memcpy(&gen, slot + 4, 4);
    memcpy(&ref_gen, ref + 8, 4);
    memcpy(&count, ref, 8);
    return slot[0] == 0 && gen == ref_gen && count != 0;
}
