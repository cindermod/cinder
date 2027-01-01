#pragma once
// Calls start once, on Discord's own thread, when this Discord becomes the only one after all (first.cpp). For the start of
// the library, before Discord's main().
void cinder_when_discord_is_first(void (*start)());
// The program that holds this lock of Cinder's (a flock on the file). runs: it holds an app.lock of Discord's too. ends: it
// doesn't. unknown: the system doesn't say who it is, or nobody has the lock any more.
enum class CinderHolder { runs, ends, unknown };
CinderHolder cinder_lock_holder(const char* file);
