import sys, pefile
p = pefile.PE(sys.argv[1], fast_load=True)
p.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY[k] for k in ("IMAGE_DIRECTORY_ENTRY_IMPORT","IMAGE_DIRECTORY_ENTRY_EXPORT","IMAGE_DIRECTORY_ENTRY_DEBUG","IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT","IMAGE_DIRECTORY_ENTRY_TLS","IMAGE_DIRECTORY_ENTRY_SECURITY")])
print("machine", hex(p.FILE_HEADER.Machine), "imagebase", hex(p.OPTIONAL_HEADER.ImageBase), "dllchars", hex(p.OPTIONAL_HEADER.DllCharacteristics))
for s in p.sections: print("sec", s.Name.rstrip(b"\0").decode(), hex(s.VirtualAddress), s.Misc_VirtualSize, s.SizeOfRawData)
sec = p.OPTIONAL_HEADER.DATA_DIRECTORY[4]; print("authenticode bytes", sec.Size)
for d in getattr(p, "DIRECTORY_ENTRY_DEBUG", []):
    e = d.entry
    if e is not None and hasattr(e, "PdbFileName"): print("pdb", e.PdbFileName)
def imps(lst, tag):
    for e in lst:
        names = [i.name.decode() if i.name else f"#{i.ordinal}" for i in e.imports]
        print(tag, e.dll.decode(), len(names), ",".join(names[:12]) + (" ..." if len(names) > 12 else ""))
imps(getattr(p, "DIRECTORY_ENTRY_IMPORT", []), "IMP")
imps(getattr(p, "DIRECTORY_ENTRY_DELAY_IMPORT", []), "DELAY")
ex = getattr(p, "DIRECTORY_ENTRY_EXPORT", None)
if ex: print("exports", len(ex.symbols), [s.name for s in ex.symbols[:30]])
