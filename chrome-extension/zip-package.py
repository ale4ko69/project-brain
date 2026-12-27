"""Deterministic, uncompressed ZIP of an explicitly approved unpacked build."""
import os
import re
import stat
import sys
from pathlib import Path, PurePosixPath
from zipfile import ZipFile, ZipInfo, ZIP_STORED


def safe_name(name):
    return (bool(re.fullmatch(r"[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*", name))
            and all(part not in (".", "..") for part in name.split("/"))
            and PurePosixPath(name).as_posix() == name)


def payload(root, expected):
    if not expected or len(expected) > 32 or any(not safe_name(n) for n in expected):
        raise ValueError("invalid archive file list")
    if len({n.lower() for n in expected}) != len(expected):
        raise ValueError("duplicate archive member")
    actual = []
    for directory, dirs, names in os.walk(root, followlinks=False):
        for name in dirs + names:
            if (Path(directory) / name).is_symlink():
                raise ValueError("symlink in staging directory")
        for name in names:
            source = Path(directory) / name
            if not stat.S_ISREG(source.lstat().st_mode) or source.stat().st_size > 1024 * 1024:
                raise ValueError("invalid staged file")
            actual.append(source.relative_to(root).as_posix())
    if sorted(actual) != sorted(expected):
        raise ValueError("unexpected staged file list")
    return [(name, (root / name).read_bytes()) for name in sorted(expected)]


def create_zip(root, output, expected):
    if root.is_symlink() or not root.is_dir():
        raise ValueError("invalid staging directory")
    members = payload(root, expected)
    with ZipFile(output, "x", compression=ZIP_STORED, allowZip64=False) as archive:
        for name, data in members:
            info = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            info.compress_type = ZIP_STORED
            archive.writestr(info, data)
    # Verify exact ordered contents and CRCs before delivering to caller.
    with ZipFile(output, "r") as archive:
        if archive.namelist() != [name for name, _ in members] or archive.testzip() is not None:
            raise ValueError("archive verification failed")
        for name, data in members:
            if archive.read(name) != data:
                raise ValueError("archive content mismatch")


if __name__ == "__main__":
    try:
        if len(sys.argv) < 4:
            raise ValueError("explicit staging, archive, and members required")
        create_zip(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3:])
    except Exception:
        print("ZIP packaging or verification failed", file=sys.stderr)
        sys.exit(1)
