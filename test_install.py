import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import install


class ProfileTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve() / "My profile"
        self.layouts = self.home / "layouts"
        self.layouts.mkdir(parents=True)
        self.layout = self.layouts / "personal.json"
        self.original = {
            "id": "root", "type": "row", "background": "chrome",
            "children": [
                {"id": "files", "type": "block", "size": {"px": 421},
                 "content": {"mod": "files", "props": {"bare": True, "mod": "files"}}},
                {"id": "other", "type": "block", "content": {"mod": "other",
                 "props": {"content": {"mod": "files"}}}},
            ],
            "floating": [{"id": "float", "content": {"mod": "files"}}],
        }
        self.layout.write_text(json.dumps(self.original))
        (self.home / "installed.json").write_text('{"layout:main": {}}')
        (self.home / "shared.json").write_text('{"layout":"personal"}')
        (self.home / "settings.json").write_text('{"theme":"custom"}')
        mocked = patch("install.herdr", return_value={"layout": "personal"})
        self.cli = mocked.start()
        self.addCleanup(mocked.stop)

    def run_install(self, **args):
        with contextlib.redirect_stdout(io.StringIO()):
            return install.install(self.home, **args)

    def backups(self):
        return list(self.home.parent.glob("herdr-enhanced-backup-*"))

    def test_personal_layout_backup_and_idempotence(self):
        before = self.layout.read_bytes()
        self.assertEqual(self.run_install(check=True), 1)
        self.assertEqual(self.backups(), [])
        self.assertFalse((self.home / "mods").exists())
        self.assertEqual(self.run_install(), 0)
        self.assertEqual((self.backups()[0] / "layouts/personal.json").read_bytes(), before)
        self.original["terminal_menu"] = install.MENU_NAME
        self.original["children"][0]["content"]["mod"] = install.MOD_NAME
        self.original["floating"][0]["content"]["mod"] = install.MOD_NAME
        self.assertEqual(json.loads(self.layout.read_bytes()), self.original)
        self.assertEqual((self.home / "settings.json").read_text(), '{"theme":"custom"}')
        self.assertFalse((self.home / "themes").exists())
        self.assertEqual(self.run_install(), 0)
        self.assertEqual(self.run_install(check=True), 0)
        self.assertEqual(len(self.backups()), 1)
        self.assertTrue(all(call.args[1] == "status" for call in self.cli.call_args_list))

    def test_bundled_layout_cloned_via_herdr(self):
        stock = self.layouts / "main.json"
        stock.write_bytes(self.layout.read_bytes())
        def cli(home, *args):
            if args == ("status",):
                return {"layout": "main"}
            self.assertEqual(args[:2], ("do", "layout.clone"))
            self.assertEqual(json.loads(args[2]), {"name": "main", "as": "main-files"})
            cloned = dict(self.original, cloned_from={"name": "main"})
            (self.layouts / "main-files.json").write_text(json.dumps(cloned))
        self.cli.side_effect = cli
        self.assertEqual(self.run_install(), 0)
        clone = json.loads((self.layouts / "main-files.json").read_bytes())
        self.assertEqual(clone["cloned_from"]["name"], "main")
        self.assertEqual(clone["terminal_menu"], install.MENU_NAME)
        self.assertEqual(clone["children"][0]["content"]["mod"], install.MOD_NAME)
        self.assertEqual(stock.read_bytes(), self.layout.read_bytes())

    def test_no_files_panel(self):
        self.layout.write_text('{"type":"block","content":{"mod":"other"}}')
        before = self.layout.read_bytes()
        self.assertEqual(self.run_install(), 0)
        self.assertEqual(self.run_install(check=True), 0)
        manifest = json.loads((self.home / "mods/files-download/mod.json").read_bytes())
        entry = manifest["palette"][0]
        self.assertEqual(entry["command"], "mod.open")
        self.assertEqual(entry["args"]["name"], install.MOD_NAME)
        expected = dict(json.loads(before), terminal_menu=install.MENU_NAME)
        self.assertEqual(json.loads(self.layout.read_bytes()), expected)
        self.assertEqual((self.backups()[0] / "layouts/personal.json").read_bytes(), before)

    def test_existing_custom_menu_is_preserved(self):
        self.original["terminal_menu"] = "my-own-menu"
        self.layout.write_text(json.dumps(self.original))
        self.assertEqual(self.run_install(), 0)
        self.assertEqual(json.loads(self.layout.read_bytes())["terminal_menu"], "my-own-menu")
        self.assertEqual(self.run_install(check=True), 0)

    def test_install_menu_on_existing_files_layout(self):
        self.layout.write_text('{"terminal_menu":"menu","content":{"mod":"files-download"}}')
        self.assertEqual(self.run_install(), 0)
        self.assertEqual(json.loads(self.layout.read_bytes())["terminal_menu"], install.MENU_NAME)
        for rel in install.MENU_FILES:
            self.assertEqual((self.home / rel).read_bytes(), (install.ROOT / rel).read_bytes())
        self.assertEqual(self.run_install(check=True), 0)

    def test_palette_only_leaves_layout_and_window_alone(self):
        before = self.layout.read_bytes()
        self.assertEqual(self.run_install(palette_only=True), 0)
        self.assertEqual(self.run_install(palette_only=True, check=True), 0)
        self.cli.assert_not_called()
        self.assertFalse((self.home / "mods" / install.MENU_NAME).exists())
        self.assertEqual(self.layout.read_bytes(), before)
        self.assertFalse(self.backups())
        self.assertEqual(self.run_install(), 0)
        self.assertNotEqual(self.layout.read_bytes(), before)

    def test_update_only_touches_mod(self):
        self.run_install()
        before = self.layout.stat().st_mtime_ns
        rel = install.FILES[0]
        (self.home / rel).write_bytes(b"edited")
        with self.assertRaisesRegex(ValueError, "differ"):
            self.run_install()
        self.run_install(update=True)
        self.assertTrue(any((d / rel).is_file() and (d / rel).read_bytes() == b"edited"
                            for d in self.backups()))
        self.assertEqual(self.layout.stat().st_mtime_ns, before)
        self.assertEqual(self.run_install(check=True), 0)

    def test_saved_personal_layout_offline(self):
        self.cli.side_effect = FileNotFoundError()
        self.assertEqual(self.run_install(), 0)
        self.assertEqual(self.run_install(check=True), 0)

    @patch("install.time.sleep")
    @patch("install.subprocess.Popen")
    def test_autostart_uses_live_layout(self, launch, sleep):
        self.cli.side_effect = [RuntimeError("no Herdr window"), RuntimeError("no Herdr window"),
                                {"layout": "personal"}]
        launch.return_value.poll.return_value = None
        (self.home / "shared.json").write_text('{"layout":"stale"}')
        self.assertEqual(self.run_install(), 0)
        launch.assert_called_once()
        self.assertEqual(launch.call_args.kwargs["env"]["HERDR_APP_HOME"], str(self.home))
        self.assertIn(install.MOD_NAME, self.layout.read_text())

    @patch("install.time.sleep")
    @patch("install.subprocess.Popen")
    def test_offline_bundled_layout_stops_before_backup(self, launch, sleep):
        launch.return_value.poll.return_value = 1
        self.layout.rename(self.layouts / "main.json")
        (self.home / "shared.json").write_text('{"layout":"main"}')
        self.cli.side_effect = RuntimeError("no Herdr window")
        self.assertEqual(self.run_install(check=True), 1)
        launch.assert_not_called()
        with self.assertRaisesRegex(RuntimeError, "Could not open Herdr"):
            self.run_install()
        launch.assert_called_once()
        self.assertFalse(self.backups())
        self.assertFalse((self.home / "mods").exists())
        self.assertFalse((self.layouts / "main-files.json").exists())
        self.assertEqual(json.loads((self.layouts / "main.json").read_bytes()), self.original)

    def test_existing_enhanced_clone_is_reused(self):
        self.cli.return_value = {"layout": "main"}
        self.layout.rename(self.layouts / "main.json")
        occupied = self.layouts / "main-files.json"
        occupied.write_text('{"cloned_from":{"name":"main"},"content":{"mod":"files-download"}}')
        before = occupied.read_bytes()
        self.assertEqual(self.run_install(), 0)
        self.cli.assert_called_with(self.home, "do", "layout.switch", json.dumps({"name": "main-files"}))
        self.assertEqual(json.loads(occupied.read_bytes()), dict(json.loads(before), terminal_menu=install.MENU_NAME))
        self.assertEqual((self.backups()[0] / "layouts/main-files.json").read_bytes(), before)
        self.assertEqual(self.run_install(), 0)
        self.assertEqual(len(self.backups()), 1)

    def test_existing_clone_is_not_overwritten(self):
        self.cli.return_value = {"layout": "main"}
        self.layout.rename(self.layouts / "main.json")
        occupied = self.layouts / "main-files.json"
        occupied.write_text("{}")
        with self.assertRaisesRegex(ValueError, "already exists"):
            self.run_install()
        self.assertEqual(occupied.read_text(), "{}")
        self.assertFalse(self.backups())
