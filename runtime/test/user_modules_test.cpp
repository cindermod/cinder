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
    m.plugins({d + "zoo.js", d + "foo.js", d + "_last.js", d + "alice(mine.js", d + "foo/index.js", d + "Bar.js"});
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
    m.plugins({d + "foo/index.tsx", d + "bar.ts"});
    check("TypeScript in a folder", m.name(d + "foo/index.tsx"), "user plugin 2 of 2");
    check("... and what it imports", m.name(d + "foo/ui/Button.tsx"), "user plugin 2 of 2, file 2");
    for (int i = 0; i < 12; i++) m.name(d + "foo/" + std::to_string(i) + ".ts");
    check("an error with the files' names, for the plugin's page", m.readable("user plugin 2 of 2, file 2 has no x; user plugin 2 of 2; user plugin 1 of 2:3; user plugin 2 of 2, file 13"),
          "ui/Button.tsx has no x; index.tsx; bar.ts:3; 10.ts");
    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
