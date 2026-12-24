# Guaita

A Kubernetes dashboard for the phone you have on you when something breaks. It
says first what is wrong, then what is full, and only then lets you browse.

_Guaita_ is Catalan for a lookout, and is said /ˈɡwajtə/, close to “GWY-tuh”.

The same application runs in a browser, as an Android application and on a Linux
desktop.

|                                                                                         |                                                                                      |                                                                         |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| ![The home screen on a phone: 14 failing, 5 to watch, then the list](docs/img/home.png) | ![A pod in CrashLoopBackOff, with the reason and what to check](docs/img/ledger.png) | ![A cluster with nothing wrong, in the light theme](docs/img/clear.png) |

## Try it without a cluster

You need Node 24 and [pnpm](https://pnpm.io/installation).

```sh
git clone https://github.com/lmdr-org/guaita.git
cd guaita
pnpm install
pnpm demo                   # http://localhost:5173
```

The demo is a small apiserver that lives in the page: an invented ferry company,
nine things wrong with it, and controllers that react. Raise a memory limit in
the YAML editor and the pod really does come back. Nothing leaves the browser.

`pnpm build:demo` writes the same thing to `build-demo/`, a folder any static
host can serve (`DEMO_BASE=/path` when it is not the root of a domain).

One simplification to know about: the Flux of the demo does not undo what you
change by hand. A real one would, at its next reconciliation.

## Try it on your cluster

From the same folder, with a kubeconfig that works with `kubectl`:

```sh
pnpm install
pnpm build
HOST=127.0.0.1 PORT=3000 KUBECONFIG=~/.kube/config node server.js
```

Open <http://localhost:3000>. The application has your rights, so it can do what
`kubectl` can: scale, restart, delete, edit. Keep `HOST=127.0.0.1`: whoever
reaches this port acts as you.

If something is missing — metrics-server, Flux, cert-manager, the right to read a
kind — the screen says so. It never counts what it could not read as healthy.

## Install it in the cluster

The image is `ghcr.io/lmdr-org/guaita`, for amd64 and arm64. Pick one of the two
folders of [`deploy/`](deploy): both use it. To run your own build instead,
`docker build -t … .` and change the name in `deploy/local/kustomization.yaml`.

**For yourself, read-only.** No Ingress, no sign-in, and no Secret can be read.
You reach it with a port-forward:

```sh
kubectl apply -k deploy/local
kubectl -n guaita port-forward svc/guaita 3000:80
```

**For several people, or from a phone.** Something has to say who is there:
Guaita has no accounts of its own. Put it behind a sign-in proxy that adds the
user and their groups to each request — oauth2-proxy, Authelia and authentik are
known by name, any other by the names of its headers. Guaita then impersonates
that person: their own RBAC answers, and the audit log carries their name.

`deploy/shared` is an example with Traefik and oauth2-proxy. Read it before
applying it, and replace the names, the host and the groups:

```sh
kubectl kustomize deploy/shared     # what it would create
kubectl apply -k deploy/shared
```

Three things hold this up, and none is optional:

- the **NetworkPolicy**: the headers are believed, so only the proxy may reach
  the pod;
- **`resourceNames`** in the ClusterRole: the account may only impersonate the
  people and groups you list, never `system:masters`;
- **`IMPERSONATE_GROUPS`**: the same groups. The apiserver refuses a request
  whole when it names a single one the account may not impersonate.

All the settings are described in [`.env.example`](.env.example).

## The phone and the desktop application

The native application talks to the apiserver directly, with no server in
between. That is the point: a dashboard hosted in the cluster goes down with it.

It reads `~/.kube/config` on a desktop, or a kubeconfig you import. A phone can
also be **paired** from the web version: the settings show a QR code, the phone
scans it and gets a token that expires and can only act as you. See
`PAIRING_ENABLED` in [`.env.example`](.env.example).

There is no package to download yet: it is built from here, with
[what Tauri needs](https://v2.tauri.app/start/prerequisites/).

```sh
pnpm tauri dev              # desktop
pnpm tauri android dev      # phone or emulator (needs ANDROID_HOME and NDK_HOME)
```

## What it shows

**The verdict.** Failing, to watch, moving. A count that is zero is still
printed, so "all clear" shows every check that ran, and a list the cluster
refused or cut short is named instead of being counted as healthy. Pods,
workloads, nodes, jobs, claims, Flux, cert-manager and external-secrets are
looked at; kinds the cluster does not have are skipped.

**Capacity.** CPU and memory against what is allocatable, live usage over
requests. Without metrics-server the panel falls back to requests and says it
does: a cluster can be 100% requested and 5% busy.

**Any kind, custom resources included,** in the columns the apiserver itself
declares: a live list, a detail with a diagnosis, logs, YAML, and a graph that
goes from a pod up to the Flux Kustomization that applied it and the Git
repository it came from.

**Actions:** scale, restart, delete, cordon, suspend and reconcile Flux, open a
shell, edit the YAML. Saving over a change somebody made in the meantime is
refused, and so is anything your RBAC does not allow: the screen says which.

The keys are those of k9s:

| Key                 | Where    | Does                                              |
| ------------------- | -------- | ------------------------------------------------- |
| `:` / ⌘K            | anywhere | the prompt: kinds, namespaces, contexts, commands |
| `/`                 | a list   | filter                                            |
| `j` `k` / arrows    | a list   | move the cursor                                   |
| `⏎` `l` `s` `y` `g` | a list   | open the row, or its logs, shell, YAML, graph     |
| `d` `l` `s` `g` `y` | a detail | switch tab                                        |
| `Esc`               | a detail | back to the list                                  |

On a phone the same actions are one long press away.

## Working on it

[`CONTRIBUTING.md`](CONTRIBUTING.md) says what the code holds to. A flaw is
reported in private: [`SECURITY.md`](SECURITY.md).

```sh
pnpm dev                    # against KUBECONFIG, from .env
pnpm check                  # types
pnpm test                   # unit tests, the demo's cluster included
pnpm lint
pnpm run test:rust
```

```
src/lib/kube/         types, API paths, discovery, health, sweeps
src/lib/transport/    how a request leaves: http.ts, tauri.ts
src/lib/demo/         a third transport, with a cluster behind it
src/lib/stores/       runes: watch, application state, home screen
src/lib/components/   the interface
src/routes/api/       web only: apiserver proxy, watch, logs, pairing
server/               shared with the WebSocket relay of the terminal
src-tauri/            the native side (kube-rs), Gradle project included
```

`src/lib/kube/` imports neither `$app/*` nor `@tauri-apps/api`. That rule is what
keeps one codebase from becoming two.

`vite.config.ts` picks the adapter: `adapter-node` for the web, because a browser
cannot reach the apiserver by itself (CORS, private CA, credentials); static
files for Tauri and for the demo.

`node scripts/try-demo.mjs <address>` plays the demo in a real browser, and
`node scripts/measure-home.mjs <address>` counts what the home screen downloads.

The visual rules are in [`DESIGN.md`](DESIGN.md).

## Licence

[Apache License 2.0](LICENSE). Copyright 2026 lmdr-org.

CaskaydiaCove Nerd Font Mono is bundled, under the SIL Open Font License: see
[`static/fonts`](static/fonts). The other work this repository contains is in
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
