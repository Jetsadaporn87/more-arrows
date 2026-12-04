<div align="center" id="head">


<table>
<tr>
<td><img src="readme-media/logo_arrows.png" alt="MoreArrows" width="140" /></td>
<td align="left">
<h1 style="margin:0">MoreArrows</h1>
<p style="margin:0.25em 0 0"><strong>Arrows in notes · Live Preview &amp; Reading View · Obsidian</strong><br/>Plugin · Markdown syntax · Native SVG Overlay</p>
</td>
</tr>
</table>

<a href="https://atelier.atechnologie.fr/" title="l'Atelier – book fabrication and research tools association"><img src="https://raw.githubusercontent.com/Atelier-Recherche/.github/main/profile/logo.jpg" alt="l'Atelier" width="200" /></a>  
<sub>Developed by <a href="https://atelier.atechnologie.fr/">l'Atelier</a> — book fabrication and research tools (EHESS)</sub>

<p>
🇫🇷 <a href="README.md">Français</a> ·
🇬🇧 <a href="README.en.md"><b>English</b></a> ·
🇩🇪 <a href="README.de.md">Deutsch</a> ·
🇪🇸 <a href="README.es.md">Español</a>
</p>

<p>
<a href="https://atelier.atechnologie.fr/"><img src="https://img.shields.io/badge/🌐_l'Atelier-atelier.atechnologie.fr-2d5016?style=for-the-badge" alt="l'Atelier website" /></a>
<a href="https://github.com/Atelier-Recherche/more-arrows"><img src="https://img.shields.io/badge/📦_Repository-GitHub-181717?style=for-the-badge&logo=github" alt="GitHub repository" /></a>
<a href="https://obsidian.md/plugins?search=BRAT#"><img src="https://img.shields.io/badge/⬇️_Obsidian_Plugin-BRAT-7c3aed?style=for-the-badge&logo=obsidian&logoColor=white" alt="Install plugin via BRAT" /></a>
</p>

</div>

---


## 📖 About

Plugin for [Obsidian](https://obsidian.md/) that lets you draw arrows in your notes, as if you were manually connecting different parts of the text.

**MoreArrows V2 works in both Live Preview and Reading View** (Desktop and Mobile) using a **container-scoped native SVG overlay** — with automatic margin lane routing (**Auto-Track**), **line styles** (`solid`, `dashed`, `dotted`), **arrow labels**, **Quick Insert & Presets**, **hover/tap-to-focus**, and **atomic Edit/Delete** commands.

---

## ⬇️ Obsidian plugin (BRAT)

1. 🔌 Install **BRAT**: [Obsidian — BRAT](https://obsidian.md/plugins?search=BRAT#)
2. ➕ Add this repository with *« Add Beta plugin »*:  
   `https://github.com/Atelier-Recherche/more-arrows`

> **Plugin ID**: `more-arrows`

> 💡 Our plugins may be pending Obsidian catalogue approval; BRAT lets you try them now. See also 🌐 [l’Atelier](https://atelier.atechnologie.fr/).

---

## ✏️ Usage

### Drawing arrows

Type `{arrow-id|color}` to mark the **start** of an arrow, e.g. `{my-arrow|#1e90ff}`.

Then type `{arrow-id}` elsewhere to mark the **end** of the arrow: here `{my-arrow}`.

An arrow is drawn from start to end along the margin.

```
Lorem ipsum dolor sit amet, consectetur {my-arrow|#1e90ff} adipiscing elit. Tempus tortor ac, commodo purus.

Morbi et lacus suscipit, dignissim purus at, dapibus augue. {my-arrow} Aliquam non lectus varius.
```

<img width="450" src="./screenshots/drawing-arrows.png" alt="Drawing arrows" />

---

### Diagonal arrows

For a **diagonal** arrow, add `|diagonal` at the start, e.g. `{my-arrow2|#ff5555|diagonal}`.

```
Lorem ipsum dolor sit amet, consectetur {my-arrow2|#ff5555|diagonal} adipiscing elit. Tempus tortor ac, commodo purus.

Morbi et lacus suscipit, dignissim purus at, dapibus {my-arrow2} augue. Aliquam non lectus varius.
```

<img width="450" src="./screenshots/diagonal.png" alt="Diagonal arrows" />

---

### Straight arrows

For a **straight** line between start and end (without following the margin), add `|straight` at the start, e.g. `{my-arrow3|#1e90ff|straight}`.

```
Lorem ipsum dolor sit amet, consectetur {my-arrow3|#1e90ff|straight} adipiscing elit. Tempus tortor ac, commodo purus.

Morbi et lacus suscipit, dignissim purus at, dapibus {my-arrow3} augue. Aliquam non lectus varius.
```

---

### Multiple arrows

Use **different identifiers** for several arrows, e.g. `{other-arrow|orange}`:

```
Lorem ipsum dolor sit amet, {other-arrow|orange} consectetur adipiscing elit. {my-arrow3}

Morbi et lacus suscipit, dignissim purus at, dapibus augue. Aliquam non lectus varius, tempus tortor ac, commodo purus. {other-arrow}
```

<img width="450" src="./screenshots/more-arrows.png" alt="Multiple arrows" />

---

### Multi-arrows

The same start can have **several ends**: an arrow is drawn to each matching `{id}`.

```
Lorem ipsum dolor sit amet, {multi|limegreen} consectetur adipiscing elit.

Morbi et lacus suscipit, dignissim purus at, dapibus augue. Aliquam non lectus varius, tempus tortor ac, commodo purus. {multi}

Pellentesque posuere ex non facilisis bibendum. Integer iaculis dolor dignissim, ultrices ligula eu, malesuada metus. {multi}
```

<img width="450" src="./screenshots/multi-arrows.png" alt="Multi-arrows" />

---

### Margin arrows: Auto-Track & manual lane position

By default, omitting a track number enables **Auto-Track**: MoreArrows automatically assigns non-overlapping margin lanes (`0`–`30`) for overlapping margin arrows in both Live Preview and Reading View.

To pin a **margin** arrow to a fixed horizontal lane, specify an integer between **0** and **30** with `|track` or `|track=<0..30>`, e.g. `{my-arrow|blue|10}` or `{my-arrow|blue|track=0}`.

```
Lorem ipsum dolor sit amet, {first|dodgerblue|20} consectetur adipiscing elit. {second|limegreen|10}

Morbi et lacus suscipit, dignissim purus at, dapibus augue. {third|tomato} Aliquam non lectus varius, tempus tortor ac, commodo purus.

Pellentesque posuere {third} ex non facilisis bibendum. {second}
Integer iaculis dolor dignissim, ultrices ligula eu, malesuada metus. {first}
```

<img width="450" src="./screenshots/adjusting-margin-arrows.png" alt="Margin arrow horizontal position" />

---

### Line styles & arrow labels (V2)

- **Line styles**: add `|style=dashed` or `|style=dotted` (`solid` is the default).
- **Arrow labels**: add `|label=Your text` (or `|label:Your text`) to any arrow type.
- **Label orientation**: add `|vertical` / `|horizontal` (or `|orient=vertical` / `|orient=horizontal`) to override the default orientation (configured in Settings for margin arrows; horizontal by default for diagonal and straight arrows).

```
Main feed {flow1|#1e90ff, #60a5fa|straight,box|style=solid|label=24V DC}Control Relay{/flow1}

Fault path {alarm1|#ef4444|margin|style=dashed|label=Trip|vertical} ... {alarm1}

Cross-ref {ref1|#a855f7|diagonal|style=dotted|label=See note} ... {ref1}
```

---

### Quick Insert, Presets, Focus & Atomic Edit/Delete (V2)

Available from the Command Palette (`Cmd/Ctrl + P`) and pinnable to the Obsidian Mobile Toolbar:

- **Insert arrow (Quick Insert)** — modal with auto-incrementing IDs (`a1`, `a2`, …), color swatches, line styles, labels, and 1-click **Preset Chips** (manage custom presets in Settings; deleting all presets persists an empty list across reload, and *Reset Default Presets* restores defaults).
- **Insert matching arrow end** — inserts the matching `{id}` (or `{id|box}...{/id}`) for the most recent pending start tag in one tap.
- **Wrap selection as arrow box** — opens Quick Insert pre-configured for `box` mode.
- **Edit arrow (Update start & ends)** — updates styles, labels, box mode, or renames an arrow ID across the start tag, all matching end tags, and `{/id}` closings in a **single atomic Undo/Redo step** (uses CodeMirror 6 `cm.dispatch`; fails closed with a notice and makes no partial edits if `cm.dispatch` is unavailable).
- **Delete arrow (Remove start & ends)** — removes all tags for an arrow in a **single atomic Undo/Redo step** while preserving box inner text verbatim (fails closed with a notice if CodeMirror 6 `cm.dispatch` is unavailable).
- **Hover / Tap-to-Focus** — hovering (desktop) or tapping (mobile) an arrow path, label, endpoint dot, or box highlights that arrow pair and dims other arrows without blocking text selection.

---

### Boxes and linked text

You can wrap a piece of text in a **border** and start the arrow from the **bottom center** of the box toward the **top center** of the target (as with other arrow types).

- **Start with box**: add the `box` subtype to the arrow type, e.g. `straight,box`, `diagonal,box`, or just `box` for a margin arrow.
- **Close**: `{/id}` ends the box; all text **between** the end of the opening tag and this marker is inside the box.
- **End with box**: for the **arrival** to also be a box, use `{id|box}` as the arrow end (without repeating all start details), then `{/id}` to close.

**Two colors** (comma-separated): the **first** colors the arrow, the **second** the box border. Example: `{id|#1e90ff40, #fff|straight,box}`.

If the end `{id|box}` does not specify a border color, it **reuses the start border color** (the second color if you gave two), otherwise the arrow color.

Minimal example (two boxes linked with the same id):

```
test phrase {arrow3|#1e90ff40, #fff|straight,box} text to wrap {/arrow3} test

test phrase {arrow3|box} text to wrap {/arrow3} test
```

`{/id}` tags are hidden in display (except when the cursor is on them for editing). The ● endpoints are hidden when the id is in box mode.

---

### Arrowheads

- Add a head at the **start**: `|arrow` on the start tag.
- Remove the head at the **end**: `{id|no-arrow}` on the end tag.

```
Lorem ipsum dolor sit amet, {double|#3d6eff|arrow} consectetur adipiscing elit.

Morbi et lacus suscipit, {double} dignissim purus at, dapibus augue. {line|#9d6efa} Aliquam non lectus varius, tempus tortor ac, commodo purus.

Pellentesque posuere ex non facilisis bibendum. {line|no-arrow}
```

<img width="450" src="./screenshots/arrowheads.png" alt="Arrowheads" />

---

### Navigating between arrows

When the cursor is **outside** `{…}` syntax, identifiers are shown as a small ● circle for a cleaner look.

Clicking a ● scrolls the editor to the **next matching identifier**, useful in long notes.

---

## 📘 Full syntax

**Arrow start** — supports both **key-value** (`key=value`, V2 recommended) and **positional** (V1 backward-compatible) options inside `{id|...}`:

| Field / Key | Positional / Key-Value Forms | Description |
| :--- | :--- | :--- |
| `id` | First segment | Unique string linking start and end(s). |
| `color` | `color=<css[,boxCss]>` or positional CSS color(s) | CSS color (`red`, `#1e90ff`, user-defined color). For boxes: two comma-separated colors for **arrow**, then **box border** (e.g. `#1e90ff, #60a5fa`). |
| `type` | `type=<margin\|diagonal\|straight[,box]\|box>` or bare keyword | Arrow geometry and optional `box` mode. Default: `margin`. |
| `track` | `track=<0..30>` or integer `0`–`30` | Pins a **margin** arrow lane manually. Omitting it enables **Auto-Track** (automatic lane allocation). |
| `opacity` | `opacity=<0..1>` or decimal `(0, 1)` | Opacity between 0 and 1 (e.g. `0.6`). Default: `1`. |
| `head` | `head=arrow\|no-arrow` or `arrow` / `no-arrow` | Controls arrowhead at the **start** tag. Default: `no-arrow`. |
| `style` | `style=solid\|dashed\|dotted` | SVG stroke pattern. Default: `solid`. |
| `label` | `label=<text>` or `label:<text>` | Optional text label rendered along the arrow. |
| `orient` | `orient=vertical\|horizontal` or `vertical` / `horizontal` | Label text orientation override. |

> Unrecognized `key=value` options are safely ignored instead of being interpreted as CSS colors. Tokens inside fenced code blocks (`` ``` `` / `~~~`), inline code (`` ` ``), inline math (`$...$`), and block math (`$$...$$`) are automatically ignored.

**Arrow end**:

- `{id}` — classic end (with arrowhead).
- `{id|no-arrow}` — end without arrowhead.
- `{id|box}` — end that opens a **box**; text until `{/id}` is framed.
- `{id|box|#color}` / `{id|box|no-arrow}` / `{id|box|no-arrow|#color}` — box end with optional border color override and/or `no-arrow`.

**Box close**: `{/id}` — closes the box opened by a start or end in `box` mode.

An arrow is drawn from the start to **all** matching ends with the same id.

---

## ⚠️ Limitations

- **Source mode** displays raw `{...}` Markdown syntax without drawing SVG arrows; switch to **Live Preview** or **Reading View** to view rendered arrows.
- Multi-tag **Edit arrow** and **Delete arrow** commands require a single CodeMirror 6 transaction (`cm.dispatch`) and fail closed without partial edits in unsupported editor environments.
- Arrows connect endpoints within the same note (cross-note connections are planned in V3 Phase 5).

---

## 🤝 Contributing

Contributions and PRs are welcome.

---

## 📜 Provenance

This repository is maintained by [l'Atelier](https://atelier.atechnologie.fr/) and builds on the original [Arrows](https://github.com/artisticat1/arrows) plugin by **artisticat1** (MIT licence). The original author is credited as a contributor of the upstream project.

> **Obsidian catalogue**: if you submit this plugin to the community catalogue, Obsidian’s fork policy may require written consent from the original author, or proof they are unreachable and inactive for 6 months.

---

## 📦 Obsidian catalogue

| Item | Detail |
| --- | --- |
| **Plugin ID** | `more-arrows` |
| **Repository** | [github.com/Atelier-Recherche/more-arrows](https://github.com/Atelier-Recherche/more-arrows) |
| **Licence** | MIT — [LICENSE](LICENSE) |
| **Network** | no |
| **Release** | `.\Release-Plugin.ps1` |

---

## 🙏 Acknowledgements

MoreArrows V2 renders arrows using a **container-scoped native SVG overlay** (replacing the original `leader-line` rendering layer from the upstream [Arrows](https://github.com/artisticat1/arrows) plugin).

---

## 🔗 Resources

| | |
| --- | --- |
| 🌐 **l'Atelier** | [atelier.atechnologie.fr](https://atelier.atechnologie.fr/) |
| 📦 **Repository** | [github.com/Atelier-Recherche/more-arrows](https://github.com/Atelier-Recherche/more-arrows) |
| 🔌 **Obsidian** | [obsidian.md](https://obsidian.md/) |
| 📐 **V2 Technical Design** | [docs/technical-design-v2.md](docs/technical-design-v2.md) |
| 🧭 **V3 Technical Design** | [docs/technical-design-v3.md](docs/technical-design-v3.md) |
| 🔗 **Anchor Identity Contract** | [docs/anchor-identity-contract.md](docs/anchor-identity-contract.md) |
| 🛠️ **Build & Deploy Guide** | [docs/build-and-deploy.md](docs/build-and-deploy.md) |

---

<div align="center">

<sub><a href="README.md">🇫🇷 Français</a> · 🇬🇧 English · <a href="README.de.md">🇩🇪 Deutsch</a> · <a href="README.es.md">🇪🇸 Español</a> · MoreArrows — <a href="https://atelier.atechnologie.fr/">l'Atelier</a></sub>

</div>
