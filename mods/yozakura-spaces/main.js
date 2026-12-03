// Yozakura: adapted from Herdr's shipped "spaces" mod (Apache License 2.0), changed for this layout.
// See THIRD_PARTY_NOTICES.md in the yozakura repository.
// Workspace spaces: stable colored avatars, worktrees under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Agent state lives in the agents list, not here. Click to
// switch, right-click for its menu, drag to reorder. A desktop or a panel dragged onto a space
// moves into it (move.js).

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, machines, panes, agents, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout, home, nextCommand } from "herdr";
import { moveToSpace } from "./move.js";

// A desktop or a panel being dragged (yozakura-tabs, yozakura-agents) is the shared
// "yozakura.dock.drag": { terminal, tab, desktop }. A space takes it when it lives on the same
// machine; a whole desktop, only into another space.
const sourceSpace = (drag) => spaces().find((s) => s.tabs.some((tab) => tab.id === drag.tab)) ?? null;
function accepts(drag, w) {
  if (!drag || (!drag.terminal && !drag.desktop)) return false;
  const from = sourceSpace(drag);
  if (!from || (from.machine ?? null) !== (w.machine ?? null)) return false;
  return !(drag.desktop && from.id === w.id);
}
// How long the pointer rests on a space, with something dragged, before the space is shown.
const SPRING_MS = 600;

// The wood of a shoji rail, `h` px tall (see yozakura-chrome): its texture's strips side by
// side, as wide as any card, and a line under it.
function rail(kit, h) {
  return [
    h_flex().absolute().top(0).left(0).h_full().children([0, 1].map(() => image(kit.wood).w(Math.round((h * 4000) / 60)).h(h).flex_none())),
    div().absolute().bottom(0).left(0).w_full().h(1).bg(kit.edge),
  ];
}

// A corner's radius: nearly square with the shoji look (shared "yozakura.shoji").
const corner = (r) => (shared("yozakura.shoji") ? 3 : r);

// The cards' fill at the opacity in yozakura-chrome/settings.json (1 when unset).
const islandFill = (c) => {
  const o = shared("yozakura.opacity");
  if (typeof o !== "number" || o >= 1 || !/^#[0-9a-f]{6}$/i.test(c)) return c;
  return c + Math.round(Math.max(0, o) * 255).toString(16).padStart(2, "0");
};

// A new space starts in home, not the focused space's folder, so it shares no
// repo, name or processes with it. Another machine's space starts in that machine's home.
/** @param {string | null | undefined} m */
function newSpaceArgs(m) {
  return m ? { machine: m } : { machine: "", folder: home() };
}
function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 112;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 34 : 36); // 6px taller than the content for padding
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one muted Japanese pigment per hue, light and dark alike.
const MARK = { ansi6: "#4a8c84", ansi3: "#b97446", ansi4: "#4f72a6", ansi5: "#7c68ad", ansi2: "#5c8e5e", ansi1: "#b45a72" };

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

// Working: braille frames, ~8 a second: each animation frame redraws the whole window.
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const spinner = (color, size = 13) => div().text_size(size).text_color(color).frames(SPIN, 120).child(SPIN[0]);

// A space's activity, as in yozakura-agents: working spins, blocked (waiting for you)
// warns, idle and done show a green dot; idle with commands still running in an agent's
// background, a green clock: nothing to do, but busy.
function status(t, s) {
  const slot = h_flex().size(14).flex_none().items_center().justify_center();
  if (s === "working") return slot.child(spinner(t.working));
  if (s === "background") return slot.child(svg("mods/yozakura-chrome/clock.svg").size(12).text_color(t.ansi2));
  if (s === "blocked") return slot.child(svg("mods/yozakura-agents/warning.svg").size(14).text_color(t.blocked));
  return slot.child(div().size(8).rounded(4).bg(t.ansi2));
}

// The same, small, on a tile of the rail: a round badge over the letter's bottom right
// corner, ringed by the card's color so it reads on any pigment.
function badge(t, s) {
  const mark = s === "working" ? spinner(t.working, 9)
    : s === "background" ? svg("mods/yozakura-chrome/clock.svg").size(8).text_color(t.ansi2)
    : s === "blocked" ? svg("mods/yozakura-agents/warning.svg").size(9).text_color(t.blocked)
    : div().size(6).rounded(3).bg(t.ansi2);
  return h_flex().absolute().bottom(1).right(1).size(12).rounded(6).bg(t.background).items_center().justify_center().child(mark);
}

// Each space's state from its agents: one waiting for you, else one working, else one with
// commands running in its background (shared "yozakura.background", see yozakura-agents),
// else idle. Done reads as idle (same green dot), so it never hides an agent still working,
// as the space's own status would (it ranks done above working).
const RANK = { idle: 1, background: 2, working: 3, blocked: 4 };
function activity(list, background) {
  const by = new Map();
  for (const a of list) {
    let s = a.status === "done" ? "idle" : a.status;
    if (s === "idle" && background[a.address]) s = "background";
    if (!by.has(a.space) || RANK[s] > RANK[by.get(a.space)]) by.set(a.space, s);
  }
  return by;
}

export default class Spaces extends View {
  init(_props, cx) {
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Set(); // local repos' git folders
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.dropOver = null; // the space under a drag
    this.spring = null; // the timer that shows it
    // A drop on the desktops bar of the space shown (yozakura-tabs) is handed over here, as
    // the shared "yozakura.desk.drop" { drag, space }.
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        const request = shared("yozakura.desk.drop");
        if (command !== "drop" || !request) continue;
        setShared("yozakura.desk.drop", null);
        cx.spawn(async (cx) => moveToSpace(cx, request.drag, request.space));
      }
    });
    this.machines = [];
    this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
    for (const state of Object.values(this.reconnecting)) state.busy = false;
    this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // `git status` walks the whole tree, on another machine a process there:
    // only when its answer could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        for (const key of keys) await this.check(key, cx);
      }
      const used = new Set(Object.values(this.git).filter(Boolean).map((g) => JSON.parse(g.repo)).filter(([on]) => !on).map(([, repo]) => repo));
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // No optional locks: a status that touched the index would wake the watch again.
      // Writes nothing under .git (index lock, fsmonitor cookie): watch() would wake on it.
      const r = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch"], { cwd, on });
      if (r.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.stderr)) this.unsure.add(key);
        this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
      const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on });
      const repo = common.stdout.trim();
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const info = { name, branch: null, ahead: 0, behind: 0, repo: JSON.stringify([on, repo]), linked: repo !== `${top.stdout.trim()}/.git` };
      for (const line of r.stdout.split("\n")) {
        if (line.startsWith("# branch.head ")) info.branch = line.slice(14);
        else if (line.startsWith("# branch.ab ")) {
          const [a, b] = line.slice(12).split(" ");
          info.ahead = Math.abs(parseInt(a, 10)) || 0;
          info.behind = Math.abs(parseInt(b, 10)) || 0;
        }
      }
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          await watchFolder(repo);
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo)) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === mine), cx);
        }
      } catch { this.watching.delete(repo); }
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const rows = this.ordered();
    const dragging = Boolean(shared("yozakura.dock.drag"));
    const draw = (r) => (collapsed ? this.compact(r, t) : this.row(r, t));
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => div().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(8).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) return loading(null) && !rows.length ? [loadingRow(null)] : rows.map(draw);
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const folded = this.folded.has(m);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 2 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(!dragging, el => el.cursor_pointer()).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .child(svg(`mods/yozakura-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none())
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", newSpaceArgs(m)); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/yozakura-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(8).gap(7).items_center().rounded(corner(7))
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", newSpaceArgs(m)))
        .child(svg("mods/yozakura-chrome/plus.svg").size(12)).when(!collapsed, el => el.child("New space there"));
      if (!collapsed && rebuilt) return [head];
      return [head, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : empty])];
    });
  }

  // Only what's unusual, under the name: a small "herdr \u00b7 spike" pill, then "\u21912 \u21931".
  // The repo or branch goes when the name already says it (a worktree is named after
  // its branch), and master/main go: nearly every space is on one. Null: nothing to show.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const same = (a) => a.toLowerCase() === name.toLowerCase();
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    if (!where && !(g.ahead > 0) && !(g.behind > 0)) return null;
    // One pill holds the branch and the counts, all in the same dark text.
    return h_flex().self_start().max_w_full().min_w(0).h(14).px(5).gap(4).items_center().rounded_full()
      .text_size(9)
      // Filled with the theme's yellow (ansi3), dark text so it reads on it.
      .bg(t.ansi3).text_color(t.background)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().child(`\u2193${g.behind}`)));
  }

  // A drag over a space it accepts outlines it; resting there SPRING_MS shows the space, to drop
  // beside one of its panels (yozakura-pane's zones) or on its desktops bar instead.
  hoverDrop(w, hovered, cx) {
    const takes = hovered && accepts(shared("yozakura.dock.drag"), w);
    if (takes && this.dropOver !== w.id) {
      this.dropOver = w.id;
      this.spring?.cancel();
      this.spring = w.active ? null : cx.timer.after(SPRING_MS, () => {
        if (this.dropOver === w.id && shared("yozakura.dock.drag")) run("space.select", { id: w.id });
      });
      cx.notify();
    } else if (!takes && this.dropOver === w.id) {
      this.endDrop();
      cx.notify();
    }
  }

  endDrop() {
    this.dropOver = null;
    this.spring?.cancel();
    this.spring = null;
  }

  // Letting go on a space moves what was dragged into it, as a desktop of its own.
  drop(w, cx) {
    const drag = shared("yozakura.dock.drag");
    if (!accepts(drag, w)) return false;
    setShared("yozakura.dock.drag", null);
    this.endDrop();
    cx.spawn(async (cx) => moveToSpace(cx, drag, w.id));
    cx.notify();
    return true;
  }

  dropOutline(w, t, radius) {
    const drag = shared("yozakura.dock.drag");
    if (this.dropOver !== w.id || !accepts(drag, w)) return null;
    return div().absolute().top(0).bottom(0).left(0).right(0).rounded(corner(radius)).border(2).border_color(t.accent);
  }

  row({ w, i, g, tree }, t) {
    const on = w.active;
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    const tail = g ? this.gitTail(g, tree, w.name, t) : null;
    const outline = this.dropOutline(w, t, 8);
    const drag = shared("yozakura.dock.drag");
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(10)
      .h(tail ? 50 : rowHeight({ tree })) // taller only when the pill goes under the name
      .flex_none()
      .my(2) // 4px between spaces
      .justify_center()
      .rounded(corner(8))
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .when(Boolean(outline), (el) => el.child(outline))
      // Something dragged over it: the pointer says whether it can be dropped here.
      .when(Boolean(drag), (el) => (accepts(drag, w) ? el.cursor_copy() : el.cursor_not_allowed()))
      .on_hover((hovered, cx) => this.hoverDrop(w, hovered, cx))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (this.drop(w, cx)) return;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      // The name sits level with the letter; the pill goes under the name, lined up with it.
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/yozakura-chrome/branch.svg").size(13).text_color(t.dim)))
          .when(!tree, el => el.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#fbf7f0").child([...w.name][0]?.toUpperCase() ?? "?")))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(w.name))
          .when(this.activity.has(w.id), el => el.child(status(t, this.activity.get(w.id)))),
      )
      .when(Boolean(tail), el => el.child(h_flex().min_w(0).mt(3).pl(tree ? 44 : 27).child(tail)));
  }

  // The rail: the space's letter tile, like the wide list.
  // Rounded and inset so the hover fill stays inside the card.
  compact({ w }, t) {
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    const outline = this.dropOutline(w, t, 6);
    const drag = shared("yozakura.dock.drag");
    return h_flex()
      .relative()
      .id(`space-${w.id}`)
      .size(28)
      .flex_none()
      .my(2) // 4px between spaces
      .items_center()
      .justify_center()
      .rounded(corner(6))
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .when(Boolean(outline), (el) => el.child(outline))
      .when(Boolean(drag), (el) => (accepts(drag, w) ? el.cursor_copy() : el.cursor_not_allowed()))
      .on_hover((hovered, cx) => this.hoverDrop(w, hovered, cx))
      .on_mouse_up("left", (_e, cx) => this.drop(w, cx))
      .on_click(() => run("space.select", { id: w.id }))
      .on_mouse_down("right", () => this.menu(w))
      .child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#fbf7f0").child([...w.name][0]?.toUpperCase() ?? "?"))
      .when(this.activity.has(w.id), el => el.child(badge(t, this.activity.get(w.id))));
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    if (this.dropOver && !shared("yozakura.dock.drag")) this.endDrop(); // the drag ended elsewhere
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    // Read the agents once for every row: each host read copies the whole list.
    this.activity = activity(agents(), shared("yozakura.background") ?? {});
    // With shoji (shared "yozakura.shoji", see yozakura-chrome) the layout gives the card its
    // paper and frame, and the header is a rail of wood.
    const kit = shared("yozakura.shoji");
    return v_flex().size_full().min_h(0).overflow_hidden().when(!kit, el => el.rounded(13).bg(islandFill(t.chrome))).text_size(13) // rounded so the card corners stay clean
      .when(Boolean(shared("yozakura.dock.drag")), el => el.cursor_not_allowed()) // something dragged, over no space: no drop
      // Let go here but on no space that takes it (a space's own release comes first): cancelled.
      .on_mouse_up("left", (_e, cx) => {
        if (!shared("yozakura.dock.drag")) return;
        setShared("yozakura.dock.drag", null);
        this.endDrop();
        cx.notify();
      })
      .when(collapsed && !kit, el => el.pt(10))
      .child(h_flex().h(31).flex_none().when(collapsed, el => el.justify_center()).when(!collapsed, el => el.pl(16).pr(10).justify_between()).items_center().text_size(11.5).text_color(kit ? kit.inkDim : t.dim)
        .when(Boolean(kit), el => el.relative().mb(6).children(rail(kit, 31)))
        .when(!collapsed, el => el.child(div().when(Boolean(kit), el => el.font_medium().text_color(kit.ink)).child("Spaces")))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(kit ? kit.hover : t.hover).text_color(kit ? kit.ink : t.foreground))
          .on_click(() => run("space.new", newSpaceArgs(null))).child(svg("mods/yozakura-chrome/plus.svg").size(14))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).when(collapsed, el => el.items_center()).pb(14).overflow_y_scrollbar().mode("always")
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
        .children(this.grouped(t, collapsed)));
  }
}
