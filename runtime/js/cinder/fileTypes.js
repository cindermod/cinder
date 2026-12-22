// What stays of a file's name when a plugin hides it: its ending, and only when that says what kind of file it is.
// Everything else after the last dot is part of the name ("2026-12-22 J.Smith", "Contract v1.2 Anna Svensson"), so an
// ending counts only if it is in this list, or if the file's own type says the same. A file that loses an unusual
// ending can still be renamed by whoever gets it; a name that got out can't be taken back.
// Not in the list, because people are called that: ada, art, ma, max, pat, so. (ai and go are, as many send such files.)
// The desktop and both of Discord's phone clients use this one (plugins/anonymiseFileNames, host/react-native/lib).
const TYPES = new Set((
    // pictures
    "png apng jpg jpeg jpe jfif gif webp avif heic heif hif bmp dib tif tiff ico icns svg svgz psd psb xcf kra ora ai eps raw dng cr2 cr3 nef arw orf rw2 raf tga dds exr hdr jxl jp2 qoi ase aseprite pcx ppm pgm pbm sketch fig xd afphoto afdesign clip sai procreate " +
    // videos
    "mp4 m4v mov qt webm mkv avi wmv flv f4v mpg mpeg mpe m2v m2ts mts 3gp 3g2 ogv vob gifv prproj aep veg " +
    // sound
    "mp3 m4a m4b m4r aac ogg oga opus wav wave flac wma aif aiff aifc alac amr mid midi weba caf ape mka flp als logicx mod xm it s3m sf2 sfz vst vst3 " +
    // subtitles, playlists
    "srt vtt ass ssa sub lrc m3u m3u8 pls cue " +
    // documents
    "pdf doc docx docm dot dotx odt ott rtf txt text md markdown mdx tex latex bib rst adoc org log pages epub mobi azw azw3 fb2 djvu djv cbz cbr ps xps oxps wpd wps " +
    "xls xlsx xlsm xlsb xlt xltx ods ots csv tsv numbers ppt pptx pptm pps ppsx pot potx odp otp key vsd vsdx pub one msg eml ics vcf mpp accdb mdb odg odf " +
    // data and settings
    "json json5 jsonc jsonl ndjson geojson xml xsd xsl xslt yaml yml toml ini cfg conf config env properties plist reg db sqlite sqlite3 db3 sql parquet avro proto graphql gql lock diff patch ipynb har pcap pcapng bin dat dmp hex " +
    // code
    "js mjs cjs jsx ts mts cts tsx vue svelte astro html htm xhtml css scss sass less php phtml py pyw pyi pyc pyd rb erb java kt kts scala groovy gradle c h cc cpp cxx hpp hxx hh ino cs csproj sln fs fsx vb vbs swift m mm go mod rs zig nim lua luau pl pm r rmd jl hs lhs elm ex exs erl clj cljs lisp el dart asm s sh bash zsh fish bat cmd ps1 psm1 psd1 ahk au3 cmake mk make dockerfile tf wasm wat glsl vert frag hlsl shader cg map vcxproj gd tscn tres godot rbxl rbxlx rbxm rbxmx " +
    // packed, disks, programs
    "zip zipx rar 7z tar gz tgz bz bz2 tbz tbz2 xz txz zst tzst lz lz4 lzma br cab arj lha lzh iso img dmg vhd vhdx vmdk qcow2 torrent " +
    "exe msi msix appx com scr dll sys dylib a o lib app pkg deb rpm appimage flatpak snap apk aab apks xapk ipa jar war ear crx xpi vsix nupkg whl egg gem deskthemepack lnk url webloc desktop service " +
    // fonts
    "ttf otf ttc woff woff2 eot fnt fon " +
    // 3D, printing, engineering, maps
    "obj mtl fbx stl 3mf gltf glb dae ply blend blend1 3ds c4d mb usd usda usdc usdz step stp iges igs dwg dxf skp f3d scad gcode vrm pmx vmd gpx kml kmz shp osm " +
    // games
    "unitypackage unity prefab asset pak pk3 wad bsp vmf vpk vmt vtf mcaddon mcworld mcpack mctemplate mcfunction mcmeta mrpack litematic schem schematic nbt sav save rpf osu osz osk osr nes sfc smc gb gbc gba nds cia nsp xci n64 z64 rom chd cso ips bps ups dem replay " +
    // keys, signatures
    "pem crt cer der csr p12 pfx asc sig gpg pgp sha1 sha256 md5 sfv par2 " +
    // left over from something
    "bak old orig tmp part crdownload download swp"
).split(" "));
// These come in front of another one: archive.tar.gz, backup.sql.gz.
const PACKED = new Set("gz bz bz2 xz zst lz lz4 lzma br z".split(" "));

// The ending of a file's name with its dot, as it is written there, or "". type: the file's own type, if it is known
// ("image/x-icon"). A name that begins with its only dot (".anna") is all name.
export function endingOf(name, type) {
    const m = /\.([a-z0-9]{1,16})$/i.exec(name);
    if (!m || !m.index) return "";
    const last = m[1].toLowerCase(), says = typeof type === "string" ? type.toLowerCase().split(/[^a-z0-9]+/).slice(1) : [];
    if (!TYPES.has(last) && !PACKED.has(last) && !says.includes(last)) return "";
    if (PACKED.has(last)) {
        const before = endingOf(name.slice(0, m.index));
        if (before) return before + m[0];
    }
    return m[0];
}
