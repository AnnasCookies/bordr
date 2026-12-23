# Security

Read this before installing. It is short, and the first section is the whole
point.

## What bordr is

bordr is a remote control for coding agents. Through it you can type a prompt
into any agent on the host, press keys into its terminal, answer its permission
prompts, start new agents in any directory under `$HOME`, upload files, and
browse and download files under the roots you configure.

The agents themselves can run arbitrary commands. So:

> **Anyone who can reach bordr's port can run arbitrary code on the host and
> read files from it, and on every other machine bordr can reach
> ([Machines](#machines)). There is no login.**

That is not a bug being tracked. It is the design, and everything below follows
from it.

## The intended deployment

One machine, one user, on a private network you control. In practice a
[Tailscale](https://tailscale.com) tailnet:

```
your phone ──tailnet──> tailscale serve ──private unix socket──> bordr ──unix socket──> herdr (this host)
                                                          └──ssh -L────────> herdr (each named machine)
```

- The shipped units bind a **Unix socket in a 0700 directory**, accessible to
  the service user and the privileged Tailscale daemon. A manual TCP loopback
  trial is safe only when no untrusted runtime can reach the host's loopback.
- `tailscale serve` terminates TLS and is reachable only by devices on your
  tailnet.
- Nothing is published to the internet, and no port is forwarded.

The tailnet is the authentication. If a device is on your tailnet it is trusted
completely; if it is not, it cannot reach bordr at all.

### Containers and loopback

**TCP loopback is not an authentication boundary for containers.** Docker
Desktop can forward `host.docker.internal` to host loopback. A container can
then forge Host, Origin and Tailscale identity headers; none of the HTTP
checks authenticate that request. A process with host-network access has the
same problem. Do not use TCP bordr on a host with untrusted containers.

Use a private Unix socket on Linux/macOS instead:

```sh
install -d -m 0700 "$HOME/.local/run/bordr"
SOCKET_PATH="$HOME/.local/run/bordr/bordr.sock" bun ./build/index.js
sudo tailscale serve --bg --https=8444 unix:"$HOME/.local/run/bordr/bordr.sock"
```

`SOCKET_PATH` overrides HOST and PORT. The socket's parent must be owned by the
service user and have no group/other permissions; the bind guard refuses an
unsafe parent. Keep its ancestors trusted too. Never mount this directory or
host credentials into an untrusted container, and do not grant it privileged
host access. Those grants defeat filesystem isolation as well.

The system unit creates `/run/bordr` with mode 0700; the user unit creates
`$XDG_RUNTIME_DIR/bordr` with the same mode. Reinstall the units and change the
existing Tailscale proxy target to their socket when upgrading. Set `BORDR_URL`
to the printed HTTPS URL for the browser smoke test. Do not re-enable TCP to
make the smoke test pass. Unix-socket targets require a Tailscale build whose
`tailscale serve --help` lists `unix:` (verified with 1.102.4); on macOS use the
open-source daemon variant if the app sandbox cannot access the socket.
Native Windows Unix-socket deployment is not covered: use a Linux host/WSL
with its own Tailscale daemon and no TCP forward to bordr, or keep untrusted
containers off the host running TCP bordr.

### The bind guard

Because "bind loopback" used to be advice rather than a rule, bordr now checks.
It refuses to serve on anything that is not loopback or a Tailscale address
(`100.64.0.0/10`), and when `HOST` is unset at all (the adapter's own default is
every interface), returning `503` with an explanation, unless you set:

```
BORDR_I_UNDERSTAND_THIS_HAS_NO_AUTH=1
```

The flag is deliberately unwieldy. If you are typing it, you should be able to
say out loud what you are switching off.

**Do not put bordr behind a plain reverse proxy on the open internet.** A proxy
gives you TLS, not authentication. If you need that, put a real authenticating
proxy in front of it and treat the result as load-bearing security you own.

### Machines

bordr can drive herdr on other machines over SSH, and whether it inherits
herdr's own endpoint list depends on how bordr itself is reachable.

**Bound to loopback or a tailnet address, with `BORDR_I_UNDERSTAND_THIS_HAS_NO_AUTH`
unset, it inherits.** Naming a machine in herdr is a deliberate act at a
terminal on this host. Making it reachable from bordr grants it to whoever can
reach bordr — and under this bind that is the same set of people, because the
tailnet is the boundary and a device on it "is trusted completely" (above), while
trusted local processes can already drive its agents. This assumption does
not hold for container gateways; use the private socket described above. A second list there is bookkeeping that duplicates the first,
and the usual result of asking for it is a sidebar that silently stops listing
the machines you use daily.

**With that flag set, or with `BORDR_ALLOWED_HOSTS` set, it does not.** The flag
means bordr was deliberately bound somewhere else; an allowed hostname means
something such as a proxy on a name of your own sits in front of it. Either way
"everyone who can reach this port" is a wider set than "whoever is sitting at
this terminal", and the list has to be a decision someone made here.

Either way, naming machines narrows it to exactly those:

```
BORDR_MACHINES=laptop,tower
```

Set that when you share a tailnet, or when you want bordr to reach some of your
machines and not others. Every machine bordr can reach is drivable by anyone who
reaches bordr, so the reachable set is the blast radius. Authentication is your
own SSH config and agent; bordr reads no keys and writes none.

One case this cannot see: `tailscale funnel` fronts a loopback bind exactly as
`serve` does, so bordr cannot tell them apart from the bind alone. Funnel sends
no identity header, which is what `BORDR_ALLOWED_USERS` refuses — set it and a
funnel is shut out, machines included.

### The hostname check

bordr answers only to hostnames it expects: loopback, its own `HOST`, Tailscale
addresses and `*.ts.net` names, plus anything in `BORDR_ALLOWED_HOSTS`. Any
other `Host` header gets `421`. This closes DNS rebinding, where a page you
visit points its own domain at your machine and then talks to bordr as if it
were same-origin; it matters on the plain-HTTP loopback trial and a direct
tailnet bind, since HTTPS through `tailscale serve` already refuses a rebound
name at the certificate.

### Identity, on a shared tailnet

The tailnet being the boundary is the right model for one person and their own
devices. It is a weaker one if you share the tailnet, because every device on
it is trusted completely.

Set `BORDR_ALLOWED_USERS` to a comma-separated list of tailnet logins and bordr
additionally checks who is calling:

```
BORDR_ALLOWED_USERS=you@example.com
```

`tailscale serve` sets a `Tailscale-User-Login` header on everything it proxies
and strips any copy the client sent first. That is trustworthy only if requests
cannot bypass the proxy. A container host gateway can bypass a TCP loopback
proxy and forge the header; the private socket prevents that network path.

Funnel sets no identity header at all, so a configured list refuses funnel
traffic as a side effect. That makes "serve, never funnel" something the code
enforces rather than something this file asks you to remember.

Leaving it unset keeps the previous behaviour exactly. Setting it is not a
login, and it does not make bordr safe to put on the open internet.

## What bordr does defend against

These are implemented and tested, and they matter even inside a trusted
network, mostly because an _agent_ can be induced to write a hostile file.

| Boundary                     | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **File-browser confinement** | Serves only under configured roots, checked lexically **and** after `realpath`, so a symlink pointing out of the estate is refused                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Dotfiles**                 | Refused at the resolver, not merely hidden from listings, and again on the resolved path, so `.env` and `.ssh` cannot be fetched by direct URL or through a symlink                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Artifact sandboxing**      | Agent-authored HTML and SVG render with `Content-Security-Policy: sandbox allow-scripts`, an opaque origin, so their scripts run but cannot call bordr's API                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **CSRF**                     | Every state-changing request is rejected when `Sec-Fetch-Site` says anything but same-origin, or when the `Origin` host is not the host the request arrived at; either stops a sandboxed artifact driving your agents. This covers every route, not only `/api/`: the Android share target at `/share` is a POST outside that prefix and is guarded the same way. Requests with neither header (curl, scripts on the box) pass; the tailnet is their boundary                                                                                                                                                                      |
| **Hostname**                 | Any `Host` bordr was not told to serve gets `421`, against DNS rebinding (above)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Keypad allowlist**         | The on-screen keys accept only inert navigation keys — arrows, enter, esc, tab, shift+tab, space and backspace. No control sequences and no text injection. Text goes through the prompt endpoint, or in terminal mode the type endpoint, which caps a send and refuses control characters                                                                                                                                                                                                                                                                                                                                         |
| **Host keys**                | SSH runs with `BatchMode=yes` against your own `known_hosts`; an unknown or changed key fails the connection instead of prompting. Host key checking is never disabled                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Transcript escaping**      | Terminal output is HTML-escaped before rendering; the ANSI renderer emits only colour spans                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Markdown**                 | The file viewer renders with `marked`, then sanitises with DOMPurify with `style`, `form` and `iframe` forbidden                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Transcript markdown**      | Agent messages render in bordr's own origin through a stricter allow-list: tags and attributes named explicitly, `javascript:` and `data:` URLs refused, and `class` kept only as `language-*` on a code element so agent output cannot borrow bordr's own layout utilities to paint over the app                                                                                                                                                                                                                                                                                                                                  |
| **Upload limits**            | Any file can be attached from the phone, at most six per message. For a pane on this host each file is capped at 15 MB and written 0600 under bordr's data directory with a generated name that keeps only a cleaned copy of the original. For a pane on another machine each file is capped at 8 MB and copied there through herdr-core into a folder core removes with the terminal; a machine not running herdr-core cannot be sent files, even if it shares storage. The declared type is not trusted: only PNG, JPEG, WebP and GIF uploads are ever served back, so an uploaded SVG or HTML file cannot run in bordr's origin |
| **Frame protection**         | Every page and API response sends `x-frame-options: DENY`, and pages add `frame-ancestors 'none'`; the raw artifact route is exempt, because the viewer frames it. The plain-text refusals (bind, hostname, identity and CSRF) return before these headers are set; they carry no controls to frame                                                                                                                                                                                                                                                                                                                                |

### Executable artefact assets

The file viewer issues a capability URL scoped to the artefact's resolved
directory. Relative scripts and stylesheets inherit its prefix, including
nested assets, but a parent or neighbouring directory is not covered. Without
a valid capability, `/raw` serves JavaScript and CSS as plain text with
`nosniff`, even to a cross-site request. Same-origin requests remain inert
with or without a token. An unrelated website cannot execute a guessed file
URL merely by sending a cross-site request.

Raw HTML and SVG remain sandboxed. Capability-bearing responses send
`Referrer-Policy: no-referrer`. A server restart revokes tokens; reload the
viewer to issue a fresh URL. Hand-typed untokenised HTML URLs still render,
but their external scripts and stylesheets are inert. Do not share capability
URLs with untrusted parties: they grant executable access to that directory's
otherwise browsable assets, not authentication to bordr's API.

## What it does not defend against

Stated plainly, because a security document that only lists wins is not useful.

- **Anyone on your tailnet.** There are no per-device permissions and no audit
  log. Every tailnet device is fully trusted.
- **Container access granted by the operator.** Privileged containers or
  containers given the private socket, host home or credentials defeat the
  isolation. A TCP loopback bind alone does not exclude ordinary Docker
  Desktop containers either; see the required socket setup above.
- **A compromised host.** bordr is a window onto local agents. If the host is
  compromised, bordr is the least of it.
- **A hostile agent.** bordr renders what your agents produce and drives them on
  your behalf. It sandboxes their artifacts and escapes their output, but it
  does not judge their intent.
- **Denial of service.** No rate limiting. On a private network that is a
  deliberate omission, not an oversight.
- **Secrets in transcripts.** If an agent prints a key to its terminal, bordr
  will show it. It reads transcripts; it does not redact them.
- **Skill descriptions.** The composer's `/` list reads the front matter of
  your skills, commands and plugins (the same files the harness reads) and
  sends names and descriptions to the phone. Keep secrets out of those files.
- **Multi-user anything.** One host, one human. There are no accounts.

## Reporting a vulnerability

Open a GitHub issue for anything that is already public knowledge. For anything
that is not, use GitHub's **private vulnerability reporting** on this
repository rather than an issue.

Useful reports say what an attacker can reach that they should not. For
example a path that escapes the file roots, a way for a sandboxed artifact to
reach `/api`, or a way to get text into an agent through the keypad endpoint.

"bordr has no authentication" is documented above and is not a vulnerability.
