#pragma once
// Cinder's own files that change while Discord runs: plugins' data (datastore.json) and the notification log. One write is
// a temp file, an fsync and a rename: 50 ms on a busy disk, and seconds on a very slow one. So the threads of Discord and
// the one that runs the plugins only hand the text over, and a thread of its own writes it, outside every lock.
// (settings.json has a writer of its own: what other programs change in it has to be merged.)
#include <filesystem>
#include <string>

// The file is to have this text. Returns at once. A text that isn't written yet is replaced by a newer one for that file.
// A write that fails is tried again after 1 s, then less and less often, up to every 60 s, until it works.
void cinder_file_put(const std::filesystem::path& path, std::string text);
// The file is to be gone. As above: on that thread, and a put after it counts.
void cinder_file_remove(const std::filesystem::path& path);
// The text that is still to be written, if there is one: newer than the file.
bool cinder_file_pending(const std::filesystem::path& path, std::string& text);
// Writes what isn't on the disk yet, before the process ends (also run at exit). False: something couldn't be written.
bool cinder_files_flush();
