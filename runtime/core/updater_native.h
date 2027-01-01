#pragma once
// The Updater plugin's natives (core/updater_native.cpp): a window onto the launcher's own
// self-update (launcher/updater.py, docs/updater.md). No download or install code here: the
// runtime reads the launcher's state and hands it requests, the launcher does the work.
#include "quickjs.h"

// updateInfo(): JSON {supported, installed, build, pagesReady, mode, chosen, state: <update.json>, discord: <discord-end.json,
// Windows>}. chosen: whether mode is the user's choice, and not the default.
// On Windows the first call also starts the launcher's watcher when none runs.
JSValue cinder_n_update_info(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv);
// updateRequest(action, version?, build?): "check" | "install" | "restart" into update-request.json
// for the launcher's watcher (started if it is not running); install and restart also name the
// release shown (version and build). False when it could not be written or not installed.
JSValue cinder_n_update_request(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv);
// updateSetMode(mode): launcher.json "updates" = "auto" | "notify" | "off". False on failure.
JSValue cinder_n_update_set_mode(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv);
// updateQuit(version?, build?): closes Discord (settings and plugin data flushed first) so the watcher installs a staged release and
// starts Discord again. Only when update.json says a release is staged and the request is in;
// returns false otherwise (and then Discord stays open). On Linux version and build (the release the
// button showed) have to be the staged one, and go to the install helper.
JSValue cinder_n_update_quit(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv);
// discordRequest(action): "get" (a newer Discord) | "restart" (open the one that is ready) into discord-request.json for the
// launcher's watcher. It is there also when Cinder's own updates are off. Windows only.
JSValue cinder_n_discord_request(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv);
// discordQuit(): closes Discord (settings and plugin data flushed first) so that the watcher opens the new version. Only while the watcher
// says that it waits for that (discord-end.json "go"); returns false otherwise, and Discord stays open.
JSValue cinder_n_discord_quit(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv);
