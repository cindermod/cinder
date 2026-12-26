#pragma once
// The outermost call of a thread or a callback of Cinder's. An exception that leaves one ends Discord (std::terminate), and
// what it is about may be no more than a wrong word in somebody's file. Here it ends with a line in the log instead.
#include <exception>
#include "core/log.h"
#include "core/log_clean.h"
#ifdef __linux__
void cinder_exception_stopped(const void* where) noexcept;   // platform/linux/win32.cpp: a panic of Phoenix's may end in any catch
#endif

// Runs fn. what: a fixed text for the log. False: an exception ended it.
template <class Fn>
bool cinder_no_throw(const char* what, Fn&& fn) {
    try {
        fn();
        return true;
    } catch (const std::exception& e) {
        vp_log("%s: stopped by an error (%s), the rest goes on", what, cinder_error_kind(e).c_str());
    } catch (...) {
#ifdef __linux__
        cinder_exception_stopped(__builtin_return_address(0));
#endif
        vp_log("%s: stopped by an error, the rest goes on", what);
    }
    return false;
}
