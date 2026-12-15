// Cinder: one of Phoenix's own icons ("icons/<name>.svg", e.g. "Screen", "MobilePhone", "GlobeEarth")
// where a plugin returns text (member list decorators, message decorations).
//   <PhoenixIcon name="Screen" color="#23a55a" size={16} />
// color: "#rrggbb" or "rgb(...)"; leave it out for the text's colour. size in px (default: fits the line).
// Plain <svg> elements work the same way (Vencord's own icons): see textOf in cinder.js.
const C = globalThis.__cinder;
export function PhoenixIcon(props) { return C.h("phoenix-icon", props); }
