"""One-shot operations for Herdr. The Files view owns the active edit sessions."""
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from zipfile import BadZipFile

# The mod runs Python in isolated mode, without the working directory on sys.path.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from download import CHUNK, core_binary, download
from preview import preview

OFFICE = {".xlsx", ".docx", ".xls", ".doc", ".ods", ".odt", ".pptx", ".ppt", ".odp"}
# Build the replacement beside the destination so interrupted transfers never
# expose a partial document. No remote version check: the latest save wins.
WRITE = """
import os, stat, sys
source, token, offset, total = sys.argv[1:]
dest = os.path.realpath(source)
tmp = os.path.join(os.path.dirname(dest), '.herdr-' + token)
offset, total = int(offset), int(total)
if offset < 0:
    if os.path.exists(tmp): os.unlink(tmp)
    sys.exit(0)
s = os.stat(dest)
if not stat.S_ISREG(s.st_mode) or not os.access(dest, os.W_OK):
    sys.exit('Target must be a writable regular file')
data = sys.stdin.buffer.read()
flags = os.O_WRONLY | os.O_NOFOLLOW
if offset == 0: flags |= os.O_CREAT | os.O_EXCL
with os.fdopen(os.open(tmp, flags, 0o600), 'wb') as out:
    if os.fstat(out.fileno()).st_size != offset:
        sys.exit('Incomplete upload')
    out.seek(offset)
    out.write(data)
    if offset + len(data) == total:
        out.flush()
        os.fchmod(out.fileno(), s.st_mode & 0o777)
        os.fsync(out.fileno())
if offset + len(data) == total:
    os.replace(tmp, dest)
print(offset + len(data))
"""


def upload(machine, source, stream, size):
    core = core_binary()
    token = uuid.uuid4().hex
    end = time.monotonic() + 560

    def send(offset, data):
        result = subprocess.run(
            [core, "exec", "-i", "--on", machine, "--", "python3", "-I", "-c",
             WRITE, source, token, str(offset), str(size)],
            input=data, capture_output=True, timeout=max(1, end - time.monotonic()),
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if result.returncode:
            error = result.stderr.decode(errors="replace").strip()
            raise RuntimeError(error.splitlines()[-1] if error else "Upload failed")
        if offset >= 0 and result.stdout.strip() != str(offset + len(data)).encode():
            raise RuntimeError("Upload not confirmed")

    offset = 0
    try:
        while True:
            data = stream.read(min(CHUNK, size - offset))
            if not data and offset != size:
                raise RuntimeError("Local file changed while saving")
            send(offset, data)
            offset += len(data)
            if offset == size:
                return
    except Exception:
        try:
            send(-1, b"")
        except Exception:
            pass
        raise


def work_file(path):
    path = Path(path)
    if (path.parent.parent.resolve() != Path(tempfile.gettempdir()).resolve()
            or not path.parent.name.startswith("herdr-edit-")
            or path.parent.is_symlink() or path.is_symlink()):
        raise ValueError("Invalid editing workspace")
    return path


def discard(path):
    path = work_file(path)
    path.unlink(missing_ok=True)
    try:
        path.parent.rmdir()  # Never remove other files an editor may have created.
    except OSError:
        pass


def fingerprint(stream):
    digest = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(block)
    return digest.hexdigest()


def open_office(path):
    if path.suffix.lower() not in OFFICE:
        raise ValueError("Unsupported document type")
    if os.name == "nt":
        os.startfile(str(path))
    else:
        opener = "/usr/bin/open" if sys.platform == "darwin" else "xdg-open"
        process = subprocess.Popen([opener, str(path)], stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                   start_new_session=True)
        try:
            if process.wait(timeout=2):
                raise RuntimeError("Set a default office application for " + path.suffix)
        except subprocess.TimeoutExpired:
            # Some xdg-open implementations stay running until the editor exits.
            pass


def run(action, machine, source, *args):
    if not machine or not source.startswith("/"):
        raise ValueError("Select a remote file")
    if action == "preview":
        with tempfile.TemporaryDirectory() as folder:
            return preview(download(machine, source, Path(folder)))
    if action == "stage":
        return {"path": str(Path(tempfile.mkdtemp(prefix="herdr-edit-")) / "text")}
    if action == "open":
        folder = Path(tempfile.mkdtemp(prefix="herdr-edit-"))
        path = None
        try:
            path = download(machine, source, folder)
            with path.open("rb") as stream:
                digest = fingerprint(stream)
            open_office(path)
            return {"path": str(path), "dir": str(folder), "digest": digest}
        except Exception:
            if path is not None:
                discard(path)
            else:
                folder.rmdir()
            raise
    path = work_file(args[0])
    if action == "local-preview":
        return preview(path)
    if action == "discard":
        discard(path)
        return {}
    if action != "sync":
        raise ValueError("Unknown operation")
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError("Expected a regular file")
    # Snapshot one save so the office suite can replace the file again mid-upload.
    with tempfile.TemporaryFile() as snapshot:
        with path.open("rb") as src:
            before = os.fstat(src.fileno())
            digest = fingerprint(src)
            if len(args) > 1 and digest == args[1]:
                return {"digest": digest, "changed": False}
            src.seek(0)
            for block in iter(lambda: src.read(1024 * 1024), b""):
                snapshot.write(block)
            if os.fstat(src.fileno()).st_mtime_ns != before.st_mtime_ns:
                raise RuntimeError("File still being saved. Retry when ready.")
        size = snapshot.tell()
        if path.suffix.lower() in OFFICE and not size:
            raise RuntimeError("Office file is empty. Retry when ready.")
        snapshot.seek(0)
        upload(machine, source, snapshot, size)
    return {"digest": digest, "changed": True}


if __name__ == "__main__":
    try:
        print(json.dumps(run(*sys.argv[1:]), ensure_ascii=False))
    except subprocess.TimeoutExpired:
        sys.exit("Transfer timed out")
    except (OSError, RuntimeError, ValueError, BadZipFile, KeyError) as error:
        sys.exit(str(error))
