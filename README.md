# Herdr Enhanced

Browse files on a remote Linux machine, preview Word documents and Excel
workbooks, and save edits over SSH from the **Files** panel in
[Herdr](https://herdr.dev/). The extension builds on the `files` mod shipped
with Herdr 0.1.21. It keeps your theme, panel positions, and panel sizes.

## Quick start

1. Install Python 3.9 or later on your computer. Start Herdr and select a
   layout that includes the built-in **Files** panel. Keep the window open
   throughout installation. Run the installer on the computer running the
   Herdr desktop app, in a local terminal under the same user account.
2. Connect to a Linux machine through Herdr over SSH. The remote machine needs
   `sh` and `python3`. The mod uses Herdr Core (`herdr-core` or `hc`) to run
   commands that read and save files and check Git status.
3. Clone the repository or extract the [ZIP archive](https://github.com/qzmi4meister/herdr-enhanced/archive/refs/heads/main.zip).
   Run the commands for your platform from the project directory.

### macOS and Linux

```sh
export PATH="$HOME/.local/bin:$PATH"
herdr-app status
python3 install.py
```

### Windows PowerShell

```powershell
herdr-app status
py -3 install.py
```

If only `python` is available, use it in place of `py -3`. Restart Herdr after
installing Python so it picks up changes to `PATH`.

### Verify the installation

`herdr-app status` should show your current layout. If it cannot reach the
window, open Herdr on the same desktop and check that the app and the terminal
use the same profile (`HERDR_APP_HOME`). On Linux, also check `XDG_CONFIG_HOME`.
Retry the installer once the status command works.

For the default `main` layout, look for `Installed files-download for main-files`.
If a previous attempt already created `main-files`, select it in Herdr and
run the installer again. Use `python3 install.py --check` to verify the files
and panel connection. A backup path alone does not confirm installation.

## Browse and download files

- Paste a folder path into the address bar to open the folder. Paste a file
  path to open its parent folder and highlight the file.
- The address bar accepts relative paths, `~/`, spaces, quotes, and paths
  copied across line breaks. If a line break could represent a space, the
  mod tries joining the lines without a space first.
- Click **↑** to go up one level or **⌂** to return to the terminal's
  working directory.
- Click the download icon in the file list or preview to save a local copy.
  Hold **Alt** while clicking (**⌥ Option** on macOS) to choose a folder.
  If a file with the same name already exists, the mod adds a number to
  the new filename.

## Edit files over SSH

> **Wait for Codex to finish generating the file before you edit it.**
> Avoid editing the same file at the same time as another person or agent.
> The mod does not check for conflicts. The last save overwrites the server copy.

### Text, YAML, JSON, Markdown, CSV, and source code

Open a remote file, make your changes, then click **Save** or press **⌘S**
on macOS or **Ctrl+S** on Windows and Linux.

| Status | What it means |
| --- | --- |
| **Unsaved** | Your changes are still in the editor. Reloading the panel discards them. |
| **Syncing…** | The mod is sending your changes to the remote machine. |
| **Synced** | The remote machine has confirmed the save. |
| **Not saved** or **Not synced** | Check the connection and permissions, then click **Retry**. |

The editor expects UTF-8. Herdr reads up to 1 MiB of text. Previews longer
than 400,000 characters are truncated and read-only. CSV files open as plain
text. Local files remain read-only.

### Office documents

You can preview DOCX and XLSX files without installing an office suite.
DOCX previews show paragraphs and text from tables. XLSX previews show
visible worksheets and cell values. If a formula has no cached result,
the preview shows the formula itself.

The preview does not recalculate formulas or reproduce styles, charts, or page
layout. It shows up to 12 worksheets, 150 rows per sheet, and 30 columns.
Text length and XML size limits also apply.

1. Choose a default application for the file type on your computer, such as
   Microsoft Office, LibreOffice, or ONLYOFFICE. Linux also requires `xdg-open`.
2. Click **Edit ↗** to open a temporary local copy in that application.
   This works with DOCX, XLSX, DOC, XLS, ODT, ODS, PPT, PPTX, and ODP.
3. When **Watching saves** appears, edit the document and save it under the
   same name in the same folder. Each save triggers an upload. Wait for
   **Synced**. The mod cannot track a copy saved to a different path.
4. Close the document in the editor, then click **Finish** in Files. The mod
   sends any remaining changes and removes the temporary working copy.
   Each panel can track one open office document at a time.

If SSH disconnects, keep Herdr open and stay in the same layout. Reconnect
and click **Retry**. Downloading the file again retrieves only the last
version saved on the server. There is no separate recovery store. Quitting
Herdr before clicking **Finish** stops syncing and may leave the working
copy in the system's temporary directory.

### How saves work

You need write access to both the remote file and its parent directory.
The mod uploads data in chunks and replaces the file once the transfer
finishes. It preserves the permission bits. Replacing the file creates
a new inode, so ownership, group membership, extended attributes, and
hard links may change.

## Platform support

| Local computer | Python command | Default download folder |
| --- | --- | --- |
| macOS | `/usr/bin/python3` | `~/Downloads` |
| Linux | `python3` on `PATH` | The folder reported by `xdg-user-dir DOWNLOAD`, or `~/Downloads` |
| Windows | `py -3`, `python`, or `python3` on `PATH` | The system Downloads folder, including folders redirected to another drive |

On Windows, the mod replaces invalid filename characters with `_` and
prefixes reserved names with `_`. On macOS and Linux, the destination
folder must support hard links. Each transfer has a time limit of about
9.5 minutes.

- **macOS** — Tested with Herdr 0.1.21, Herdr Core 0.1.23, and a remote
  Linux machine. Checks included saving YAML, previewing XLSX, and syncing
  DOCX edits from TextEdit.
- **Linux** — Tested the download helper with a local Herdr Core instance.
- **Windows** — Tested Python command selection, arguments, filename handling,
  and the Downloads folder API using simulated system calls. A full Windows
  session has not been tested.

Office applications on Windows and Linux have not been tested. Local Windows
drive navigation and WSL are unsupported.

## Layouts and backups

The installer reads the active layout from `herdr-app status`. If the window
is unavailable, it looks for the last selected layout in `shared.json`. To
target a different profile, set `HERDR_APP_HOME` or pass `--home` to the installer.

| Current layout | What the installer does |
| --- | --- |
| Built-in layout | Asks the running Herdr app to clone and select a layout such as `main-files`. The original stays available. Installation stops if the new name is taken. |
| Custom layout | Backs up the JSON file and changes the panel references from `files` to `files-download`. Block settings, IDs, and other mods stay intact. |
| Layout without Files | Stops before writing files. Select a layout with Files and run the installer again. |
| Layout already using the mod | Leaves the layout unchanged. This includes the earlier `main-download` layout. |

The installer prints the backup path. Backups sit next to the profile
directory. To return to a built-in layout, select it in Herdr. To restore
a custom layout, copy its JSON file back from the backup. If you have
customized the layout since installing, you can instead change
`"mod": "files-download"` back to `"mod": "files"` in the relevant blocks.

## Development and updates

Edit the source in this repository. Herdr runs the copy installed in your
profile. Before updating, select the layout that uses the mod. On Windows,
use `py -3` in place of `python3`.

```sh
python3 -m unittest -v
herdr-app check "$PWD/mods/files-download"
python3 install.py --check
python3 install.py --update
herdr-app status
```

`herdr-app check` validates the mod in isolation. Herdr 0.1.21 can print a
`cx.timer.every` warning when unloading the mod even if it reports
`check passed`. This check does not test the connection to a running window.

`--check` reports differences without writing files and exits with code 1
if it finds any. `--update` backs up the files it replaces. Herdr reloads
the mod while running. After updating, try navigating to a path with spaces,
previewing a document, and downloading a remote file.

The repository contains the mod, installer, tests, and documentation.
Keep layouts, themes, SSH settings, and window state in your local profile.
