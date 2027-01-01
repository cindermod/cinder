// core/stand_ins.h: which names a file of a user's plugin imports from Vencord's modules, and the module it gets for those that
// Cinder doesn't have. What is in such a module when it runs: test/translate_test.cpp (Cinder's engine), test/stand_in_test.mjs.
// Build and run: test\stand_ins_test.cmd, test/stand_ins_test.sh. It opens nothing.
#include "core/stand_ins.h"
#include <chrono>
#include <cstdio>

static int all = 0, bad = 0;
static void check(const std::string& what, bool pass, const std::string& got = "") {
    all++;
    if (!pass) { bad++; printf("FAIL %s%s%s\n", what.c_str(), got.empty() ? "" : ": ", got.substr(0, 600).c_str()); }
}
static std::string said(const std::vector<stand_ins::Import>& found) {
    std::string out;
    for (const auto& x : found) {
        out += (out.empty() ? "" : "; ") + x.from + ":";
        for (const auto& n : x.names) out += " " + n;
    }
    return out;
}
static std::string of(const std::string& code) { return said(stand_ins::imports(code, userplugins::vencord_module)); }
static void is(const std::string& what, const std::string& code, const std::string& want) {
    const std::string got = of(code);
    check(what, got == want, got + "  not  " + want);
}

int main() {
    for (const char* name : {"@webpack", "@webpack/common", "@utils/misc", "@api/Settings", "@components/Icons", "@plugins/other", "@equicordplugins/other/utils", "@shared/debounce", "@vencord/discord-types", "@main/x", "~plugins"})
        check(std::string("of Vencord: ") + name, userplugins::vencord_module(name));
    for (const char* name : {"", "@", "gifenc", "./utils", "@scope/library", "@discordjs/voice", "cinder/ui", "electron", "fs", "@webpackx/common", "~plugins/x", "@utils\n"})
        check(std::string("not of Vencord: ") + name, !userplugins::vencord_module(name));
    check("a name without an end", !userplugins::vencord_module("@" + std::string(100000, 'a')) && !userplugins::vencord_module("@utils/" + std::string(100000, 'a')));

    is("names", "import { a, b as c, } from \"@webpack/common\";", "@webpack/common: a b");
    is("a default export, alone and with names", "import X from '@utils/misc'; import Y, { z } from \"@api/Styles\";", "@utils/misc: default; @api/Styles: default z");
    is("everything, by name", "import * as W from \"@webpack\"; W.findStore(\"x\"); W?.later(); const { one, two: three, four = W.five } = W;", "@webpack: findStore later five one two four");
    is("nothing of it", "import \"@utils/misc\";", "@utils/misc:");
    is("without spaces, as a tool writes it", "import{a as b,c}from\"@webpack/common\";import d from\"@utils/misc\";export{e}from\"@api/Styles\"", "@webpack/common: a c; @utils/misc: default; @api/Styles: e");
    is("over several lines, with comments", "import {\n  a, // one\n  /* two */ b as /* x */ c,\n}\n from // here\n '@webpack/common'", "@webpack/common: a b");
    is("handed on", "export { a, b as default } from \"@utils/misc\"; export * from \"@api/Styles\"; export * as all from \"@api/Badges\";", "@utils/misc: a b; @api/Styles:; @api/Badges:");
    is("names in quotes", "import { \"a-b\" as c, \"d\" as e } from \"@utils/misc\";", "@utils/misc: d");
    is("while it runs", "const { a, b: c } = await import(\"@plugins/x\"); const y = await import('@utils/misc'); y.d(); (await import(\"@api/Styles\")).e; import(\"@webpack/common\").then(z => z.f);",
       "@plugins/x: a b; @utils/misc: d; @api/Styles: e; @webpack/common:");
    is("the same module twice", "import { a } from \"@utils/misc\"; import { b, a as c } from \"@utils/misc\";", "@utils/misc: a b");
    is("other modules", "import a from \"gifenc\"; import { b } from \"./b\"; import { c } from \"@scope/library\"; import fs from \"fs\";", "");
    is("only what looks like it", "const important = { import: 1 }; x.import; report(\"import { a } from\"); exports.a = 1; import.meta.url;", "");
    is("words in front", "reimport { a } from \"@utils/misc\"; $export { b } from \"@utils/misc\";", "");
    is("broken code", "import { a, from \"@utils/misc\"; import { b } from \"@utils/misc", "");
    is("a name that is none", "import { 1a, " + std::string(200, 'b') + ", c } from \"@utils/misc\";", "@utils/misc: c");

    // ---- what the engine gets
    const auto text = [](const std::string& code, const std::string& from, bool there, const char* has = R"({"@webpack/common": ["React", "default", "useState"]})") {
        stand_ins::StandIns s;
        s.read("/u/a/index.js", code);
        s.known(nlohmann::json::parse(has));
        return s.module("/u/a/index.js", from, there, "user plugin 1 of 1");
    };
    const std::string common = "@webpack/common";
    check("everything is there: Cinder's own module", text("import { React, useState } from \"@webpack/common\";", common, true).empty());
    check("the file imports nothing of it", text("", common, true).empty());
    check("nobody asked what Cinder's has", text("import { a } from \"@utils/misc\";", "@utils/misc", true).empty());
    std::string got = text("import { React, ColorPicker as C } from \"@webpack/common\";", common, true);
    check("one that is missing", got == "import { missingPart } from \"cinder/standin\"; export * from \"@webpack/common\"; const part = missingPart(\"user plugin 1 of 1\", \"@webpack/common\"), p0 = part(\"ColorPicker\"); export { p0 as ColorPicker, };", got);
    got = text("import D, { Gone } from \"@webpack/common\";", common, true);
    check("its default export is there", got.find("export { default } from \"@webpack/common\";") != std::string::npos, got);
    got = text("import D, { gone } from \"@plugins/other\";", "@plugins/other", false);
    check("the whole module is missing", got.find("export *") == std::string::npos && got.find("p0 as default, p1 as gone, ") != std::string::npos, got);
    got = text("import \"@plugins/other\";", "@plugins/other", false);
    check("... and nothing of it is named", got.find("export { };") != std::string::npos, got);
    check("no library, no file and none of Cinder's own modules gets one", text("import a from \"gifenc\"; import { b } from \"cinder/ui\";", "gifenc", false).empty() && text("", "cinder/ui", false).empty() && text("", "@scope/x", false).empty());
    got = text("import { a } from \"@utils/x\\\"; evil(); \\\"\";", "@utils/x\"; evil(); \"", false);
    check("a name can't write code", got.find("\"@utils/x\\\"; evil(); \\\"\"") != std::string::npos, got);
    {
        stand_ins::StandIns s;
        s.read("/u/a/index.js", "import { a } from \"@utils/misc.js\"; import { b } from \"@plugins/x\"; import { c } from \"@webpack/common\";");
        s.read("/u/b.js", "import { d } from \"@api/Styles\";");
        const std::map<std::string, std::string> files{{"/u/a/index.js", ""}};
        auto there = [](const std::string& id) { return id[1] != 'p'; };
        auto list = s.unknown(files, there);
        check("asks for what these files import and Cinder has", list == std::vector<std::string>{"@utils/misc", "@webpack/common"}, list.empty() ? "nothing" : list[0]);
        got = stand_ins::StandIns::question(list);
        check("the question", got == "import * as m0 from \"@utils/misc\"; import * as m1 from \"@webpack/common\"; __cinder.modulesHave({ \"@utils/misc\": m0, \"@webpack/common\": m1, });", got);
        s.known(nlohmann::json::parse(R"({"@utils/misc": ["a"], "@webpack/common": "odd", "x": [1, null]})"));
        list = s.unknown(files, there);
        check("... once", list == std::vector<std::string>{"@webpack/common"}, std::to_string(list.size()));
        check("\".js\" at the end is the same module", s.module("/u/a/index.js", "@utils/misc.js", true, "p").empty());
        s.known(nlohmann::json::parse("[]")), s.known(nlohmann::json());
        s.read("/u/a/index.js", "import { z } from \"@utils/misc\";");
        check("a file that changed", s.module("/u/a/index.js", "@utils/misc", true, "p").find("as z,") != std::string::npos);
    }

    // ---- Node's and Electron's modules, in a native.ts
    check("Cinder's for path, util and electron", userplugins::node_here("path") == "cinder/nodePath" && userplugins::node_here("node:util") == "cinder/nodeUtil" && userplugins::node_here("electron") == "cinder/electron" &&
        userplugins::node_here("fs").empty() && userplugins::node_here("path/posix").empty() && userplugins::node_here("node:electron2").empty() && userplugins::node_here("").empty());
    const char* ours = R"({"cinder/nodePath": ["default", "join"], "cinder/electron": ["shell"], "cinder/nodeUtil": ["promisify", "default"]})";
    got = text("import { readFile } from \"node:fs/promises\"; import * as fs from \"fs\"; fs.existsSync(\"a\");", "fs", false, ours);
    check("one that isn't there", got == "import { missingNode } from \"cinder/standin\"; const part = missingNode(\"user plugin 1 of 1\", \"fs\", \"This plugin wants to read and write any file on this computer. Cinder doesn't allow that. A plugin can keep files of its own with \\\"cinder/native\\\".\"), p0 = part(\"existsSync\"); export { p0 as existsSync, };", got);
    got = text("import path, { join, matchesGlob } from \"node:path\";", "node:path", true, ours);
    check("one that Cinder has, with a name that it doesn't", got == "import { missingNode } from \"cinder/standin\"; export * from \"cinder/nodePath\"; export { default } from \"cinder/nodePath\"; const part = missingNode(\"user plugin 1 of 1\", \"node:path\", \"This plugin uses Node's \\\"path\\\", which Cinder doesn't have.\"), p0 = part(\"matchesGlob\"); export { p0 as matchesGlob, };", got);
    check("... and only names that it has", text("import path, { join } from \"path\"; import { shell } from \"electron\";", "path", true, ours).empty() && text("import { shell } from \"electron\";", "electron", true, ours).empty());
    got = text("import { safeStorage } from \"electron\";", "electron", true, ours);
    check("another part of Electron", got.find("\"This plugin uses Electron's \\\"electron\\\", which Cinder doesn't have.\"") != std::string::npos && got.find("p0 as safeStorage") != std::string::npos, got);

    // ---- files made to take long, or much room
    std::string many = "import { ", stars, comments, braces, dynamic, opens = "import * as x from \"@utils/misc\";";
    for (int i = 0; i < 100000; i++) many += "n" + std::to_string(i) + ", ";
    many += "} from \"@utils/misc\";";
    for (int i = 0; i < 20000; i++) stars += "import * as a" + std::to_string(i) + " from \"@utils/misc\"; ";
    while (comments.size() < 4u << 20) comments += "import /* ";
    while (braces.size() < 4u << 20) braces += "import {";
    while (dynamic.size() < 4u << 20) dynamic += "} = await import(\"@utils/misc\");";
    while (opens.size() < 4u << 20) opens += "}=x ";
    std::string dots = "import * as x from \"@utils/misc\";";
    while (dots.size() < 4u << 20) dots += " x.";
    const std::pair<const char*, const std::string*> made[] = {{"names", &many}, {"import *", &stars}, {"comments", &comments}, {"brackets", &braces}, {"import()", &dynamic}, {"closed brackets", &opens}, {"dots", &dots}};
    for (const auto& [what, code] : made) {
        const auto t0 = std::chrono::steady_clock::now();
        const auto found = stand_ins::imports(*code, userplugins::vencord_module);
        const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
        size_t names = 0;
        for (const auto& x : found) names += x.names.size();
        printf("%zu KB of %s: %.0f ms, %zu names\n", code->size() >> 10, what, ms, names);
        check(std::string("a file full of ") + what, ms < 5000 && names <= stand_ins::kNames, std::to_string(ms) + " ms, " + std::to_string(names));
    }
    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
