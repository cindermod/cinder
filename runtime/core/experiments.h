#pragma once
// Experiment overrides: Phoenix's bool experiments forced while a plugin that may force them is on
// (the fixed list in core/experiment_override.h; core/experiments.cpp). Windows only for now.
//
// Phoenix's evaluator (patcher: sym_experiment_eval_bool) still runs every time: the hook calls it
// first, so exposure logging and everything it owns stay as Phoenix has them, then answers the
// forced value for a listed experiment whose plugin is on. Nothing is saved or sent: the account's
// assignment and Discord's own overrides are untouched, and turning the plugin off gives
// Phoenix's answer again.

// Hooks the evaluator (once; later calls do nothing). False when this build has no evaluator in
// its map or the hook could not go in (logged), and on other platforms.
bool experiment_overrides_install();
// Whether the hook is in.
bool experiment_overrides_active();
