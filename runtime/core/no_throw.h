#pragma once
// The outermost call of a thread or a callback of Cinder's. An exception that leaves one ends Discord (std::terminate), and
// what it is about may be no more than a wrong word in somebody's file. Here it ends with a line in the log instead.
#include <exception>
#include "core/log.h"
#include "core/log_clean.h"

// Runs fn. what: a fixed text for the log. False: an exception ended it.
template <class Fn>
bool cinder_no_throw(const char* what, Fn&& fn) {
    try {
        fn();
        return true;
    } catch (const std::exception& e) {
        vp_log("%s: stopped by an error (%s), the rest goes on", what, cinder_error_kind(e).c_str());
    } catch (...) {
        vp_log("%s: stopped by an error, the rest goes on", what);
    }
    return false;
}
