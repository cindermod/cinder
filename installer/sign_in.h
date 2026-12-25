#pragma once
#include <string>

// Said before the first install when it is true: Cinder's copy of Discord has a login of its own. The same words and the same
// rule are in install.ps1 (SignIn-Note); tools/test_sign_in_words.py compares them.
namespace sign_in {

inline constexpr wchar_t kOnce[] = L"Discord will ask you to sign in once. Cinder uses its own copy of Discord, and that copy can't see your login.";
inline constexpr wchar_t kRegular[] = L" Your regular Discord stays signed in.";

// installed: there is a Cinder. used: that copy has data already, so most likely somebody is signed in there.
// regular: Discord's own install is there.
inline std::wstring note(bool installed, bool used, bool regular) {
    if (installed || used) return L"";
    return regular ? std::wstring(kOnce) + kRegular : std::wstring(kOnce);
}

}  // namespace sign_in
