// What stays of a file's name when a plugin hides it: its ending, and only when that says what kind of file it is.
// Everything else after the last dot is part of the name ("2026-12-22 J.Smith", "Contract v1.2 Anna Svensson"), so an
// ending counts only if it is in this list. A file that loses an unusual ending can still be renamed by whoever gets it;
// a name that got out can't be taken back. The parts of a split archive keep their numbers, or nobody could open it.
// Not in the list, because people are called that: ada, art, au, dex, love, ma, mat, max, pat, ram, so. Some that are in
// it are names too (swift, key, one, dart, ai, go): many send such files, and few names end like that.
// The desktop and both of Discord's phone clients use this one (plugins/anonymiseFileNames, host/react-native/lib).
const TYPES = new Set((
    // pictures
    "png apng jpg jpeg jpe jfif gif webp avif heic heif hif bmp dib tif tiff ico icns svg svgz psd psb xcf kra ora ai eps raw dng cr2 cr3 nef arw orf rw2 raf tga dds exr hdr jxl jp2 qoi ase aseprite pcx ppm pgm pbm sketch fig xd afphoto afdesign clip sai procreate " +
    // videos
    "mp4 m4v mov qt webm mkv avi wmv flv f4v mpg mpeg mpe m2v m2ts mts 3gp 3g2 ogv vob gifv prproj aep veg mogrt mxf rm rmvb asf divx dv m2p mks braw r3d " +
    // sound
    "mp3 m4a m4b m4r aac ogg oga opus wav wave flac wma aif aiff aifc alac amr mid midi weba caf ape mka flp als logicx mod xm it s3m sf2 sfz vst vst3 ac3 eac3 dts tta mpa mp2 m4p aax spx gsm dsf dff ra snd " +
    // subtitles, playlists
    "srt vtt ass ssa sub idx sup sbv ttml dfxp lrc m3u m3u8 pls xspf cue " +
    // documents
    "pdf doc docx docm dot dotx odt ott rtf txt text md markdown mdx tex latex bib rst adoc org log pages epub mobi azw azw3 fb2 djvu djv cbz cbr ps xps oxps wpd wps " +
    "xls xlsx xlsm xlsb xlt xltx ods ots csv tsv numbers ppt pptx pptm pps ppsx pot potx odp otp key vsd vsdx pub one msg eml ics vcf mpp accdb mdb odg odf pst ost oft mbox mht mhtml chm hwp hwpx xlam ppam indd idml qxp afpub sxw sxc abw rtfd " +
    // data and settings
    "json json5 jsonc jsonl ndjson geojson xml xsd xsl xslt yaml yml toml ini cfg conf config env properties plist reg db sqlite sqlite3 db3 sql parquet avro proto graphql gql lock diff patch ipynb har pcap pcapng bin dat dmp hex dbf dta sas7bdat rds rdata npy npz h5 hdf5 pt pth onnx safetensors gguf ckpt pkl arrow orc dcm nii fits ofx qif ged srl resx " +
    // code
    "js mjs cjs jsx ts mts cts tsx vue svelte astro html htm xhtml css scss sass less php phtml py pyw pyi pyc pyd rb erb java kt kts scala groovy gradle c h cc cpp cxx hpp hxx hh ino cs csproj sln fs fsx vb vbs swift m mm go mod rs zig nim lua luau pl pm r rmd jl hs lhs elm ex exs erl clj cljs lisp el dart asm s sh bash zsh fish bat cmd ps1 psm1 psd1 ahk au3 cmake mk make dockerfile tf wasm wat glsl vert frag hlsl shader cg map vcxproj gd tscn tres godot rbxl rbxlx rbxm rbxmx " +
    // packed, disks, programs
    "zip zipx rar 7z tar gz tgz bz bz2 tbz tbz2 xz txz zst tzst lz lz4 lzma br cab arj lha lzh ova ovf wim esd swm gho ccd nrg mdf mds cdi gdi iso img dmg vhd vhdx vmdk qcow2 torrent " +
    "exe msi msix appx com scr dll sys dylib a o lib app pkg deb rpm appimage flatpak snap apk aab apks xapk ipa jar war ear crx xpi vsix nupkg whl egg gem deskthemepack lnk url webloc desktop service ocx drv cpl msu msp xap appinstaller apkm aar ipsw kext " +
    // fonts
    "ttf otf ttc woff woff2 eot fnt fon " +
    // 3D, printing, engineering, maps
    "obj mtl fbx stl 3mf gltf glb dae ply blend blend1 3ds c4d mb usd usda usdc usdz step stp iges igs dwg dxf skp f3d scad gcode vrm pmx vmd gpx kml kmz shp osm rvt rfa rte ifc nwd ipt iam idw sldprt sldasm slddrw catpart catproduct par psm dgn 3dm skb lwo amf ctb lys gco bgcode dem laz e57 mxd qgz " +
    // games
    "unitypackage unity prefab asset pak pk3 wad bsp vmf vpk vmt vtf mcaddon mcworld mcpack mctemplate mcfunction mcmeta mrpack litematic schem schematic nbt sav save rpf osu osz osk osr nes sfc smc gb gbc gba nds cia nsp xci n64 z64 rom chd cso ips bps ups dem replay mca mcr nbs sb3 sb2 rvz wbfs wux gcm gcz cci cxi nro d64 tap tzx psarc pup " +
    // keys, signatures
    "pem crt cer der csr p12 pfx asc sig gpg pgp sha1 sha256 md5 sfv par2 kdbx kdb jks keystore ovpn rdp mobileconfig mobileprovision " +
    // left over from something
    "bak old orig tmp part crdownload download swp"
).split(" "));
// These come in front of another one: archive.tar.gz, backup.sql.gz.
const PACKED = new Set("gz bz bz2 xz zst lz lz4 lzma br z".split(" "));

// One part of a split archive: backup.zip.001, backup.r00, backup.z01. A number is no part of anybody's name.
const NUMBERED = /^(?:\d{2,3}|[rsz]\d{2})$/;
// And what stands in front of the ending there: backup.part1.rar, backup.vol03+04.par2.
const PART = /\.(?:part\d{1,4}|vol\d{1,5}\+\d{1,5})$/i;

// The ending of a file's name with its dot, as it is written there, or "". A name that begins with its only dot
// (".anna") is all name.
export function endingOf(name) {
    const m = /\.([a-z0-9]{1,16})$/i.exec(name);
    if (!m || !m.index) return "";
    const last = m[1].toLowerCase(), before = name.slice(0, m.index), numbered = NUMBERED.test(last), part = PART.exec(before);
    if (!TYPES.has(last) && !PACKED.has(last) && !numbered) return "";
    if (part && part.index) return part[0] + m[0];
    return (numbered || PACKED.has(last) ? endingOf(before) : "") + m[0];
}
