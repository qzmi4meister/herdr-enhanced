import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, exec, notify, watchFolder, window, writeTextFile } from "herdr";

const OFFICE = /\.(xlsx|docx|xls|doc|ods|odt|pptx|ppt|odp)$/i;
let interpreter;
async function python() {
  if (interpreter) return interpreter;
  const platform = window()?.platform;
  if (platform !== "windows") return platform === "macos" ? "/usr/bin/python3" : "python3";
  for (const [command, ...flags] of [["py.exe", "-3"], ["python.exe"], ["python3.exe"]]) {
    const probe = await exec(command, [...flags, "-I", "-X", "utf8", "-c",
      "import sys; print(sys.executable)"], { timeout: 5000 }).catch(() => null);
    if (probe?.code === 0 && probe.stdout.trim()) return interpreter = probe.stdout.trim();
  }
  throw new Error("Python 3 not found. Install Python and restart Herdr.");
}

async function helper(script, args) {
  const sep = window()?.platform === "windows" ? "\\" : "/";
  const file = [appHome(), "mods", "files-download", script].join(sep);
  const result = await exec(await python(), ["-I", "-X", "utf8", file, ...args], { timeout: 600000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "File operation failed");
  return JSON.parse(result.stdout);
}

export const downloadFile = (machine, source, folder) =>
  helper("download.py", folder ? [machine, source, folder] : [machine, source]);
const document = (action, doc, ...args) =>
  helper("documents.py", [action, doc.machine, doc.source, ...args]);

function button(t, id, label, action, tip) {
  return h_flex().id(id).flex_none().items_center().h(25).px(8).rounded(6).bg(t.raised)
    .text_color(t.foreground).text_size(12).font_medium().cursor_pointer()
    .hover(s => s.bg(t.hover)).tooltip(tip || label)
    .on_click((_e, cx) => action(cx)).child(label);
}

const row = () => h_flex().flex_none().px(10).py(4).gap(6).items_center().text_size(12);
const label = (text, color) => div().flex_1().min_w(0).truncate().text_color(color).child(text);

export class Documents {
  constructor() {
    this.drafts = new Map();
    this.session = null;
  }

  select(machine, source) {
    this.current = null;
    if (!machine || !source) return null;
    const id = JSON.stringify([machine, source]);
    this.current = this.drafts.get(id) || { id, machine, source, office: OFFICE.test(source), sheet: 0 };
    return this.current;
  }

  async preview(doc, localPath) {
    if (!/\.(xlsx|docx)$/i.test(doc.source)) {
      doc.error = "Use Edit to open this format in your default office app.";
      return;
    }
    const request = doc.request = (doc.request || 0) + 1;
    try {
      const info = localPath ? await document("local-preview", doc, localPath) : await document("preview", doc);
      if (request !== doc.request) return;
      doc.preview = info;
      doc.error = null;
      if (!info.sheets?.[doc.sheet]) doc.sheet = 0;
    } catch (e) {
      if (request === doc.request) { doc.preview = null; doc.error = String(e); }
    }
  }

  bindText(doc, editor, original) {
    if (doc.original === undefined) doc.original = original;
    editor.on("change", (_e, cx) => {
      doc.value = editor.value();
      doc.dirty = doc.value !== doc.original;
      doc.error = null;
      this.keepDraft(doc);
      cx.notify();
    });
  }

  keepDraft(doc) {
    if (doc.dirty || doc.saving) this.drafts.set(doc.id, doc);
    else this.drafts.delete(doc.id);
  }

  save(cx) {
    const doc = this.current;
    if (!doc?.dirty || doc.saving) return;
    const value = doc.value;
    doc.saving = true;
    doc.error = null;
    this.keepDraft(doc);
    cx.notify();
    cx.spawn(async cx => {
      let path;
      try {
        ({ path } = await document("stage", doc));
        await writeTextFile(path, value, null);
        await document("sync", doc, path);
        doc.original = value;
        doc.dirty = doc.value !== value;
        doc.saved = true;
      } catch (e) {
        doc.error = String(e);
        notify({ title: "Not saved", body: doc.error, level: "error" });
      } finally {
        doc.saving = false;
        this.keepDraft(doc);
        cx.notify();
        if (path) await document("discard", doc, path).catch(() => {});
      }
    });
  }

  open(doc, cx) {
    if (this.session) return;
    const session = this.session = { ...doc, error: null, status: "Opening…" };
    cx.notify();
    cx.spawn(async cx => {
      try {
        Object.assign(session, await document("open", doc));
      } catch (e) {
        this.session = null;
        notify({ title: "Cannot open document", body: String(e), level: "error" });
        cx.notify();
        return;
      }
      session.status = "Watching saves";
      cx.notify();
      // Rearm after every directory event: office suites often replace the file.
      while (this.session === session) {
        try {
          session.watch = watchFolder(session.dir);
          if (!session.started) { session.started = true; this.sync(session, cx); }
          await session.watch;
        } catch {
          await cx.sleep(4000);
        }
        if (this.session === session && !session.error) this.sync(session, cx);
      }
    });
  }

  sync(session, cx, finish = false) {
    if (session.busy) { session.again = true; return; }
    session.busy = true;
    session.error = null;
    cx.spawn(async cx => {
      try {
        do {
          session.again = false;
          await cx.sleep(750);
          if (session.again) continue;
          session.status = "Syncing…";
          cx.notify();
          const saved = await document("sync", session, session.path, session.digest);
          session.digest = saved.digest;
          if (saved.changed) {
            session.saved = true;
            if (!finish && this.current?.id === session.id) await this.preview(this.current, session.path);
          }
          session.status = session.saved ? "Synced" : "Watching saves";
        } while (session.again);
        if (finish) {
          await document("discard", session, session.path);
          this.session = null;
          session.watch?.cancel();
          if (this.current?.id === session.id && session.saved) {
            const doc = this.current;
            doc.preview = null;
            doc.sheet = 0;
            await this.preview(doc);
          }
        }
      } catch (e) {
        session.status = "Not synced";
        session.error = String(e);
        notify({ title: "Not synced · Retry in Files", body: session.error, level: "error" });
      } finally {
        session.busy = false;
        cx.notify();
      }
    });
  }

  status(t) {
    const s = this.session, doc = this.current;
    const out = v_flex().flex_none();
    if (s) {
      out.child(row().child(label(s.source.split("/").pop(), t.muted).tooltip(s.machine + " · " + s.source))
        .child(div().text_color(s.error ? t.ansi1 : s.saved ? t.done : t.accent).child(s.status))
        .when(Boolean(s.path && !s.busy), el => el.child(s.error
          ? button(t, "retry", "Retry", cx => this.sync(s, cx))
          : button(t, "finish", "Finish", cx => this.sync(s, cx, true), "Close the document in your editor first, then finish syncing"))));
      if (s.error) out.child(row().child(label(s.error, t.ansi1).tooltip(s.error)));
    }
    if (doc?.office) {
      out.child(row().child(label("Preview · " + doc.machine, t.dim))
        .when(!s, el => el.child(button(t, "edit-office", "Edit ↗", cx => this.open(doc, cx), "Open in your default office app"))));
    } else if (doc?.original !== undefined) {
      const status = doc.saving ? "Syncing…" : doc.error ? "Not saved" : doc.dirty ? "Unsaved" : doc.saved ? "Synced" : doc.machine;
      out.child(row().child(label(status, doc.error ? t.ansi1 : doc.dirty ? t.blocked : doc.saved ? t.done : t.dim))
        .when(Boolean(doc.dirty && !doc.saving), el => el.child(button(t, "save-text", doc.error ? "Retry" : "Save", cx => this.save(cx)))));
    }
    return out;
  }

  officeView(t) {
    const doc = this.current, info = doc.preview;
    if (!info) return div().p(12).text_color(t.dim).child(doc.error || "Loading preview…");
    const out = v_flex().flex_1().min_h(0).min_w(0);
    if (info.text !== undefined) {
      return out.child(div().id("word-preview").flex_1().min_h(0).overflow_y_scrollbar().p(12)
        .child(info.text || "Empty document")
        .when(info.limited, el => el.child(div().text_color(t.dim).child("Preview truncated"))));
    }
    const sheet = info.sheets[doc.sheet];
    out.child(h_flex().id("sheet-tabs").h(34).flex_none().gap(4).px(8).items_center().overflow_x_scrollbar()
      .children(info.sheets.map((entry, i) => button(t, "sheet-" + i, entry.name, cx => {
        doc.sheet = i; cx.notify();
      }).when(i === doc.sheet, el => el.bg(t.selected).text_color(t.accent)))));
    const titles = Array.from({ length: sheet.width }, (_, i) =>
      (i >= 26 ? "A" : "") + String.fromCharCode(65 + i % 26));
    const grid = v_flex().id("cells-" + doc.sheet).flex_1().min_h(0).min_w(0).overflow_scrollbar();
    for (const [n, cells] of [["", ...titles], ...sheet.rows].entries()) {
      const line = h_flex().flex_none().h(26).w(46 + sheet.width * 122);
      for (let i = 0; i <= sheet.width; i++) {
        const value = cells[i] ?? "";
        line.child(div().w(i ? 122 : 46).flex_none().px(6).py(4).truncate().text_size(12)
          .border_r(1).border_b(1).border_color(t.border).when(!n || !i, el => el.bg(t.raised).font_medium())
          .when(Boolean(value), el => el.tooltip(value)).child(value));
      }
      grid.child(line);
    }
    if (!sheet.rows.length) grid.child(div().p(10).child("Empty sheet"));
    out.child(grid);
    if (info.limited || sheet.limited) out.child(row().child(label("Preview truncated · Edit to view all", t.dim)));
    return out;
  }
}
