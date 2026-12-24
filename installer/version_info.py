"""The version details Windows shows for a program (Properties, Details; Task Manager; SmartScreen): one set of
fields for Cinder.exe and CinderInstaller.exe, in the two formats the build needs."""
import re

WEBSITE = "https://cinder.inimi.dev"
PROGRAMS = {
    "Cinder.exe": ("Cinder for Discord", "Starts Discord's desktop app with Cinder, which loads its plugins into it"),
    "CinderInstaller.exe": ("Cinder installer", "Installs, repairs and removes Cinder for the current user"),
}


def numbers(version):
    """1.2.3+abc as Windows has it: (1, 2, 3, 0)."""
    m = re.match(r"(\d+)\.(\d+)\.(\d+)(?=$|[+-])", version)
    if not m or any(int(n) > 0xFFFF for n in m.groups()):
        raise ValueError(f"not a version for a program's details: {version!r}")
    return (*map(int, m.groups()), 0)


def fields(program, version):
    description, comments = PROGRAMS[program]
    return {"Comments": f"{comments}. {WEBSITE}", "CompanyName": "Cinder", "FileDescription": description,
            "FileVersion": version, "InternalName": program.removesuffix(".exe"),
            "LegalCopyright": "Cinder and its contributors, GPL-3.0-or-later", "OriginalFilename": program,
            "ProductName": "Cinder", "ProductVersion": version}


def resource(program, version):
    """A VERSIONINFO for the resource compiler."""
    v = ",".join(map(str, numbers(version)))
    values = "".join(f'      VALUE "{k}", "{t}"\n' for k, t in fields(program, version).items())
    return (f"1 VERSIONINFO\nFILEVERSION {v}\nPRODUCTVERSION {v}\nFILEFLAGSMASK 0x3fL\nFILEFLAGS 0x0L\nFILEOS 0x40004L\nFILETYPE 0x1L\n"
            'BEGIN\n  BLOCK "StringFileInfo"\n  BEGIN\n    BLOCK "040904B0"\n    BEGIN\n' + values +
            '    END\n  END\n  BLOCK "VarFileInfo"\n  BEGIN\n    VALUE "Translation", 0x409, 1200\n  END\nEND\n')


def pyinstaller(program, version):
    """The same as a file for PyInstaller's --version-file."""
    v = numbers(version)
    values = ", ".join(f"StringStruct({k!r}, {t!r})" for k, t in fields(program, version).items())
    return (f"VSVersionInfo(ffi=FixedFileInfo(filevers={v}, prodvers={v}, mask=0x3f, flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0, 0)),\n"
            f"  kids=[StringFileInfo([StringTable('040904B0', [{values}])]), VarFileInfo([VarStruct('Translation', [0x409, 1200])])])\n")
