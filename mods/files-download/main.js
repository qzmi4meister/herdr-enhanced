// A lazy file browser for the focused pane's folder, with remote editing and bounded previews.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Textarea, TextareaState, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, closeOverlay, pickFolder, notify } from "herdr";

import { Documents, downloadFile } from "./documents.js";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;

// Keep the pasted path literal. Only try decoded spellings if the original is absent.
function pathCandidates(raw) {
  const text = raw.trim();
  if (!text || raw.includes("\0") || raw.length > 8192) throw new Error("Enter one file or folder path");
  const quotes = { '"': '"', "'": "'", "“": "”", "‘": "’", "«": "»", "\x60": "\x60" };
  const quoted = text.length > 1 && quotes[text[0]] === text.slice(-1);
  const path = quoted ? text.slice(1, -1) : text;
  const paths = new Set();
  const add = p => {
    if (!p) return;
    paths.add(p);
    paths.add(p.replace(/\\([ \t'"\\()[\]$&;])/g, "$1").replace(/[\u00a0\u202f]/g, " "));
  };
  if (!quoted && raw !== text && !/[\r\n]/.test(raw)) add(raw);
  const lines = path.replace(/\\\r?\n[ \t]*/g, "").split(/[\r\n\u2028\u2029]+/);
  add(lines.join(""));
  if (lines.length > 1) {
    // A terminal may wrap in a word or replace a space. Bound the number of probes.
    const parts = lines.map(s => s.trim());
    add(parts.join(""));
    add(parts.join(" "));
    if (parts.length <= 5) {
      for (let mask = 1; mask < (1 << (parts.length - 1)) - 1; mask++) {
        add(parts.reduce((p, s, i) => p + ((mask & (1 << (i - 1))) ? " " : "") + s));
      }
    }
  }
  if (!paths.size) throw new Error("Enter one file or folder path");
  return [...paths];
}

// All paths, including the base directory, are separate argv values, never shell code.
async function resolvePath(raw, base, on) {
  const paths = pathCandidates(raw);
  const script = `
    base="$1"
    shift
    for p in "$@"; do
      case "$p" in
        '~') p="$HOME" ;;
        '~/'*) p="$HOME/\${p#??}" ;;
        /*) ;;
        *) p="\${base:-$HOME}/$p" ;;
      esac
      name=""
      if [ -f "$p" ]; then name="\${p##*/}"; p="\${p%/*}"; p="\${p:-/}"
      elif [ ! -d "$p" ]; then continue
      fi
      [ -r "$p" ] && [ -x "$p" ] && cd -P "$p" || exit 3
      printf '%s\\0%s' "$PWD" "$name"
      exit 0
    done
    exit 2`;
  const r = await exec("sh", ["-c", script, "files", base || "", ...paths], { on });
  if (r.code !== 0) throw new Error(r.code === 3 ? "Cannot open this folder" : "Path not found or inaccessible");
  const [cwd, selected] = r.stdout.split("\0");
  if (!cwd || selected === undefined) throw new Error("Could not resolve path");
  return { cwd, selected };
}

async function directory(path, on, selected = "") {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  // Include a requested file even when it falls beyond the folder listing limit.
  const extra = 'if [ -n "$2" ] && [ -f "$1/$2" ]; then printf "f\\0%s\\0" "$2"; fi; ';
  try { r = await exec("sh", ["-c", extra + script, "files", path, selected], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (i && fields[i + 1] === selected && out[0].name === selected) continue;
    out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  }
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.downloads = new Set();
    this.docs = new Documents();
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.request = 0;
    // A single-line Input discards newlines before the change event.
    this.address = TextareaState.new({ rows: 1, placeholder: "Paste a file or folder path" });
    this.address.set_soft_wrap(false);
    this.address.on("focus", (_e, cx) => {
      this.editing = true;
      this.base = this.root;
      const value = this.address.value();
      cx.timer.after(35, () => {
        if (this.editing && this.address.value() === value) this.address.set_selected_range({ start: 0, end: value.length });
      });
      cx.notify();
    });
    this.address.on("blur", (_e, cx) => { this.editing = false; cx.notify(); });
    this.address.on("change", (_e, cx) => {
      const value = this.address.value();
      if (value === this.addressText) return;
      if (value.includes("\n") && value.replace("\n", "") === this.addressText) {
        this.address.set_value(this.addressText);
        this.navigate(this.addressText, cx);
        return;
      }
      this.addressText = value;
      this.pathError = null;
      const request = ++this.request;
      if (value.trim()) cx.timer.after(280, cx => {
        if (request === this.request) this.navigate(value, cx, false);
      });
      cx.notify();
    });
    this.address.on("submit", (_e, cx) => this.navigate(this.address.value(), cx));
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  resetAddress(moveCursor = true) {
    this.request++;
    this.pathError = null;
    this.addressText = this.selected ? under(this.root, this.selected) : this.root || "";
    if (this.address.value() !== this.addressText) {
      this.address.set_value(this.addressText);
      const end = this.addressText.length;
      if (moveCursor) this.address.set_selected_range({ start: end, end });
    }
  }

  navigate(value, cx, commit = true, base = this.base || this.root) {
    const request = ++this.request, context = this.context;
    this.pathError = null;
    cx.spawn(async cx => {
      try {
        const destination = await resolvePath(value, base, context.on);
        if (request !== this.request || !this.current(context)) return;
        this.refresh(cx, destination);
        if (commit || /[\r\n\u2028\u2029]/.test(value)) this.resetAddress();
        if (commit) this.address.blur();
      } catch (e) {
        if (request === this.request && this.current(context)) this.pathError = e.message || String(e);
      } finally { cx.notify(); }
    });
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on, path ? "" : this.selected);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
    if (!path && context.reveal) {
      context.reveal = false;
      const index = this.entries.get("").findIndex(e => e.name === this.selected);
      this.scroll.scroll_to_item(Math.max(0, index));
      if (this.selected && index < 0) this.pathError = "File is no longer available";
    }
  }

  refresh(cx, destination) {
    const here = location(), next = JSON.stringify(here), on = here.on;
    const visiting = !!destination || next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        if (!destination) this.saved.set(this.context.key, { cwd: this.root, selected: this.selected, folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = destination || this.saved.get(next);
      const cwd = saved?.cwd ?? here.cwd;
      this.selected = saved?.selected || "";
      this.context = { key: next, cwd, on, dirtyAt: 0, reveal: true }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      if (!destination) { this.base = cwd; this.resetAddress(false); }
      this.pending = new Set(); this.marks = {}; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const cwd = context.cwd;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
          if (!path && visiting && this.current(context)) cx.notify();
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    const context = this.context, root = this.root, on = this.on;
    const doc = this.docs.select(on, path && under(root, path));
    if (!path || !cx) return;
    if (doc?.office) {
      cx.spawn(async cx => {
        try { await this.docs.preview(doc); }
        catch (e) { doc.error = String(e); }
        finally { cx.notify(); }
      });
      return;
    }
    cx.spawn(async cx => {
      try {
        const text = doc?.value ?? await readTextFile(under(root, path), { on });
        if (this.file !== path || this.docs.current !== doc || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop().toLowerCase() : "txt";
        const editable = Boolean(doc && (doc.value !== undefined || (text.length <= 400000 && !text.includes("\uFFFD"))));
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: !editable,
          value: !editable && text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
        if (editable) this.docs.bindText(doc, this.code, text);
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  downloadButton(path, t) {
    const machine = this.on, source = under(this.root, path);
    const platform = window()?.platform;
    const id = JSON.stringify([machine, source]);
    const busy = this.downloads.has(id);
    return h_flex().id("download-" + path).size(24).flex_none().items_center().justify_center()
      .rounded(5).text_color(busy ? t.accent : t.muted)
      .tooltip(busy ? "Downloading…" : "Download · " + (platform === "macos" ? "⌥" : "Alt") + "-click to choose folder")
      .when(!busy, el => el.cursor_pointer().hover(s => s.bg(t.raised).text_color(t.foreground)))
      .on_click((event, cx) => {
        cx.stop_propagation();
        if (this.downloads.has(id)) return;
        const choose = event.modifiers.alt;
        this.downloads.add(id);
        cx.notify();
        cx.spawn(async cx => {
          try {
            const folder = choose ? await pickFolder({ prompt: "Download here" }) : null;
            if (choose && !folder) return;
            const saved = await downloadFile(machine, source, folder);
            notify({ title: "Downloaded to " + saved.folder, body: saved.name, level: "success" });
          } catch (e) {
            notify({ title: "Download failed", body: String(e), level: "error", timeout: 8000 });
          } finally {
            this.downloads.delete(id);
            cx.notify();
          }
        });
      })
      .child(busy ? "…" : svg("mods/files-download/download.svg").size(15));
  }

  addressBar(t) {
    const button = (id, label, tip, action) => h_flex().id(id).size(25).flex_none()
      .items_center().justify_center().rounded(6).text_color(t.muted).text_size(16)
      .cursor_pointer().tooltip(tip).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => action(cx)).child(label);
    return h_flex().flex_none().items_center().gap(4).px(8).pb(7)
      .child(button("files-up", "↑", "Parent folder", cx => this.navigate("..", cx, true, this.root)))
      .child(h_flex().id("files-address").flex_1().min_w(0).h(30).items_center().px(8)
        .border_1().border_color(this.pathError ? t.ansi1 : this.editing ? t.accent : t.input)
        .bg(t.background).rounded(7).cursor_text().on_mouse_down("left", (_e, cx) => {
          cx.stop_propagation();
          if (!this.editing) this.address.focus();
        })
        .child(Textarea.new(this.address).w_full().h(20).text_size(12.5).text_color(t.foreground)))
      .child(button("files-go", "→", "Go to file or folder", cx => this.navigate(this.address.value(), cx)))
      .child(button("files-reset", "⌂", "Return to terminal folder", cx => this.navigate(location().cwd || "~", cx)));
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer()
        .when(path === this.selected, el => el.bg(t.selected).border_1().border_color(t.accent).font_semibold())
        .when(path !== this.selected, el => el.hover(s => s.bg(t.hover)))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .child(entry.dir ? svg(`mods/files-download/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/files-download/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark)))
        .when(Boolean(this.on) && !entry.dir, el => el.child(this.downloadButton(path, t))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const font = this.code ? settings() : null;
    const { bare = false, overlay } = props() ?? {};
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => {
        if (!this.editing && this.code && this.docs.current?.original !== undefined &&
            (e.keystroke === "cmd-s" || e.keystroke === "ctrl-s")) {
          cx.stop_propagation();
          this.docs.save(cx);
        }
        if (e.key === "escape" && this.editing) {
          this.resetAddress(); this.address.blur(); cx.stop_propagation(); cx.notify();
        }
      })
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? ""))
        .when(Boolean(this.on && this.file), el => el.child(this.downloadButton(this.file, t)))
        .when(Boolean(overlay), el => el.child(h_flex().id("files-close").size(24).items_center().justify_center()
          .rounded(5).cursor_pointer().tooltip("Close Enhanced Files").hover(s => s.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => closeOverlay(overlay)).child("×"))))
      .child(this.addressBar(t))
      .child(this.docs.status(t))
      .when(Boolean(this.pathError), el => el.child(div().flex_none().px(12).pb(6).text_size(12).text_color(t.ansi1).child(this.pathError)))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(this.docs.current?.office ? this.docs.officeView(t) : this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
