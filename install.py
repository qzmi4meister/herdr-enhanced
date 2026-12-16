"""Install only the files owned by Herdr Enhanced into a local Herdr profile."""
import argparse
import os
from pathlib import Path
import shutil
import tempfile

ROOT = Path(__file__).resolve().parent
MOD = Path("mods/files-download")
FILES = [
    *(MOD / name for name in (
        "chevron-down.svg", "chevron-right.svg", "file.svg", "folder.svg",
        "download.svg", "download.py", "main.js", "mod.json",
    )),
    Path("themes/iterm2-default.json"),
    Path("layouts/main-download.json"),
]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    default = os.environ.get("HERDR_APP_HOME") or Path.home() / ".config/herdr-app"
    parser.add_argument("--home", type=Path, default=default, help="Herdr profile directory")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="Report differences without writing")
    mode.add_argument("--update", action="store_true", help="Back up and replace changed files")
    args = parser.parse_args()
    home = args.home.expanduser().resolve()
    if not (home / "layouts/main.json").is_file() or home == ROOT:
        parser.error("Choose an initialized Herdr profile with --home")
    changed = []
    for rel in FILES:
        target = home / rel
        if target.is_symlink() or home not in target.resolve().parents:
            parser.error(f"Refusing a linked destination outside the profile or a linked file: {rel}")
        if not target.is_file() or target.read_bytes() != (ROOT / rel).read_bytes():
            print(f"{'Changed' if target.exists() else 'Missing'}  {rel}")
            changed.append(rel)
    if not changed:
        print(f"All {len(FILES)} files match {home}")
        return 0
    if args.check:
        return 1
    existing = [rel for rel in changed if (home / rel).exists()]
    if existing:
        if not args.update:
            parser.error("Existing files differ. Review them before using --update.")
        backup = Path(tempfile.mkdtemp(prefix="herdr-enhanced-backup-", dir=home.parent))
        print(f"Backup: {backup}")
        for rel in existing:
            (backup / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(home / rel, backup / rel)
    for rel in changed:
        target = home / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=target.parent, prefix=".install-") as tmp:
            staged = Path(tmp) / rel.name
            shutil.copyfile(ROOT / rel, staged)
            staged.replace(target)
    print(f"Installed {len(changed)} files in {home}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
