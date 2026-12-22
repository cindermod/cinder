#include "core/plugins.h"
#include <string>

using json = nlohmann::json;

static json utf8_size(const json& args) {
    if (!args.is_array() || args.size() != 1 || !args[0].is_string())
        return nullptr;
    return args[0].get_ref<const std::string&>().size();
}

static NativeHelper bytes{"ByteCount", "utf8Size", utf8_size, true};
