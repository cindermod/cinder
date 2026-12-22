// ui/hover_colors.h: which elements change colour under the mouse, and the slot each one is in.
#include <cstdio>
#include "ui/hover_colors.h"
int main() {
    int n = 0, bad = 0;
    auto check = [&](const char* what, bool ok) { n++; if (!ok) { bad++; printf("FAIL %s\n", what); } };
    auto J = [](const char* s) { return nlohmann::json::parse(s); };
    auto in = [](const HoverColors& h, uint64_t id) { auto* s = h.slot(id); return s ? *s : std::string("-"); };
    HoverColors h;
    auto a = J(R"({"t":"div","c":[{"t":"div","click":5,"hbg":255,"c":[{"t":"text","s":"Copy"}]},{"t":"div","click":6,"c":[]},{"t":"div","c":[{"t":"div","click":7,"hbg":1}]}]})");
    h.set_slot("modal:1", &a);
    check("a button", in(h, 5) == "modal:1");
    check("a click with no hover colour", in(h, 6) == "-");
    check("nested", in(h, 7) == "modal:1");
    check("unknown id", in(h, 99) == "-");
    auto b = J(R"({"t":"div","click":9,"hbg":1})");
    h.set_slot("message:3", &b);
    check("another slot, on its root", in(h, 9) == "message:3" && in(h, 5) == "modal:1");
    auto c = J(R"({"t":"div","c":[{"t":"div","click":7,"hbg":1}]})");
    h.set_slot("modal:1", &c);
    check("a new description replaces the slot's old ids", in(h, 5) == "-" && in(h, 7) == "modal:1");
    h.set_slot("modal:1", nullptr);
    check("a removed slot", in(h, 7) == "-" && in(h, 9) == "message:3");
    auto odd = J(R"({"c":[3,null,"x",{"hbg":1},{"hbg":1,"click":"no"},{"hbg":1,"click":-2}],"click":null,"hbg":1})");
    h.set_slot("odd", &odd);
    check("odd descriptions", in(h, 0) == "-");
    nlohmann::json deep = J(R"({"click":42,"hbg":1})");
    for (int i = 0; i < 2000; i++) { nlohmann::json p; p["c"] = nlohmann::json::array({std::move(deep)}); deep = std::move(p); }
    h.set_slot("deep", &deep);
    check("a very deep tree stops", in(h, 42) == "-");
    printf("%d checks, %d failed\n", n, bad);
    return bad ? 1 : 0;
}
