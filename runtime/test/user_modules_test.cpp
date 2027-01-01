// core/user_modules.h: what the files of the user plugins are called in the JavaScript engine, and so in the log.
// sh test/user_modules_test.sh (from runtime).
#include "core/user_modules.h"
#include <cstdio>

static int bad = 0, all = 0;
static void check(const char* what, const std::string& got, const std::string& want) {
    all++;
    if (got == want) return;
    bad++;
    printf("FAIL %s\n    got  %s\n    want %s\n", what, got.c_str(), want.c_str());
}

int main() {
    const std::string d = "C:/Users/you/a.jstuff/Cinder/userplugins/";   // ".js" in the middle of a folder's name
    UserModules m;
    m.plugins({d + "zoo.js", d + "foo.js", d + "_last.js", d + "alice(mine.js", d + "foo/index.js", d + "Bar.js"}, d.substr(0, d.size() - 1));
    std::string order;
    for (const std::string& f : m.plugins()) order += f.substr(d.size()) + " ";
    check("by name as Windows lists them, a folder before a file of the same name", order, "alice(mine.js Bar.js foo/index.js foo.js zoo.js _last.js ");
    check("a plugin", m.name(d + "alice(mine.js"), "user plugin 1 of 6");
    check("one in a folder", m.name(d + "foo/index.js"), "user plugin 3 of 6");
    check("what it imports", m.name(d + "foo/alice.js"), "user plugin 3 of 6, file 2");
    check("... the next one", m.name(d + "foo/lib/alice.js"), "user plugin 3 of 6, file 3");
    check("... keeps its name", m.name(d + "foo/alice.js"), "user plugin 3 of 6, file 2");
    check("a file that belongs to none", m.name("/home/you/x.js-old.js"), "a user plugin, file 2");
    check("a folder that only starts the same", m.name(d + "foobar/alice.js"), "a user plugin, file 3");
    for (const std::string& f : {d + "foo.js", d + "foo/alice.js", std::string("/home/you/x.js-old.js")}) {
        const std::string* back = m.path(m.name(f));
        check("the core finds the file again", back ? *back : "nothing", f);
    }
    check("any other name is no user plugin's", m.path("js/cinder.js") || m.path(d + "foo.js") ? "found" : "null", "null");
    // While Discord runs: newer files of the second plugin, then again, and a plugin that is new.
    m.plugins({d + "foo/index.tsx", d + "bar.ts"}, d.substr(0, d.size() - 1));
    const std::string v = d.substr(0, d.size() - 1);
    m.later(v + "\x01" "1/foo/index.tsx", 2);
    m.later(v + "\x01" "2/foo/index.tsx", 2);
    m.later(v + "\x01" "3/new.ts", 3);
    check("another version of a plugin", m.name(v + "\x01" "2/foo/index.tsx"), "user plugin 2, version 3");
    check("... and a file of it", m.name(v + "\x01" "2/foo/ui/Button.tsx"), "user plugin 2, version 3, file 2");
    check("... its own folder", m.own_folder(v + "\x01" "2/foo/ui/Button.tsx"), v + "\x01" "2/foo");
    check("... on its page", m.readable(m.name(v + "\x01" "2/foo/ui/Button.tsx") + ":3; user plugin 2, version 3:1"), "ui/Button.tsx:3; index.tsx:1");
    check("a single file that came later has no folder", m.own_folder(v + "\x01" "3/new.ts"), "");
    // A file outside of the folder keeps its path when it changes, and gets another name.
    const std::string outside = "C:/code/list.ts", was = m.name(outside);
    m.renew(outside);
    const std::string now = m.name(outside);
    check("a file with a new text: another name, which stays", now != was && m.name(outside) == now ? "yes" : "no", "yes");
    check("... and both are this file", *m.path(was) + " " + *m.path(now) + " " + m.readable(was + ", " + now), outside + " " + outside + " list.ts, list.ts");
    m.plugins({d + "foo/index.tsx", d + "bar.ts"}, d.substr(0, d.size() - 1));
    check("TypeScript in a folder", m.name(d + "foo/index.tsx"), "user plugin 2 of 2");
    check("... and what it imports", m.name(d + "foo/ui/Button.tsx"), "user plugin 2 of 2, file 2");
    for (int i = 0; i < 12; i++) m.name(d + "foo/" + std::to_string(i) + ".ts");
    check("an error with the files' names, for the plugin's page", m.readable("user plugin 2 of 2, file 2 has no x; user plugin 2 of 2; user plugin 1 of 2:3; user plugin 2 of 2, file 13"),
          "ui/Button.tsx has no x; index.tsx; bar.ts:3; 10.ts");
    check("a plugin's own folder", m.own_folder(d + "foo/ui/Button.tsx") + " " + m.own_folder(d + "bar.ts"), d + "foo ");
    for (const std::string& i : {"index.tsx", "index.ts", "index.jsx", "index.js"}) {   // directly in the folder: a plugin in a single file
        UserModules loose;
        loose.plugins({d + i, d + "foo.tsx", d + "bar/index.tsx"}, d.substr(0, d.size() - 1));
        check("a loose index file has no folder", loose.own_folder(d + i) + loose.own_folder(d + "foo.tsx") + loose.own_folder(d + "gif.js"), "");
        check("... and the others keep theirs", loose.own_folder(d + "bar/x.ts"), d + "bar");
        check("... a file beside it isn't its own", loose.name(d + "gif.js"), "a user plugin, file 2");
        check("... nor is one in another folder", loose.name(d + "bar/x.ts"), "user plugin 1 of 3, file 2");
        check("... its name on the page", loose.readable(loose.name(d + i) + ":3"), i + ":3");
    }
    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
