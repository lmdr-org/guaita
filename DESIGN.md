---
name: Guaita
description: k9s reborn for the thumb. One terminal grid on the phone, the desktop and the shell.
colors:
  prompt-cyan: "oklch(0.83 0.125 220)"
  failing-red: "oklch(0.7 0.19 25)"
  watch-amber: "oklch(0.88 0.14 90)"
  clear-green: "oklch(0.82 0.14 145)"
  moving-violet: "oklch(0.76 0.15 310)"
  night-ground: "#0b0f12"
  pane-ground: "#0f1418"
  popover-ground: "#12181d"
  sidebar-ground: "#090c0f"
  muted-ground: "oklch(0.225 0.011 240)"
  terminal-ink: "oklch(0.9 0.01 240)"
  dim-ink: "oklch(0.67 0.014 240)"
  rule: "oklch(0.33 0.014 240)"
  ghost-cell: "oklch(0.3 0.012 240)"
  ghost-ink: "oklch(0.52 0.012 240)"
  paper-ground: "#f4f6f8"
  paper-pane: "#fbfcfd"
  print-ink: "oklch(0.22 0.015 240)"
  deep-cyan: "oklch(0.5 0.115 228)"
typography:
  display:
    fontFamily: "'CaskaydiaCove Nerd Font Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
    fontSize: "2.5rem"
    fontWeight: 700
    lineHeight: 1
    fontFeature: "'calt' 0, 'tnum' 1"
  headline:
    fontFamily: "'CaskaydiaCove Nerd Font Mono', ui-monospace, monospace"
    fontSize: "1.25rem"
    fontWeight: 700
    lineHeight: 1.4
  title:
    fontFamily: "'CaskaydiaCove Nerd Font Mono', ui-monospace, monospace"
    fontSize: "0.8125rem"
    fontWeight: 700
    lineHeight: "1.25rem"
  body:
    fontFamily: "'CaskaydiaCove Nerd Font Mono', ui-monospace, monospace"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.43
  label:
    fontFamily: "'CaskaydiaCove Nerd Font Mono', ui-monospace, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.33
  label-caps:
    fontFamily: "'CaskaydiaCove Nerd Font Mono', ui-monospace, monospace"
    fontSize: "0.75rem"
    fontWeight: 700
    letterSpacing: "0.05em"
  micro:
    fontFamily: "'CaskaydiaCove Nerd Font Mono', ui-monospace, monospace"
    fontSize: "0.6875rem"
    fontWeight: 400
    lineHeight: 1
rounded:
  none: "0px"
  hairline: "0.075rem"
  cell: "2px"
spacing:
  cell-gap: "2px"
  xs: "6px"
  sm: "10px"
  md: "12px"
  lg: "24px"
  target: "44px"
components:
  pane:
    backgroundColor: "{colors.night-ground}"
    rounded: "{rounded.none}"
    padding: "12px 0 0"
  pane-title:
    backgroundColor: "{colors.night-ground}"
    textColor: "{colors.prompt-cyan}"
    typography: "{typography.title}"
    padding: "0 6px"
  cursor-row:
    backgroundColor: "{colors.prompt-cyan}"
    textColor: "{colors.night-ground}"
    height: "60px"
    padding: "0 12px"
  cursor-row-desktop:
    backgroundColor: "{colors.prompt-cyan}"
    textColor: "{colors.night-ground}"
    height: "40px"
    padding: "0 24px"
  keycap:
    backgroundColor: "{colors.pane-ground}"
    textColor: "{colors.prompt-cyan}"
    rounded: "{rounded.cell}"
    height: "1.375rem"
    padding: "0 5px"
  keybar-key:
    backgroundColor: "{colors.pane-ground}"
    textColor: "{colors.terminal-ink}"
    rounded: "{rounded.cell}"
    height: "44px"
    padding: "0 8px"
  keybar-key-active:
    backgroundColor: "{colors.prompt-cyan}"
    textColor: "{colors.night-ground}"
  prompt-key:
    backgroundColor: "{colors.prompt-cyan}"
    textColor: "{colors.night-ground}"
    rounded: "{rounded.cell}"
    height: "44px"
    width: "56px"
  button-primary:
    backgroundColor: "{colors.prompt-cyan}"
    textColor: "{colors.night-ground}"
    typography: "{typography.body}"
    height: "36px"
    padding: "0 12px"
  button-outline:
    backgroundColor: "{colors.night-ground}"
    textColor: "{colors.terminal-ink}"
    height: "36px"
    padding: "0 12px"
  button-outline-hover:
    backgroundColor: "{colors.muted-ground}"
  segment-active:
    backgroundColor: "{colors.prompt-cyan}"
    textColor: "{colors.night-ground}"
    rounded: "{rounded.cell}"
    height: "40px"
    padding: "0 10px"
  tab-active:
    backgroundColor: "{colors.prompt-cyan}"
    textColor: "{colors.night-ground}"
    rounded: "{rounded.cell}"
    padding: "4px 8px"
  filter-input:
    backgroundColor: "{colors.night-ground}"
    textColor: "{colors.terminal-ink}"
    rounded: "{rounded.cell}"
    height: "40px"
    padding: "0 10px"
  status-line:
    backgroundColor: "{colors.night-ground}"
    textColor: "{colors.terminal-ink}"
    height: "44px"
    padding: "0 8px"
  dock:
    backgroundColor: "{colors.night-ground}"
    textColor: "{colors.dim-ink}"
    typography: "{typography.micro}"
    height: "56px"
---

# Design System: Guaita

## Overview

**Creative North Star: "Terminal Native"**

The whole application is one terminal grid. Every glyph is set in the shell's own face, CaskaydiaCove Nerd Font Mono, so the UI and the embedded xterm share one face and one cell. Panes are drawn as 1px box rules with their title set into the top rule, the way k9s prints ` Pods(all)[116] `. The palette is the xterm-256 set a k9s user already reads without thinking: cyan for the prompt and the cursor, red for failing, yellow for watch, green for clear, violet for moving. Selection is reverse video. Actions are keycaps.

It is dense the way a terminal is dense: small type, square cells, few surfaces, and every figure printed with what it is. Dark is the default because the scene is on-call: a phone at night, eyes adjusted to the dark. The light theme is the same grid printed on cool paper, with every ink deepened to hold contrast. Motion is almost absent. Only three things move: the blinking block cursor, the keycap bar stepping up from the dock, and the cursor row snapping onto a row.

The world rejects the shadcn card stack it replaced. There are no rounded cards, no pill badges and no soft greys-on-greys. Depth comes from a 1px rule and a small step in ground tone.

**Key Characteristics:**
- One monospace face for everything, Regular and Bold only, ligatures off, tabular numerals.
- Panes are 1px box rules with the title set into the top rule, in prompt cyan.
- Five inks, each meaning one cluster state, always paired with a printed word.
- Zeros are drawn as unlit ghost cells, never hidden.
- Selection, active tabs and active segments use reverse video: a cyan ground with night ink.
- Keycaps with a heavier bottom edge for every pressable action.
- Square corners (0 to 2px), flat surfaces, one shadow in the whole system.

## Colors

A near-black cool ground with five saturated terminal inks. Each ink stands for a state, not a brand.

### Primary
- **Prompt Cyan** (xterm 81): the prompt, the cursor, the selection, pane titles, keycap letters, the active dock slot, focus rings, and the lit cells of a meter at rest. In light mode it deepens to **Deep Cyan** (5.4:1 on paper).

### Secondary
- **Failing Red** (xterm 203): failing resources, the lost freshness phase, a meter at or above 90%, destructive actions. Also the logo's pupil when discovery fails.
- **Watch Amber** (xterm 221): watch findings, warning events, the stale phase, a meter at or above 75%, usage past its request.
- **Clear Green** (xterm 114): the live phase, "all clear", the status cell of a healthy row. A healthy row's status *word* stays in dim ink: when everything is fine, green only marks the cell and does not print the word.
- **Moving Violet** (xterm 177): rollouts and anything progressing. It gets its own ink because a rollout in flight is something you watch, not something you fix.

### Neutral
- **Night Ground** (dark default page ground) with three tonal steps: **Pane Ground** for cards and keycaps, **Popover Ground** for sheets, the KeyBar and menus, and **Sidebar Ground** one step darker for the desktop rail.
- **Muted Ground**: hover fill on rows, outline buttons and inactive segments.
- **Terminal Ink**: primary text.
- **Dim Ink** (xterm 245, 6.5:1): secondary text, metadata lines, dock labels, units.
- **Rule**: every pane border, divider, status-line and dock edge, and the scrollbar thumb.
- **Ghost Cell / Ghost Ink**: unlit meter cells, and the colour of a zero count.
- **Paper Ground / Paper Pane / Print Ink**: the light theme's ground, pane and text. Each dark ink has a deepened twin (in `src/routes/layout.css`).

### Named Rules
**The Five Inks Rule.** Red, amber, green, violet and cyan each mean exactly one thing (failing, watch, clear, moving, prompt/cursor). Never use an ink for decoration or emphasis. If nothing is in that state, the ink does not appear.

**The Word-And-Ink Rule.** Every status carries its printed label next to its lit cell. The colour is how you find it and the word is what you read. Never show a coloured dot, cell or bar without the word or value beside it.

**The Ghost Cell Rule.** A zero or an empty scale is drawn unlit, in Ghost Cell or Ghost Ink, and never hidden. "Checked, nothing there" must look different from "not measured".

## Typography

**Display Font:** CaskaydiaCove Nerd Font Mono (with ui-monospace, SF Mono, Menlo, Consolas, monospace)
**Body Font:** CaskaydiaCove Nerd Font Mono
**Label/Mono Font:** CaskaydiaCove Nerd Font Mono

**Character:** One face, the terminal's own. It is bundled as Regular and Bold with `font-display: block` so that xterm measures its cell once and the grid lines up with the text. Contextual alternates and ligatures are off so `->` stays two characters and identifiers read exactly as `kubectl` prints them. Numerals are tabular everywhere.

### Hierarchy
- **Display** (700, 2.5rem, 3rem from md, line-height 1): only the verdict counters on Health. Zero counts use Ghost Ink.
- **Headline** (700, 1.25rem): the view title printed k9s-style, `Pod(all)[116]`. The kind is in cyan and the scope and count are in Dim Ink at 1rem regular.
- **Title** (700, 0.8125rem, 1.25rem line): pane titles set into the top rule, in cyan. A bracketed count follows in Dim Ink at regular weight.
- **Body** (400, 0.875rem): row names (Bold on phone rows, Regular on desktop grid rows), paragraph text, menu items.
- **Label** (400/700, 0.75rem): metadata lines, status words (Bold, in the state's ink), meter values, freshness phase.
- **Label Caps** (700, 0.75rem, 0.05em tracking, uppercase): only the word attached to a verdict counter, and desktop table column headers at 0.6875rem.
- **Micro** (400, 0.6875rem): dock labels and KeyBar action labels.

### Named Rules
**The One Face Rule.** CaskaydiaCove Nerd Font Mono for every glyph, Regular (400) and Bold (700) only. Hierarchy comes from size, weight and ink, never from a second family. Weights of 500 render as Regular and 600 as Bold. Specify 400 or 700.

**The Lowercase Voice Rule.** The UI speaks like CLI output: pane titles, dock labels, phases, buttons and segments are lowercase (`failing`, `capacity`, `live`, `refresh`). Uppercase is only for verdict counter words and column headers.

## Layout

One shell, two shapes, switched at `md` (768px). Below it, the phone shape has a sticky 44px status line on top, one column of at most 42rem, and a fixed 56px dock at the bottom in thumb reach. Content pads for the dock and safe areas. From `md` up, the desktop shape has a 48px status line, a 15rem sidebar (the `:` go-to field, destinations, and a `pinned` pane) and a full-width column. At `lg` (1024px), Health splits into the findings column and a sticky 24rem capacity column.

The rhythm is tight and cell-based. Page gutters are 12px on a phone and 24px on a desktop. Panes and sections stack 24px apart. Rows inside panes are padded 12px across and 10px down. List rows are fixed at 60px on a phone (two lines: name, then metadata) and 40px on a desktop (one aligned grid, with column headers only where the columns actually align). Every pressable target is at least 44px high on a phone, including KeyBar keys, the prompt key and filter controls. Meters are 24 cells with a 2px gap, a fixed scale so two meters compare by eye.

The status line always prints scope (`ctx`, `ns`) and the freshness phase (`live` / `stale` / `lost`) on every screen. Each page owns its own scrolling inside a bounded `h-dvh` shell. Nothing depends on hover. There is no pull-to-refresh and no overscroll.

**The Thumb Rule.** Primary navigation and the prompt live at the bottom on a phone. Actions for a row appear in the KeyBar directly above the dock, never at the top of the screen.

## Elevation & Depth

Flat. Depth is a 1px Rule plus a one-step change in ground tone: night ground, then pane ground, then popover ground, with the sidebar one step darker. Panes do not float. They are drawn frames on the same plane as the page.

### Shadow Vocabulary
- **KeyBar lift** (`box-shadow: 0 -12px 24px -12px rgb(0 0 0 / 0.5)`): only on the KeyBar, which slides up over the list. It is paired with a 2px cyan top rule.

### Named Rules
**The Drawn Frame Rule.** Surfaces are separated by rules, not shadows. A new surface gets a 1px Rule border and, if it overlays content, the next ground step. The KeyBar lift is the only shadow, and it exists because that sheet moves over live rows.

**The Keycap Is Structure Rule.** A keycap's heavier bottom edge (2px, or 3px on the prompt key) is a border, not a shadow. Pressing collapses it to 1px and shifts the key down 1px.

## Shapes

Square cells. Panes, rows, alerts, skeletons and the status line have 0 radius. Keycaps, the prompt key, KeyBar keys, inputs, segments, tabs and sidebar items use a 2px cell radius. The theme base radius is 0.075rem (1.2px), and every scaled radius step stays under about 3px. Status markers are 8px solid squares, never dots. Meter cells are flat rectangles with a 2px gap. Empty states use a dashed 1px Rule. The logo is an eye whose iris is the Kubernetes heptagon and whose pupil is a block cursor.

**The Square Cell Rule.** Corners are 0 to 2px. Circles and pills do not belong in the grid. A status is a square cell, a selection is a full-width band, and a control is a keycap.

## Components

### Panes (cards)
The box-drawn frame of a TUI.
- **Corner Style:** square (0).
- **Border:** 1px Rule. The title sits on the top rule, offset 10px from the left, with 6px of ground on each side so the rule seems to stop around it.
- **Background:** Night Ground by default. The pane's ground can be set per context (the sidebar pane uses Sidebar Ground), and the title always takes the same ground.
- **Internal Padding:** 12px top clearance for the title. Rows inside run edge to edge at 12px across and 10px down.
- **Title:** Title style in cyan (or the state's ink for finding panes), plus a `[count]` in Dim Ink.

### Cursor Row (signature)
The reverse-video cursor. On a phone a long-press puts it on a row. On a desktop j/k and the arrow keys move it.
- **Style:** full-width Prompt Cyan ground. Every child ink turns Night Ground, including the status cell.
- **Motion:** 100ms colour snap. Rows have a 1px Rule bottom edge at 60% opacity.
- **Resting rows:** the name is in its state's ink when not clear, metadata in Dim Ink. Hover and press fill with Muted Ground.
- Finding rows on Health use the same idea on press: `active` turns the row cyan.

### KeyBar (signature)
The k9s hint row made pressable. It appears when the cursor is on a row.
- **Style:** Popover Ground, 2px cyan top rule, KeyBar lift shadow. A subject line (`>` in cyan, then the row name in Bold and its namespace in Dim Ink) sits above a row of keys.
- **Keys:** 44px high, 2px radius, 1px Rule border with a 2px bottom edge, Pane Ground. The key letter is 0.75rem Bold cyan over a Micro label. Hover turns the border cyan. Press gives a cyan ground and night ink, and the key sinks 1px.
- **Motion:** slides up from below over 140ms `cubic-bezier(0.2, 0.9, 0.3, 1)`. Removed under reduced motion.

### Keycaps
Inline key hints (`j` `k` move, `⏎` open, `/` filter, `:` go to, `⌘K`).
- 22px square minimum, 5px inline padding, 2px radius, 1px Rule border with a 2px bottom edge, Pane Ground, 0.75rem Bold cyan.

### Buttons
- **Shape:** near-square (the scaled base radius, about 3px at most).
- **Primary:** Prompt Cyan ground, Night Ground ink, 36px high, 12px inline padding. Hover drops to 85% opacity.
- **Outline:** transparent with a 1px Rule border. Hover fills with Muted Ground.
- **Ghost:** no border. Hover fills with Muted Ground.
- **Destructive:** Failing Red ink on a 10% (dark: 20%) red wash.
- **Press:** shifts down 1px. Text links and inline actions (`refresh`) are Dim Ink turning cyan on hover.

### Status (HealthBadge)
- An 8px solid square in the state's ink, followed by the status word in 0.75rem Bold in the same ink. For `ok`, the word is in Dim Ink. On the cursor row both turn Night Ground. The tone is always repeated for screen readers.

### Meters
- 24 flat cells, 10px high, 2px gap. Lit cells are cyan at rest, amber at 75% or above, red at 90% or above. The thresholds are hard steps, never a gradient. Unlit cells are Ghost Cell. Requests show as a 32% tint of the ink behind usage, or as a 1px foreground outline on the request cell in per-pod bars. The label is on the left in Dim Ink, the value on the right in Bold (inked only when not at rest).

### Inputs / Fields
- **Style:** 36 to 40px high, 1px Rule border, 2px radius, transparent ground. The list filter leads with a Bold cyan `/`, k9s's own filter key.
- **Focus:** the border turns cyan and the caret is Prompt Cyan. The global focus-visible style is a 1px cyan outline offset 1px.
- **Selection:** a 38% cyan wash under Terminal Ink.

### Segmented Control and Tabs
- **Segments:** state filters (`all 116`, `failing 0`, `ok 116`), 40px on a phone and 36px on a desktop, with a 1px gap. The active segment is reverse video. Inactive segments with a zero count use Ghost Ink. A nonzero `failing` count is inked red.
- **Tabs:** 2px radius. The active tab is reverse video, and inactive tabs are Dim Ink. Detail tabs double as keys (l logs, s shell, y yaml, d describe).

### Navigation
- **Status line:** 44px (48px desktop), Night Ground, 1px Rule bottom edge. From left to right: the logo (its pupil blinks while live and holds red when lost), `ctx`/`ns` pickers printed as `ctx **default**`, then the phase as an 8px square plus the word in its ink.
- **Dock (phone):** 56px, 1px Rule top edge, four destinations with lucide icons (20px, 1.75 stroke) over lowercase Micro labels. The active slot is cyan with a 2px cyan bar lit along the top rule. Inactive slots are Dim Ink.
- **Prompt key:** the centre of the dock is not a destination but `:`. It is 56 by 44px, a solid cyan keycap with a 3px bottom edge, holding a 1.625rem Bold `:` in Night Ground. It opens the command palette, as does `:` or ⌘K on a keyboard.
- **Sidebar (desktop):** 15rem wide on Sidebar Ground with a 1px Rule right edge. At the top is a `: go to… ⌘K` field. Items are 32px high with a 2px radius, and the active item is reverse video. Pinned kinds sit in a pane titled `pinned` with their `:alias` in Dim Ink.
- **Command palette:** items are highlighted in reverse video, with secondary hints at 75% of the cursor ink.

### Motion
- **Blink:** the block cursor (`_` after "probing…", "watching…", and the logo pupil) runs 1.1s `steps(1, end)`, hard on and hard off with no fade. It stops under reduced motion.
- There is no other decorative motion. Spinners appear only on an explicit refresh.

## Do's and Don'ts

### Do:
- **Do** set every glyph in CaskaydiaCove Nerd Font Mono at 400 or 700, with ligatures off and tabular numerals.
- **Do** frame grouped content as a pane: a 1px Rule border with its lowercase title set into the top rule in cyan, followed by a `[count]` in Dim Ink.
- **Do** show selection, active tabs, active segments and active nav items as reverse video (Prompt Cyan ground, Night Ground ink).
- **Do** print every status as an 8px square cell plus its word, in the same state ink.
- **Do** draw zeros and empty scales in Ghost Ink or Ghost Cell instead of hiding them.
- **Do** shape pressable actions as keycaps with a heavier bottom edge that collapses on press, with the shortcut letter in cyan.
- **Do** keep every phone target at least 44px high and keep row actions in the KeyBar above the dock.
- **Do** use the typed terminal characters the world is made of (`:` prompt, `/` filter, `>` subject, `[n]` counts, `_` cursor) as native UI.
- **Do** keep light mode as the same grid on Paper Ground, with each ink deepened to hold at least 4.5:1 at text size.

### Don't:
- **Don't** use rounded cards, pill badges, circular status dots or corners above 2px.
- **Don't** separate surfaces with shadows. Use a 1px Rule and a ground step. The KeyBar lift is the only shadow.
- **Don't** use a state ink (red, amber, green, violet) for anything but that state, and don't show a colour without its word or value.
- **Don't** fill meters with gradients or smooth bars. Use 24 cells with hard threshold steps.
- **Don't** introduce a second typeface or intermediate weights (500, 600) expecting a distinct cut.
- **Don't** hide a zero count or collapse an empty meter.
- **Don't** add decorative animation. Only the blink, the 140ms KeyBar step and the 100ms cursor snap move.
- **Don't** make any interaction depend on hover.
