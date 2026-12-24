# Bundled font

`CaskaydiaCove Nerd Font Mono`, from
[Nerd Fonts v3.5.1](https://github.com/ryanoasis/nerd-fonts/releases/tag/v3.5.1)
— the Cascadia Code family patched with the icon sets a shell prompt draws.

Bundled rather than left to the device because the Android webview only sees
system fonts: a name it cannot resolve falls through to the next entry in the
stack, silently. On desktop the locally installed copy is preferred anyway —
see the `local()` entry in the `@font-face` rules.

The **Mono** variant on purpose: its icons are narrowed to one cell, so a
prompt does not shift the columns of everything after it.

Each weight comes in two files. `-text` holds the characters the application
writes itself and the ones European names need: 43 KB instead of 1.2 MB, which
is what a phone downloads on its first visit. The whole font is fetched when a
prompt draws an icon. The ranges are in `src/routes/layout.css`; after changing
them, or the font, cut the `-text` files again:

```sh
pnpm dlx --package subset-font@2.10.0 -c 'node scripts/subset-fonts.mjs'
```

Regular and Bold only. A terminal renders bold for ANSI bright text; italic is
rare enough in a shell not to be worth another 1.3 MB.

Licensed under the SIL Open Font License 1.1 — see
`LICENSE-CaskaydiaCove.txt`. Redistribution is permitted; the licence must
travel with the files, which is why it sits here rather than in a build script.
Its reserved name is "Cascadia Code", which neither the patched font nor the cut
one uses.
