import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, focused, keys, panes, props, run, terminals, theme, window } from "herdr";

function focusedTarget(target) {
  const f = focused();
  return f && (f.shown ?? f.terminal) === target.terminal && (!f.pane || f.pane === target.pane) ? f : null;
}

function copyAction(target, term, pane) {
  if (term?.selection || focusedTarget(target)?.selection) return "terminal.copy";
  // Codex draws its own selection. Herdr cannot see it, but Codex accepts Ctrl+Insert
  // for copy without the interrupt behavior of Ctrl+C.
  if (term && (term.program?.key === "codex" ||
      (pane?.terminal === target.terminal && pane.app === "codex"))) return "terminal.send_key";
  return null;
}

function commands(target) {
  const all = terminals();
  const term = all.find(t => t.address === target.terminal);
  const pane = panes().find(p => p.pane === target.pane);
  const rows = [
    { label: "Copy", action: "terminal.copy", icon: "files", disabled: !copyAction(target, term, pane) },
  ];
  if (pane) {
    const args = { pane: pane.pane };
    rows.push(
      { label: "Rename", action: "pane.rename", icon: "square-pen", args },
      { label: "Split right", action: "pane.split", icon: "panel-right", args: { ...args, direction: "right" } },
      { label: "Split down", action: "pane.split", icon: "panel-bottom", args: { ...args, direction: "down" } },
      { label: "Zoom", action: "pane.zoom", icon: "square", args },
    );
  }
  if (term) {
    const direct = term.labels?.["herdr.right-click"] === "program";
    rows.push({
      label: direct ? "Use Herdr right-click menu" : "Send right-clicks to pane",
      action: "terminal.right_click", icon: "terminal",
      args: { terminal: term.address, to: direct ? "menu" : "program" },
    });
    const parent = term.parent && all.find(t => t.address === term.parent);
    if (parent) rows.push({
      label: "Send back to " + (parent.name || parent.address), action: "terminal.park",
      icon: "terminal", args: { terminal: term.address },
    });
  }
  if (pane) rows.push({ label: "Close pane", action: "pane.close", icon: "x", args: { pane: pane.pane } });
  return rows;
}

function shortcut(row, bindings) {
  const action = row.args?.direction ? row.action + ":" + row.args.direction : row.action;
  const matches = bindings.filter(b => b.action === action);
  const binding = matches.find(b => b.keys.endsWith("-c")) ?? matches[0];
  if (!binding) return "";
  const mac = window()?.platform === "macos";
  const labels = mac ? { cmd: "⌘", shift: "⇧", ctrl: "⌃", alt: "⌥" } : { ctrl: "Ctrl", shift: "Shift", alt: "Alt" };
  return binding.keys.split("-").map(k => labels[k] ?? (k.length === 1 ? k.toUpperCase() : k[0]?.toUpperCase() + k.slice(1))).join(mac ? "" : "+");
}

function copyTarget(target, overlay, cx) {
  // terminal.copy operates on the focused view. A right-click alone does not focus a split.
  const pane = panes().find(p => p.pane === target.pane);
  const term = terminals().find(t => t.address === target.terminal);
  const action = copyAction(target, term, pane);
  if (!action) return closeOverlay(overlay);
  if (action === "terminal.send_key") {
    run(action, { terminal: target.terminal, keys: "ctrl-insert" });
    return closeOverlay(overlay);
  }
  const finish = () => {
    if (focusedTarget(target)) run("terminal.copy");
    closeOverlay(overlay);
  };
  if (focusedTarget(target)) return finish();
  if (pane && pane.terminal !== target.terminal) return closeOverlay(overlay);
  run("pane.focus", pane ? { pane: pane.pane } : { terminal: target.terminal });
  cx.timer.after(40, finish);
}

export default class TerminalMenu extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.index = 0;
  }

  choose(row, cx) {
    if (!row || row.disabled) return;
    const { target, overlay } = props();
    if (row.action === "terminal.copy") return copyTarget(target, overlay, cx);
    closeOverlay(overlay);
    run(row.action, row.args);
  }

  render() {
    const t = theme(), bindings = keys();
    const rows = commands(props()?.target ?? {});
    const first = rows[0].disabled ? 1 : 0;
    const index = Math.max(first, Math.min(this.index, rows.length - 1));
    return v_flex().id("terminal-menu").track_focus(this.handle).w_full().min_h(0)
      .p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "escape") return closeOverlay(props().overlay);
        if (e.key === "enter") return this.choose(rows[index], cx);
        if (e.key === "down") this.index = index + 1 >= rows.length ? first : index + 1;
        else if (e.key === "up") this.index = index <= first ? rows.length - 1 : index - 1;
        else return;
        cx.notify();
      })
      .children(rows.map((row, i) => v_flex()
        .when(i === 1 || row.action === "pane.close", el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id("terminal-item-" + i).h(31).px(8).gap(9).rounded(7).items_center()
          .text_color(row.disabled ? t.dim : t.foreground)
          .when(i === index, el => el.bg(t.selected))
          .when(!row.disabled, el => el.hover(s => s.bg(t.hover)).on_click((_e, cx) => this.choose(row, cx)))
          .child(svg("mods/workspace-chrome/" + row.icon + ".svg").size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().min_w(0).truncate().child(row.label))
          .child(div().text_size(11).text_color(t.dim).child(shortcut(row, bindings))))));
  }
}
