"""Copy an individual remote file through the active Herdr Core connection."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time


# hc exec cuts stdout at 8 MiB, even on a successful exit. Leave room for metadata.
CHUNK = 7 * 1024 * 1024
READ = """
import os, stat, sys
path, start, count = sys.argv[1:]
def identity():
    s = os.fstat(fd)
    if not stat.S_ISREG(s.st_mode):
        sys.exit("Only regular files can be downloaded")
    return (s.st_size, s.st_dev, s.st_ino, s.st_mtime_ns, s.st_ctime_ns)
fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
before = identity()
data = os.pread(fd, int(count), int(start))
if identity() != before:
    sys.exit("File changed during download. Try again.")
print(*before, flush=True)
sys.stdout.buffer.write(data)
"""


def core_binary():
    # Herdr prepends the active core directory to PATH. Some installations lack hc.
    windows = os.name == "nt"
    names = ("herdr-core.exe", "hc.exe") if windows else ("herdr-core", "hc")
    for name in names:
        found = shutil.which(name)
        if found and Path(found).is_absolute():
            return Path(found)
    if windows:
        local = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData/Local")
        directory = local / "Programs/herdr-core"
    else:
        directory = Path.home() / ".local/bin"
    for name in names:
        if (directory / name).is_file():
            return directory / name
    raise RuntimeError("Herdr Core not found. Add herdr-core to PATH and restart Herdr.")


def windows_downloads():
    # FOLDERID_Downloads follows redirection to another drive or user folder.
    import ctypes
    import uuid
    guid = uuid.UUID("374DE290-123F-4565-9164-39C4925E467B").bytes_le
    path = ctypes.c_wchar_p()
    status = ctypes.windll.shell32.SHGetKnownFolderPath(guid, 0, None, ctypes.byref(path))
    try:
        if status != 0 or not path.value:
            raise OSError("Cannot locate Downloads. Alt-click to choose a folder.")
        return Path(path.value)
    finally:
        ctypes.windll.ole32.CoTaskMemFree(path)


def downloads_folder():
    if os.name == "nt":
        return windows_downloads()
    if sys.platform.startswith("linux") and shutil.which("xdg-user-dir"):
        result = subprocess.run(["xdg-user-dir", "DOWNLOAD"], capture_output=True,
                                text=True, timeout=5)
        value = result.stdout.rstrip("\r\n")
        if result.returncode == 0 and Path(value).is_absolute() and Path(value) != Path.home():
            return Path(value)
    return Path.home() / "Downloads"


def windows_name(name):
    # A Linux basename may include Windows separators, drive syntax or device names.
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).rstrip(" .") or "_"
    if re.fullmatch(r"CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³]",
                    name.split(".", 1)[0].rstrip(), flags=re.IGNORECASE):
        name = "_" + name
    return name


def transfer(machine, source, output):
    core = core_binary()
    deadline = time.monotonic() + 570
    offset = 0
    original = None
    while True:
        result = subprocess.run(
            [core, "exec", "--on", machine, "--", "python3", "-I", "-c",
             READ, source, str(offset), str(CHUNK)],
            capture_output=True, timeout=max(1, deadline - time.monotonic()),
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if result.returncode:
            lines = result.stderr.decode(errors="replace").strip().splitlines()
            raise RuntimeError(lines[-1] if lines else "Remote read failed")
        header, separator, data = result.stdout.partition(b"\n")
        if not separator or len(header.split()) != 5:
            raise RuntimeError("Invalid response from Herdr Core")
        if original is None:
            original = header
        if original != header:
            raise RuntimeError("File changed during download. Try again.")
        size = int(header.split(b" ", 1)[0])
        if len(data) != min(CHUNK, size - offset):
            raise RuntimeError("Incomplete download. Try again.")
        output.write(data)
        offset += len(data)
        if offset == size:
            return


def download(machine, source, folder=None):
    name = source.rsplit("/", 1)[-1]
    if not machine or not source.startswith("/") or name in ("", ".", ".."):
        raise ValueError("Invalid remote file")
    if os.name == "nt":
        name = windows_name(name)
    if folder is None:
        folder = downloads_folder()
        folder.mkdir(parents=True, exist_ok=True)
    if not folder.is_absolute():
        raise ValueError("Choose an absolute destination folder")
    # Windows cannot rename an open temporary file. Close it before publishing.
    with tempfile.TemporaryDirectory(dir=folder, prefix=".herdr-") as work:
        with tempfile.NamedTemporaryFile(dir=work, delete=False) as output:
            tmp = Path(output.name)
            transfer(machine, source, output)
        original = Path(name)
        for number in range(10000):
            suffix = f" ({number})" if number else ""
            path = folder / (original.stem + suffix + original.suffix)
            try:
                # Both operations fail if the destination already exists.
                if os.name == "nt":
                    os.rename(tmp, path)
                else:
                    os.link(tmp, path)
                return path
            except FileExistsError:
                continue
        raise RuntimeError("Too many files with the same name")


if __name__ == "__main__":
    try:
        folder = Path(sys.argv[3]) if len(sys.argv) > 3 else None
        saved = download(sys.argv[1], sys.argv[2], folder)
        print(json.dumps({"folder": saved.parent.name or str(saved.parent), "name": saved.name}))
    except subprocess.TimeoutExpired:
        sys.exit("Download timed out")
    except (OSError, ValueError, RuntimeError) as error:
        sys.exit(str(error))
