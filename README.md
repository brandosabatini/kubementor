<div align="center">

<img src="docs/screenshots/00-cover.png" alt="KubeMentor: your Kubernetes YAML, reviewed and explained like a mentor would" width="100%" />

# KubeMentor

**Paste a Kubernetes manifest. Get a plain-English explanation, a review of the mistakes beginners make, a map of how traffic reaches your Pods, and one-click fixes that explain themselves.**

[**▶ Try it: download one file, double-click**](#try-it-in-30-seconds) · [Screenshots](#a-60-second-tour) · [Run it locally](#run-it-locally) · [CLI](#use-it-in-ci) · [How it works](#how-it-works)

[![CI](https://github.com/brandosabatini/kubementor/actions/workflows/ci.yml/badge.svg)](https://github.com/brandosabatini/kubementor/actions/workflows/ci.yml)
![Runs in the browser](https://img.shields.io/badge/runs-100%25%20in%20your%20browser-0b6b49)
![Tests](https://img.shields.io/badge/tests-52%20unit%20%2B%2020%20browser-3a6df0)
![License MIT](https://img.shields.io/badge/license-MIT-2ea44f)

</div>

---

## The problem

Kubernetes is the skill every cloud, DevOps and SRE job asks for, and students learn it from tutorials and copied YAML. The hardest bugs are the ones Kubernetes **accepts without complaint**:

- a Service whose selector has a one-letter typo applies fine and routes traffic to **zero Pods**;
- an Ingress that points at the container port instead of the Service port returns **503** forever;
- an autoscaler on a Deployment without CPU requests shows `<unknown>` and **never scales**;
- a manifest from a 2018 tutorial fails with `no matches for kind "Deployment"`;
- a database password sits in plain text in Git.

Existing linters target experts in CI: they print a rule ID and leave you to search for what it means. A beginner needs a **mentor**: someone who says what is wrong, *why it matters*, shows the fix, and explains what every line does.

## The solution

KubeMentor is a static web app (plus a CLI) that does four things with any manifest you paste, open or share:

| | |
|---|---|
| **Review** | 26 checks across correctness, networking, scaling, security and reliability, each with a severity, the exact line, a “why it matters” lesson and a link to the official docs. A 0–100 readiness score sums it up. |
| **Fix** | 19 of the checks have a safe automatic fix. Apply one at a time, or all at once, and see a line-by-line diff of exactly what changed. Everything is undoable. |
| **Map** | A traffic and dependency map (Ingress → Service → Workload → ConfigMap/Secret/PVC, HPA → target). Broken links show up as red dashed lines to “missing” boxes, so you *see* why a request never arrives. |
| **Explain** | A plain-English summary of every resource (“Keeps 3 Pods running… restarted if it uses more than 256Mi”), cron schedules in words, and a field-by-field glossary. |

**Privacy by design:** there is no server. Parsing, analysis and fixes run in your browser, the page's Content-Security-Policy blocks all network connections (`connect-src 'none'`), and share links keep the YAML in the URL *fragment*, which browsers never send to a server. Paste real manifests without worry.

## A 60-second tour

| 1. Review: 12 problems in a typical first deployment | 2. Map: the Service selects no Pods; the Ingress uses the wrong port |
|---|---|
| ![Review tab](docs/screenshots/01-review.png) | ![Broken traffic map](docs/screenshots/02-traffic-map-broken.png) |
| **3. One click: score 24 → 94, with a diff of every change** | **4. Map after fixing: traffic flows end to end** |
| ![Fix all and diff](docs/screenshots/03-fix-all-diff.png) | ![Healed map](docs/screenshots/04-traffic-map-fixed.png) |
| **5. Explain: plain English and a field-by-field glossary** | **6. The autoscaler gotcha, in dark mode** |
| ![Explain tab](docs/screenshots/05-explain.png) | ![Dark mode](docs/screenshots/06-dark-autoscaler.png) |
| **7. Works on a phone** | **8. Same engine as a CLI for CI pipelines** |
| <img src="docs/screenshots/07-mobile.png" alt="Mobile layout" width="260" /> | ![CLI](docs/screenshots/08-cli.png) |

Five built-in examples each teach one lesson: *My first web app*, *Production-ready app (scores 100)*, *Copied from a 2018 tutorial*, *Autoscaler that never scales* and *Monitoring agent with too much power*. They also live in [`examples/`](examples/).

## What it checks

| Category | Check | Severity | Auto-fix |
|---|---|---|---|
| Correctness | Resource has no name | Must fix | — |
| Correctness | Removed API version | Must fix | ✅ |
| Correctness | Missing spec.selector | Must fix | ✅ |
| Correctness | Selector does not match Pod labels | Must fix | ✅ |
| Correctness | Container has no image | Must fix | — |
| Correctness | Secret data is not base64 | Must fix | ✅ |
| Correctness | Refers to something not in this file | Tip | — |
| Networking | Service routes to no Pods | Must fix | ✅ |
| Networking | Service targetPort is not a container port | Should fix | ✅ |
| Networking | Ingress path has no pathType | Must fix | ✅ |
| Networking | Ingress points at the wrong Service port | Must fix | ✅ |
| Reliability | Image tag is not pinned | Should fix | — |
| Reliability | No resource requests | Should fix | ✅ |
| Reliability | No memory limit | Should fix | ✅ |
| Reliability | No readiness probe | Should fix | ✅ |
| Reliability | No liveness probe | Tip | ✅ |
| Reliability | Only one replica | Tip | ✅ |
| Scaling | Autoscaler target not found | Should fix | — |
| Scaling | Autoscaler cannot read CPU usage | Must fix | ✅ |
| Security | Password in plain text | Must fix | ✅ |
| Security | Privileged container | Must fix | ✅ |
| Security | Pod shares the node’s network | Should fix | ✅ |
| Security | Mounts a folder from the node | Should fix | — |
| Security | May run as root | Should fix | ✅ |
| Security | Privilege escalation not disabled | Tip | ✅ |
| Security | Secret values in a manifest | Tip | — |

Cross-resource checks (Service ↔ Pods, Ingress ↔ Service, HPA ↔ workload) are the ones single-object linters cannot do and the ones beginners lose hours on.

## Try it in 30 seconds

The whole app is a single offline HTML file: no install, no server, no account.

1. Open [`dist/kubementor.html`](dist/kubementor.html) and click **Download raw file** (the download icon at the top right of the file view).
2. Double-click the downloaded file. It opens in your browser and works offline.

## Run it locally

No build step needed for development and no runtime dependencies. You need Node.js 20+ only for the dev server and tests.

```bash
git clone https://github.com/brandosabatini/kubementor.git
cd kubementor
npm start            # http://127.0.0.1:4173
```

Any static file server works too (`python3 -m http.server`), since the app is plain HTML, CSS and ES modules.

## Use it in CI

The CLI shares the exact engine with the web app.

```bash
node bin/kubementor.mjs k8s/*.yaml                    # human-readable report, exit 1 on must-fix items
node bin/kubementor.mjs k8s/*.yaml --fail-on warning  # stricter
node bin/kubementor.mjs k8s/app.yaml --fix            # apply every safe fix in place
cat app.yaml | node bin/kubementor.mjs - --json        # machine-readable output
```

## How it works

```
YAML text ──► parse.js ──► analyze.js ──► findings + score ──► Review tab
  (js-yaml,     │  splits documents,      │  26 rules over all
   per-doc      │  keeps line numbers,    │  resources at once
   errors)      │  locate.js maps a path  │  (cross-resource ctx)
                │  to an editor line      ▼
                │                     fix.js ── fresh parse → apply rule.fix → re-check until stable
                ├──► graph.js ── nodes, edges, ghost nodes for broken links ──► SVG map
                └──► explain.js ─ sentences, cron.js, field glossary ──────────► Explain tab
```

- **`src/core/`** is pure, DOM-free JavaScript, shared by the browser and the CLI and covered by unit tests.
- **Rules are data:** each one declares an id, severity, category, a lesson (`why`), a docs link, a `check()` and an optional `fix()`. Adding a rule is one object.
- **Fixes are safe:** every fix runs on a fresh parse, then the whole file is re-analysed, repeating until nothing fixable remains. Tests assert that each fix removes its own finding, never lowers the score, and is idempotent. Fixes that would need a human decision (which image version to pin, how to rewrite a removed Ingress schema) are deliberately not automated.
- **Security:** all user content is rendered with `textContent`, never `innerHTML`, and a strict CSP is set. A test loads a malicious share link and checks nothing is injected.
- **Accessibility:** keyboard-navigable tabs (arrow keys, Home and End), skip link, visible focus, ARIA live announcements of the score, severity shown with words as well as colour, a text version of the map, and reduced-motion support. axe-core runs in CI on every tab in light and dark themes.

## Tests

```bash
npm test             # 52 unit tests: parser, every rule and fix, graph, explainer, cron, diff, share links, CLI
npm run test:e2e     # 20 Playwright tests: real Chromium, desktop + phone, the single-file build from disk, axe accessibility scans, XSS, no network calls
npm run build        # rebuilds dist/kubementor.html (single offline file)
npm run screenshots  # regenerates every image in docs/screenshots from the real app
```

## Limitations

- It checks what is **in the file**. A Service whose Pods are defined elsewhere is not flagged; references to objects outside the file are reported as tips, not errors.
- Fixed output is re-serialised, so **YAML comments are not kept** in the fixed version (the Changes tab says so).
- Starter values for requests, limits and probes are reasonable defaults, not measurements. The UI says to measure with `kubectl top`.
- It is a learning and review tool, not a replacement for `kubectl apply --dry-run=server` or policy engines such as Kyverno.

## Hackathon disclosure (LaunchPad Hacks 2026)

- **Built during the event.** All code, tests, examples and images in this repository were created during the LaunchPad Hacks hacking period (16 Oct to 4 Dec 2026); the git history shows it. No pre-existing code was reused. The author's pre-existing knowledge comes from his own work as a Kubernetes book author and infrastructure engineer.
- **AI assistance.** The author built this with an AI coding assistant (Claude Code by Anthropic), used for code generation, tests and documentation. The author chose the problem, the scope and the rules, and reviewed the result.
- **Third-party code.** [js-yaml](https://github.com/nodeca/js-yaml) 4.1.0 (MIT, vendored in `vendor/` with its licence). Development only: [Playwright](https://playwright.dev) (Apache-2.0) and [axe-core](https://github.com/dequelabs/axe-core) (MPL-2.0). Rule explanations link to the official Kubernetes documentation (CC BY 4.0).

## Author

**Brando Marzio Sabatini**: MSc Information Security student (Luleå University of Technology), computing infrastructure engineer and author of *Kubernetes for Absolute Beginners* (Apress).

Kubernetes® is a registered trademark of the Linux Foundation. KubeMentor is an independent project, not affiliated with or endorsed by the Linux Foundation, the CNCF or any employer.

## Licence

[MIT](LICENSE)
