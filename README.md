# Herdr Enhanced

Browse files on a remote Linux machine, preview Word documents and Excel
workbooks, and save edits over SSH from the **Files** panel in
[Herdr](https://herdr.dev/). The extension builds on the `files` mod shipped
with Herdr 0.1.21. It keeps your theme, panel positions, and panel sizes.

## Quick start

Install Python 3.9 or later and complete Herdr's initial setup once. Clone
this repository or extract the [ZIP archive](https://github.com/qzmi4meister/herdr-enhanced/archive/refs/heads/main.zip).
In a local terminal on the computer running the Herdr desktop app, run one
command from the project directory.

**macOS and Linux**

```sh
python3 install.py
```

**Windows PowerShell**

```powershell
py -3 install.py
```

If only `python` is available on Windows, use `python install.py`.

The installer opens Herdr if needed and connects the current **Files** panel
automatically. Start browsing in that panel as usual.

In any layout, you can also press **⌘ Shift P** on macOS or **Ctrl Shift P**
on Linux and Windows and choose **Open Enhanced Files**. This opens a floating
window over your workspace. Use **×** to close it. Save text edits and finish
Office sync before closing. If your layout has no Files panel, use this window.

To browse a remote machine, connect through Herdr over SSH. The remote Linux
machine needs `sh` and `python3`. The mod uses Herdr Core (`herdr-core` or
`hc`) to read and save files and check Git status.

### Updates

If you installed an earlier version, finish any edits first. From your local
Git checkout, run `git pull --ff-only` and then `python3 install.py --update`
(`py -3 install.py --update` on Windows). The installer backs up changed files.
Use `python3 install.py --check` to verify the installation.

## Copy text from a terminal

Select text with the mouse, right-click in the same terminal, then choose
**Copy**. Herdr copies the selection to your computer's clipboard, including
when you work over SSH. In a regular shell, **Copy** is disabled until you
select text.

Codex CLI handles mouse selections inside its transcript and input box.
**Copy** stays available in Codex because Herdr cannot see those selections.
If Herdr has a selection, the menu copies it directly. Otherwise it sends
**Ctrl+Insert** to the clicked Codex session to copy its selection.

If a program handles mouse input, hold **Shift** while selecting text to
use Herdr's own selection.
Use **Shift + right-click** if the pane sends right-clicks to the program.
The extension keeps your existing keyboard shortcuts and copy-on-select setting.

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
- **Linux** — Tested automatic startup, installation, switching layouts and
  opening the floating window with Herdr 0.1.21 on a virtual X11 display.
  Verified clipboard contents after copying from a split with copy-on-select disabled.
  Also tested the download helper with a local Herdr Core instance.
- **Windows** — Tested Python command selection, arguments, filename handling,
  and the Downloads folder API using simulated system calls. A full Windows
  session has not been tested.

Office applications on Windows and Linux have not been tested. Local Windows
drive navigation and WSL are unsupported.

## Layouts and backups

Herdr restores its built-in files at startup. The installer asks Herdr for
the active layout and connects the Files panel and the terminal menu there.
The command palette entry works across all layouts in the profile.
If you already use a custom terminal menu, the installer keeps it and skips
adding **Copy**.

To leave all layouts untouched, use `python3 install.py --palette-only`.
This mode also works while Herdr is closed. It keeps existing panel connections
and skips the terminal menu.
To target a different profile, set `HERDR_APP_HOME` or pass `--home`.
If the app cannot start, open it on your desktop and run `herdr-app status`
in the same terminal to check the connection. On Linux, check that the terminal
and desktop use the same `XDG_CONFIG_HOME`.

| Current layout | What the installer does |
| --- | --- |
| Built-in layout | Asks Herdr to copy the layout and its saved settings, then selects the copy. Reuses an existing connected copy such as `main-files`. Leaves the original intact and stops if an unrelated layout has that name. |
| Custom layout | Backs up the JSON file, updates the Files panel and connects the enhanced menu if you use the default menu. Block settings and IDs stay intact. |
| Layout without Files | Connects the terminal menu. Open Enhanced Files from the command palette. |
| Layout already using the mod | Keeps the Files panel and adds the terminal menu if needed, including on the earlier `main-download` layout. |

When replacing existing files, the installer prints the backup path. Backups sit next to the profile
directory. To return to a built-in layout, select it in Herdr. To restore
a custom layout, copy its JSON file back from the backup. If you have
customized the layout since installing, you can instead change
`"mod": "files-download"` back to `"mod": "files"` in the relevant blocks.
To restore the default menu, remove `"terminal_menu": "terminal-menu"` from
the layout root.

## Development

Edit the source in this repository. Herdr runs the copy installed in your
profile. Before updating, select the layout that uses the mod. On Windows,
use `py -3` in place of `python3`.

```sh
python3 -m unittest -v
herdr-app check "$PWD/mods/files-download"
herdr-app check "$PWD/mods/terminal-menu"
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

The repository contains both mods, the installer, tests, and documentation.
Keep layouts, themes, SSH settings, and window state in your local profile.
