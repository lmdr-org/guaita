# Contributing

Thank you for looking. A bug report that says what the screen showed, and what
`kubectl` says about the same object, is already a contribution. Please remove
the names of your cluster before pasting anything.

For more than a small fix, open an issue first: it is quicker to agree on the
idea than on the code. Flaws go through [SECURITY.md](SECURITY.md) instead.

## Setting up

Node 24 and pnpm. No cluster is needed: the demo carries one.

```sh
pnpm install
pnpm demo        # http://localhost:5173
```

`pnpm dev` runs against a real cluster, from the `KUBECONFIG` of a `.env` file;
[`.env.example`](.env.example) describes every setting.

## Before a pull request

```sh
pnpm lint        # pnpm format fixes it
pnpm check
pnpm test
```

If you touched the screen, look at it at 390 pixels wide and on a desktop, by
day and by night. `node scripts/try-demo.mjs <address>` plays the demo through
in a real browser.

## What the code holds to

- **Say what is not known.** What could not be read is never counted as healthy.
- `src/lib/kube/` imports neither `$app/*` nor `@tauri-apps/api`: the same code
  runs in the browser, on the phone and in the tests.
- Lists come from the apiserver's own table columns. No kind has a view of its
  own there, so custom resources work like the rest.
- **The demo is invented.** A test checks its names, hosts and addresses against
  `src/lib/demo/vocabulary.ts`. Never paste anything from a real cluster.
- [`DESIGN.md`](DESIGN.md) decides how it looks.

Commits follow [Conventional Commits](https://www.conventionalcommits.org): what
changed in the title, why in the body. What you send is published under the
[licence](LICENSE) of this repository.
