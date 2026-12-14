import re, sys
data = open(sys.argv[1], "rb").read()
with open(sys.argv[2], "w", encoding="utf-8", errors="replace") as out:
    for m in re.finditer(rb"[\x20-\x7e]{6,}", data):
        out.write(f"{m.start():x}\t{m.group().decode('ascii')}\n")
