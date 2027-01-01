#pragma once
// The themes are read long after Discord's first frame, and Discord keeps a login picture that it has drawn once. So the finished
// picture of the themes that are on is kept as a file in Cinder's folder, and the next start has it before the first frame.
#include <string>
#include <vector>

// What a login picture was made from: the themes that are on, in their order, the one of them that it is from ("Dusk.ctheme",
// "Dusk/theme.json"), and for a theme in a folder the page's "image". theme is empty: none of them has one. read: whether the
// themes folder was read at all, without which nothing is known.
struct LoginFrom {
    std::vector<std::string> on;
    std::string theme, picture;
    bool read = false;
};

// Before the first frame, when the asset overrides are in: gives Discord the kept picture if everything still is as it was then.
// Without a file this is one look for it.
void login_first_load();
// The size of the page that the kept picture was made for and where it began in the window, also when the picture itself isn't used.
// w is 0 when there was none. Any thread.
void login_first_size(int& w, int& h, int& top);
// To be called when the themes have been read (from.read) or one was switched: keeps `svg` for the next start, or nothing when it is empty. Any thread, one call
// at a time. True: login_first_load gave Discord a picture, and this is the first call since.
bool login_first_save(const LoginFrom& from, const std::string& svg);
