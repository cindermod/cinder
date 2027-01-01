// What a user's plugin gets for `import ... from "fflate"`: fflate without its workers, which there are none of here. The
// functions with a callback do their work on the plugin's thread a moment later. The classes that are only there for workers
// (AsyncDeflate and so on) are left out.
import { compressSync, decompressSync, deflateSync, gunzipSync, gzipSync, inflateSync, unzipSync, unzlibSync, zipSync, zlibSync } from "fflate";
export {
    compressSync, decompressSync, deflateSync, gunzipSync, gzipSync, inflateSync, unzipSync, unzlibSync, zipSync, zlibSync,
    Compress, DecodeUTF8, Decompress, Deflate, EncodeUTF8, FlateErrorCode, Gunzip, Gzip, Inflate, strFromU8, strToU8,
    Unzip, UnzipInflate, UnzipPassThrough, Unzlib, Zip, ZipDeflate, ZipPassThrough, Zlib,
} from "fflate";

const later = sync => (data, options, callback) => {
    if (!callback) { callback = options; options = {}; }
    if (typeof callback !== "function") throw new TypeError("no callback");
    let stopped = false;
    setTimeout(() => {
        if (stopped) return;
        let done;
        try { done = sync(data, options); } catch (e) { callback(e, null); return; }
        callback(null, done);
    }, 0);
    return () => { stopped = true; };
};
export const compress = later(compressSync), decompress = later(decompressSync), deflate = later(deflateSync), gunzip = later(gunzipSync),
    gzip = later(gzipSync), inflate = later(inflateSync), unzip = later(unzipSync), unzlib = later(unzlibSync), zip = later(zipSync), zlib = later(zlibSync);
