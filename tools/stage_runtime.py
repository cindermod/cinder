"""Stage an operator-built runtime under CINDER_RUNTIME_DIR for a map build."""
import argparse
import os
from pathlib import Path
import tempfile

import patchmap
import mapruntime


def stage(platform, arch, source):
    name = mapruntime.runtime_name(platform, arch)
    if source.name != name:
        raise ValueError(f"expected a {name} artifact")
    with source.open("rb") as f:
        data = f.read(mapruntime.MAX_RUNTIME + 1)
    payload = mapruntime.package(platform, arch, data)
    dest = patchmap.runtime_path(platform, arch)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as f:
        tmp = Path(f.name)
        f.write(data)
    try:
        os.replace(tmp, dest)
    finally:
        tmp.unlink(missing_ok=True)
    return dest, payload["sha256"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=mapruntime.NAMES)
    parser.add_argument("arch", choices=("x64", "arm64"))
    parser.add_argument("library", type=Path)
    args = parser.parse_args()
    try:
        output, digest = stage(args.platform, args.arch, args.library)
    except (OSError, ValueError) as e:
        parser.error(str(e))
    print(f"{digest}  {output}")
