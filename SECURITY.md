# Security

Guaita holds a credential to a Kubernetes cluster. A flaw in it is a way into
that cluster, so please report one privately.

## Reporting a vulnerability

Use GitHub's private reporting: the **Security** tab of this repository, then
[**Report a vulnerability**](https://github.com/lmdr-org/guaita/security/advisories/new).
Only the maintainers see it. Please do not open an issue or a pull request about
it first.

Say what you did, what happened, and which version or commit it was. Reproduce it
on a throwaway cluster if you can, and leave tokens, kubeconfigs and the names of
your own cluster out of the report.

Fixes go into the latest release. Older ones are not patched.

## What matters most

- **Acting as somebody else**: identity headers believed when they should not
  be, an impersonation that goes beyond the person who signed in.
- **Reaching what was not offered**: a path the API proxy should refuse, another
  context of the kubeconfig, a terminal where terminals are off.
- **Pairing**: a code or a token that works longer, more often, or for more than
  it was given for.
- **What a cluster can say**: a name, an annotation or a log line that runs as
  code in the page.
- **A secret shown or logged** without having been asked for.

## What is known, and expected

- Without a sign-in proxy, whoever reaches the port acts with the application's
  own rights. That is why the README keeps it on `127.0.0.1` or behind a
  NetworkPolicy.
- Anybody who can reach the pod without going through the sign-in proxy can
  write the identity headers themselves. The NetworkPolicy of `deploy/shared` is
  what prevents it.
- A person can do through Guaita whatever their own RBAC allows.
