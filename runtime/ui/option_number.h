// Decimal number fields in the settings page and the Windows settings window.
#pragma once
#include <cmath>
#include <locale>
#include <optional>
#include <sstream>
#include <string>

// Accept a decimal comma as well as a point, but never a grouping separator.
// Read the whole field. A partial edit, such as a lone minus, is not a new value.
template<typename Char>
bool read_option_number(const std::basic_string<Char>& input, std::optional<double> minimum,
                        std::optional<double> maximum, double& value) {
    size_t first = 0, last = input.size();
    while (first < last && (input[first] == ' ' || input[first] == '\t')) ++first;
    while (first < last && (input[last - 1] == ' ' || input[last - 1] == '\t')) --last;
    if (first == last) return false;
    bool exponent = false, nonzero = false;
    std::string decimal;
    for (size_t i = first; i < last; ++i) {
        Char c = input[i];
        if (c >= '0' && c <= '9') {
            if (!exponent && c != '0') nonzero = true;
        } else if (c == 'e' || c == 'E') exponent = true;
        else if (c != '+' && c != '-' && c != '.' && c != ',') return false;
        decimal += c == ',' ? '.' : static_cast<char>(c);
    }
    // A classic stream works on macOS too, including systems without floating-point from_chars.
    std::istringstream in(decimal);
    in.imbue(std::locale::classic());
    double parsed;
    if (!(in >> parsed) || !in.eof() || !std::isfinite(parsed) || (parsed == 0 && nonzero)) return false;
    if ((minimum && parsed < *minimum) || (maximum && parsed > *maximum)) return false;
    value = parsed;
    return true;
}

// What a field says under a number it doesn't take: "Enter a number between 0 and 100.5". The numbers as settings.json has them.
inline std::string option_number_hint(std::optional<double> minimum, std::optional<double> maximum) {
    const auto text = [](double d) {
        std::ostringstream out;
        out.imbue(std::locale::classic());
        out.precision(15);
        out << d;
        return out.str();
    };
    std::string hint = "Enter a number";
    if (minimum && maximum) hint += " between " + text(*minimum) + " and " + text(*maximum);
    else if (minimum) hint += " of " + text(*minimum) + " or more";
    else if (maximum) hint += " of " + text(*maximum) + " or less";
    return hint;
}
