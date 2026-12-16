"""Copy an individual remote file through the active Herdr Core connection."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

HC = Path.home() / ".local/bin/hc"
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


def transfer(machine, source, output):
    deadline = time.monotonic() + 570
    offset = 0
    original = None
    while True:
        result = subprocess.run(
            [HC, "exec", "--on", machine, "--", "python3", "-I", "-c",
             READ, source, str(offset), str(CHUNK)],
            capture_output=True, timeout=max(1, deadline - time.monotonic()))
        if result.returncode:
            lines = result.stderr.decode(errors="replace").strip().splitlines()
            raise RuntimeError(lines[-1] if lines else "Remote read failed")
        header, _, data = result.stdout.partition(b"\n")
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


def download(machine, source, folder):
    name = Path(source).name
    if not machine or not source.startswith("/") or name in ("", ".", ".."):
        raise ValueError("Invalid remote file")
    with tempfile.NamedTemporaryFile(dir=folder, prefix=".herdr-") as tmp:
        transfer(machine, source, tmp)
        tmp.flush()
        # Publish only a complete file. link() never replaces an existing entry.
        path = folder / name
        for number in range(1, 10001):
            try:
                os.link(tmp.name, path)
                return path
            except FileExistsError:
                path = folder / f"{Path(name).stem} ({number}){Path(name).suffix}"
        raise RuntimeError("Too many files with the same name")


if __name__ == "__main__":
    try:
        print(download(sys.argv[1], sys.argv[2], Path(sys.argv[3])))
    except subprocess.TimeoutExpired:
        sys.exit("Download timed out")
    except (OSError, ValueError, RuntimeError) as error:
        sys.exit(str(error))
