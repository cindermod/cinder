// import ... from "util" in a plugin of the user's: what of Node's Cinder has (core/user_plugins.h kNodeHere).
const custom = Symbol.for("nodejs.util.promisify.custom");
/** A function that ends with a callback (error, value), as one that gives a promise. */
export function promisify(fn) {
    if (typeof fn !== "function") throw new TypeError('The "original" argument must be of type function');
    if (typeof fn[custom] === "function") return fn[custom];
    return function (...args) {
        return new Promise((done, no) => { fn.call(this, ...args, (error, value) => { if (error) no(error); else done(value); }); });
    };
}
promisify.custom = custom;
export default { promisify };
