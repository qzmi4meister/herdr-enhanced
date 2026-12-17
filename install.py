"""Install Herdr Enhanced into the current profile without distributing a layout."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
MOD_NAME = "files-download"
FILES = [
    Path("mods") / MOD_NAME / name for name in (
        "chevron-down.svg", "chevron-right.svg", "file.svg", "folder.svg",
        "download.svg", "download.py", "preview.py", "documents.py", "documents.js", "main.js", "mod.json",
    )
]


def herdr(home, *args):
    cli = shutil.which("herdr-app")
    if not cli and os.name == "nt":
        local = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData/Local")
        cli = local / "Programs/herdr-app/herdr-app.exe"
    elif not cli:
        cli = Path.home() / ".local/bin/herdr-app"
    result = subprocess.run(
        [cli, *args], env=dict(os.environ, HERDR_APP_HOME=str(home)),
        capture_output=True, text=True, encoding="utf-8", timeout=15,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip() or "Herdr is not running")
    return json.loads(result.stdout)


def active_layout(home):
    try:
        return herdr(home, "status").get("layout"), None
    except subprocess.TimeoutExpired as error:
        raise RuntimeError(
            "Herdr did not respond within 15 seconds. Run 'herdr-app status' and retry."
        ) from error
    except (FileNotFoundError, RuntimeError) as error:
        saved = home / "shared.json"
        if saved.is_file():
            name = json.loads(saved.read_bytes()).get("layout")
            if name:
                print("Using last selected layout from shared.json")
                return name, error
        raise RuntimeError(f"Start Herdr and select a layout with a Files panel. Details: {error}") from error


def target_path(home, rel):
    target = home / rel
    if target.is_symlink() or home not in target.resolve().parents:
        raise ValueError(f"Unsafe destination: {rel}")
    if target.exists() and not target.is_file():
        raise ValueError(f"Expected a file at {rel}")
    return target


def panel_refs(node):
    """Only visit layout structure. Props and command arguments belong to other mods."""
    if isinstance(node, list):
        for item in node:
            yield from panel_refs(item)
    elif isinstance(node, dict):
        content = node.get("content")
        if isinstance(content, dict) and content.get("mod") in ("files", MOD_NAME):
            yield content
        for key in ("children", "floating", "header", "pane", "content"):
            yield from panel_refs(node.get(key))


def read_layout(home, name):
    if not isinstance(name, str) or not name or any(c in name for c in "/\\:"):
        raise ValueError("Invalid layout name")
    path = target_path(home, Path("layouts") / (name + ".json"))
    original = path.read_bytes()
    layout = json.loads(original)
    refs = list(panel_refs(layout))
    if not refs:
        raise ValueError(f"Layout '{name}' has no Files panel. Select a layout with Files first.")
    if all(ref["mod"] == MOD_NAME for ref in refs):
        return path, original, None
    for ref in refs:
        ref["mod"] = MOD_NAME
    return path, original, (json.dumps(layout, ensure_ascii=False, indent=2) + "\n").encode()


def write_file(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent, prefix=".install-") as tmp:
        staged = Path(tmp) / path.name
        staged.write_bytes(data)
        if path.exists():
            shutil.copymode(path, staged)
        staged.replace(path)


def install(home, check=False, update=False):
    if home == ROOT or not (home / "layouts").is_dir():
        raise ValueError("Choose an initialized Herdr profile with --home")
    name, status_error = active_layout(home)
    path, original, patched = read_layout(home, name)
    print(f"Layout: {name}")
    changed = {}
    for rel in FILES:
        target = target_path(home, rel)
        data = (ROOT / rel).read_bytes()
        if not target.exists() or target.read_bytes() != data:
            if check:
                print(f"{'Changed' if target.exists() else 'Missing'}  {rel}")
            changed[target] = data
    if patched is None and not changed:
        print("Files is connected and all mod files match")
        return 0
    if check:
        if patched is not None:
            print(f"Connect Files to {MOD_NAME}")
        return 1

    existing = [target for target in changed if target.exists()]
    if existing and not update:
        raise ValueError("Existing mod files differ. Review them before using --update.")
    clone_name = None
    if patched is not None:
        # Unknown profiles are treated as read-only, just like bundled layouts.
        manifest = home / "installed.json"
        bundled = json.loads(manifest.read_bytes()) if manifest.is_file() else {}
        known = {k[7:] for k in bundled if k.startswith("layout:")}
        if not known or name in known or name in ("main", "terminals", "win98"):
            if status_error is not None:
                raise RuntimeError(
                    f"Cannot duplicate layout '{name}' without a running Herdr window. "
                    f"Open Herdr with the profile at {home} and keep it open. "
                    "Run 'herdr-app status' in this terminal, then retry the installer. "
                    f"Details: {status_error}"
                ) from status_error
            clone_name = name + "-files"
            if (home / "layouts" / (clone_name + ".json")).exists():
                raise ValueError(f"Layout '{clone_name}' already exists. Select it in Herdr and retry.")
        existing.append(path)
    if existing:
        backup = Path(tempfile.mkdtemp(prefix="herdr-enhanced-backup-", dir=home.parent))
        print(f"Backup: {backup}")
        for src in existing:
            dst = backup / src.relative_to(home)
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)

    if clone_name:
        # Only the app can carry over saved panel sizes, theme choices and layout options.
        print(f"Duplicating {name} as {clone_name} in Herdr...", flush=True)
        herdr(home, "do", "layout.clone", json.dumps({"name": name, "as": clone_name}))
        print(f"Herdr created and selected {clone_name}")
        path, original, patched = read_layout(home, clone_name)

    for target, data in changed.items():
        write_file(target, data)
    if patched is not None:
        if path.read_bytes() != original:
            raise RuntimeError("Layout changed during installation. Run the installer again.")
        write_file(path, patched)
    print(f"Installed {MOD_NAME} for {path.stem}")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    default = os.environ.get("HERDR_APP_HOME") or config / "herdr-app"
    parser.add_argument("--home", type=Path, default=default, help="Herdr profile directory")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="Report differences without writing")
    mode.add_argument("--update", action="store_true", help="Back up and replace changed mod files")
    args = parser.parse_args()
    try:
        return install(args.home.expanduser().resolve(), args.check, args.update)
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        parser.error(str(error))


if __name__ == "__main__":
    raise SystemExit(main())
