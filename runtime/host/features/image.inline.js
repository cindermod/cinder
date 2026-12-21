// iconMarker, imageMarker: a small picture inside a text. See lib/text.js for what a client gets.
// The client says ready when it can draw both; it gets nothing from here itself.
import { mark } from "./lib/text.js";

export default host => {
    const there = () => host.state() === "yes";
    return {
        native: {
            iconMarker: (path, svg, color, size, tip) => there() ? mark({ icon: { path: String(path ?? ""), svg: String(svg ?? ""), color: Number(color) || 0, size: Number(size) || 0, tip: String(tip ?? "") } }) : "",
            imageMarker: (url, width, height, radius) => there() && /^https:/.test(url) ? mark({ image: { url: String(url), width: Number(width) || 0, height: Number(height) || 0, radius: Number(radius) || 0 } }) : "",
        },
    };
};
