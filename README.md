# HandoffFlux

**Keep your AI coding workflow moving, even when the coordinating agent runs out of quota.**

HandoffFlux is an explicitly invoked Codex skill for distributing development work between **Codex**, **Google Antigravity**, and optionally **Ollama**. Set a delegation target, give each cloud agent a quota budget, and keep an approved development plan moving through an independent local supervisor.

![Status: proof of concept](https://img.shields.io/badge/status-proof%20of%20concept-orange) ![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white) ![Validated on Windows](https://img.shields.io/badge/validated-Windows-0078D4) ![Dependencies: zero npm packages](https://img.shields.io/badge/npm%20dependencies-0-brightgreen)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

Documentation reviewed **December 29, 2026** (local Windows date).

> [!IMPORTANT]
> HandoffFlux is a proof of concept. Use it only with trusted projects and approved commands. Verification requires Codex's native sandbox and stops if isolation cannot be confirmed. Git worktrees separate changes and do not provide a security boundary. See [security and privacy](#security-and-privacy) before running it.

## How it works

```mermaid
flowchart TD
    U[Developer] --> C[Codex: coordinator]
    C --> P[Approved plan and budgets]
    P --> A[Antigravity: implementation, tests, repairs]
    P --> S[Independent local supervisor]
    S --> Q{Available quota and fallback preference}
    Q -->|Cloud worker available| A
    Q -->|Local edits explicitly approved| O[Ollama: exact planned edits]
    Q -->|No eligible worker| H[Pause and preserve progress]
    A --> V[Verification and scoped changes]
    O --> V
    V --> W[Local Git checkpoints]
    W --> C
```

| Agent | Role | Where it runs |
|-------|------|---------------|
| **Codex** | Plans, assigns work, reviews integration | ChatGPT / Codex account |
| **Antigravity** | Implements features, writes tests and fixes its own errors | Google account through `agy` |
| **Ollama** | Executes exact, approved replacements as an optional fallback | Your local machine |

The independent supervisor can keep executing the approved plan after Codex reaches its configured budget. The current supervisor processes tasks sequentially; Codex-directed delegations can run in parallel in separate worktrees.

## Quick start

- [1. Install the prerequisites](#1-install-the-prerequisites)
- [2. Connect your agent sessions](#2-connect-your-agent-sessions)
- [3. Install the skill](#3-install-the-skill)
- [4. Configure your first project](#4-configure-your-first-project)
- [5. Run a small test](#5-run-a-small-test)
- [6. Change configuration during a project](#6-change-configuration-during-a-project)
- [7. Enable independent continuation](#7-enable-independent-continuation)

### 1. Install the prerequisites

Install or update the following tools. HandoffFlux itself requires no npm package installation.

| Tool | Purpose | Check |
|------|---------|-------|
| [Node.js](https://nodejs.org/) 20+ | Runs the skill's CLI scripts | `node --version` |
| [Git](https://git-scm.com/) | Isolates work and records checkpoints | `git --version` |
| [Codex CLI](https://learn.chatgpt.com/docs/cli) | Coordinator and quota reader | `codex --version` |
| [Antigravity CLI](https://antigravity.google/docs/getting-started/?tab=cli) | Delegated cloud implementation | `agy --version` |
| [Ollama](https://ollama.com/) (optional) | Local fallback | `ollama --version` |

The original PoC was validated on Windows with Node.js 24, Codex CLI 0.167.0, Antigravity CLI 1.6.3 and Ollama 0.34.0. Security verification uses a compatible Codex native sandbox (Windows MXC was tested with the installed Codex executable). If the native sandbox or its permission profile is unavailable, the independent supervisor pauses rather than executing unsandboxed tests. Broader platform testing is still pending. See [Codex Windows sandbox deployment](https://learn.chatgpt.com/docs/enterprise/windows-deployment) and [permission profiles](https://learn.chatgpt.com/docs/permissions).

On Windows, the scripts require the actual `codex.exe` and `agy.exe` on `PATH`. An npm `codex.cmd` shim alone is insufficient. Check with `Get-Command codex.exe, agy.exe` in PowerShell. If Codex was installed through npm and `codex.exe` is missing from `PATH`, locate the native executable in the installed package:

```powershell
$package = Join-Path (npm root -g) '@openai\codex'
Get-ChildItem -LiteralPath $package -Filter codex.exe -Recurse -File |
  Select-Object -ExpandProperty FullName
```

Choose the executable for your architecture from that trusted installation. Add its **containing directory** to the current terminal's `PATH`, then restart Codex from that environment if it needs the same setting:

```powershell
$codexBin = '<directory containing codex.exe>'
$env:Path = "$codexBin;$env:Path"
Get-Command codex.exe, agy.exe
```

### 2. Connect your agent sessions

Each provider uses its own authenticated CLI installation. Complete the sign-in flow once on the machine where HandoffFlux will run. Your account credentials remain in the provider's authentication storage.

#### A. Codex — sign in with ChatGPT

Install Codex CLI if necessary:

```sh
npm install -g @openai/codex
```

Then sign in and confirm the authentication method:

```sh
codex login
codex login status
```

Use the ChatGPT account whose quota you want HandoffFlux to monitor. API-key authentication follows API billing, and the account quota reader may report unavailable limits for that mode. See the [Codex authentication guide](https://learn.chatgpt.com/docs/auth?surface=cli).

#### B. Antigravity — sign in with Google

Follow the [official CLI installation guide](https://antigravity.google/docs/getting-started/?tab=cli) for your operating system, then run:

```sh
agy login
agy login --status
agy models
agy usage --json
```

The browser sign-in connects your Google account. The model list shows which model IDs you can select, and the usage command shows available quota information. HandoffFlux uses the account's existing CLI session to launch delegated tasks. Account quota visibility depends on the authentication method; API-key sessions may not expose account quotas. See [Antigravity authentication](https://antigravity.google/docs/install/?tab=cli), [CLI commands](https://antigravity.google/docs/cli/reference/) and [model quotas](https://antigravity.google/docs/cli/commands/usage/).

#### C. Ollama — optional local model

Install [Ollama](https://ollama.com/) and download a local coding model:

```sh
ollama pull qwen2.5-coder:7b
ollama list
```

Make sure Ollama is running. If the service is stopped, start the Ollama app or run `ollama serve` in a separate terminal. HandoffFlux connects to its local API at `http://127.0.0.1:11434`.

Local inference uses your machine's CPU/GPU and storage. It does not require a cloud account or API key. The default fallback model is `qwen2.5-coder:7b`, with CPU execution enabled by default in the supervisor plan. See the [Ollama quickstart](https://docs.ollama.com/quickstart).

> [!NOTE]
> Sign in through the official CLIs. Keep API keys, account tokens, saved conversations, and authentication files out of Git, task plans, and shared logs.

### 3. Install the skill

Clone this repository:

```sh
git clone https://github.com/mau-castro/handoff-flux.git
cd handoff-flux
```

Copy the inner `handoff-flux/` directory into your Codex skills directory.

**Windows (PowerShell)**

```powershell
$skills = Join-Path $env:USERPROFILE '.codex\skills'
New-Item -ItemType Directory -Path $skills -Force | Out-Null
Copy-Item -LiteralPath '.\handoff-flux' -Destination $skills -Recurse
```

**macOS / Linux**

```sh
mkdir -p "$HOME/.codex/skills"
cp -R handoff-flux "$HOME/.codex/skills/"
```

Open or restart a project conversation in Codex so the skill can be discovered. The invocation policy is explicit, so installing it does not automatically start delegation in other projects.

### 4. Configure your first project

Open the project you want to develop in Codex and send the following message:

```text
$handoff-flux

Guide me through the configuration for this project.
My goal is faster development with lower coordinator consumption.
```

The skill walks you through the available options. Select a profile first and personalize the settings you care about.

| Profile | Target delegated implementation | Parallel Antigravity tasks |
|---------|:--------------------------------:|:-------------------------:|
| Conservative | 25% | 1 |
| Balanced (default) | 60% | 2 |
| Aggressive | 80% | 3 |
| Custom overrides | 0–100% | Your choice |

<details>
<summary><strong>All configurable options</strong></summary>

| Setting | Meaning |
|---------|---------|
| `delegationPercent` | Target share of estimated implementation effort assigned to Antigravity. Reviews are recorded separately. |
| `maxParallel` | Maximum simultaneous delegations scheduled by Codex. |
| `allowImplementation` | Allow workers to edit and test in a scoped checkout, or limit them to review proposals. |
| `model` | `adaptive` chooses Helium Low or Medium based on complexity; a specific available model ID fixes the choice. Helium High can be selected when justified. |
| `codex5hBudget` | Maximum **percentage points consumed** from the Codex five-hour quota window. |
| `codexWeeklyBudget` | Maximum percentage points consumed from the Codex weekly quota. |
| `antigravityWeeklyBudget` | Maximum percentage points consumed from Antigravity's weekly quota. |
| `repairAttempts` | Maximum additional repair handoffs per delegated task. |
| `timeoutSeconds` | Time limit for an individual delegated execution. |
| `lastResort` | Preferred continuation strategy when Codex reaches its limit: `ollama`, `antigravity`, or `none`. |

Quota caps default to disabled (`null` in JSON or `off` in the wizard). Set the Codex caps if you want the supervisor to recognize a configured consumption threshold. A budget of `5` means five percentage points of account quota consumption. For example, a remaining-quota reading moving from 72% to 67% reaches that budget. This does not represent five percent of tokens, dollars, or the remaining balance.

</details>

#### Terminal configuration wizard

Alternatively, run the wizard from the cloned HandoffFlux repository. Choose a private run directory outside the project and the worker checkout so generated plans and logs stay out of Git.

```powershell
$runDir = Join-Path (Split-Path -Parent (Get-Location).Path) 'handoff-flux-runs\my-project'
New-Item -ItemType Directory -Path $runDir -Force | Out-Null
$config = Join-Path $runDir 'project-config.json'

node .\handoff-flux\scripts\configure.mjs --wizard --output $config
```

The wizard displays available values and keeps the current value when you press Enter. You can run it again to update the same configuration.

For automated setup, generate a config directly. These values are examples for a tightly budgeted experiment:

```powershell
node .\handoff-flux\scripts\configure.mjs --delegation 75 --parallel 2 --codex-5h 5 --codex-weekly 2 --antigravity-weekly 20 --repairs 2 --last-resort ollama --output $config
```

See the [example configuration](examples/config.example.json). Other command-line options include `--profile`, `--implementation true|false`, `--model <id>`, and `--timeout <seconds>`. All options can be adjusted later.

### 5. Run a small test

First, confirm the providers can be reached:

```powershell
node .\handoff-flux\scripts\status.mjs
```

The response should include the current Codex and Antigravity quota windows, or an `unknown` state if the relevant account limits cannot be read. Check authentication and provider availability if a reading fails. An unknown quota is never treated as confirmed exhaustion.

If you installed Ollama and want to test the local backup without touching your real project, use the built-in synthetic fixture:

```powershell
node .\handoff-flux\scripts\demo.mjs --cpu
```

Add `--google` to the demo if you also want to make a small real request to Antigravity using the fictitious task. That request consumes cloud quota. The local fixture exercises routing and an exact approved edit; it is not a benchmark of a full development project.

For your first real development experiment, choose a small, trusted project with independent features. Ask Codex to delegate meaningful implementation work, require tests, and summarize the verified work and consumption after each batch.

### 6. Change configuration during a project

In your existing Codex conversation, send:

```text
$handoff-flux

Show my current configuration and guide me through changing it.
```

You can also provide the desired options directly:

```text
$handoff-flux

Delegate 80% of the pending implementation, with 2 parallel workers.
Use adaptive models, allow 2 repairs per task, and set Ollama as the last resort.
Keep the existing quota budgets.
```

To modify a saved terminal configuration, rerun `configure.mjs --wizard --output $config`. The current supervisor reads configuration when it starts; pause and relaunch it with the same ledger and state if settings change.

To disable HandoffFlux, ask Codex to deactivate it for the current project or task. Pause any previously launched independent supervisor separately using the pause signal described below.

### 7. Enable independent continuation

This is the key difference between ordinary delegated chat tasks and a durable handoff. Prepare the continuation plan while Codex still has quota, then start the lightweight local supervisor so it can keep working independently.

#### Choose the fallback strategy

| Setting | When Codex reaches its limit |
|---------|------------------------------|
| **`ollama`** (default) | Antigravity continues while it has quota. Once both limits are confirmed reached, Ollama may execute exact approved local replacements. |
| **`antigravity`** | Ollama takes eligible, exactly specified local edits first. Antigravity handles tasks that need broader implementation or cases where a failed local attempt leaves a clean checkout. |
| **`none`** | The supervisor pauses when Codex is unavailable. |

#### Step 1 — prepare the worktree and plan

Ask Codex to prepare an ordered, approved plan and a detached Git worktree for the remaining tasks. Each task must identify its permitted paths, instructions, and verification command. When appropriate, include exact `localEdits` for the local fallback.

The plan also explicitly authorizes local Git checkpoints. Review it and set `approved: true` and `checkpoint: true` only when you are ready. The [example plan](examples/plan.example.json) starts with both flags disabled so it cannot be launched accidentally. Adapt its paths and verification commands to a trusted project. Verification resolves known-good executables outside the checkout and uses a Codex sandbox with network disabled. Keep the control files outside the worker checkout.

An isolated worktree can be created from an existing project using:

```sh
git -C "/path/to/project" worktree add --detach "/path/to/isolated-worker" HEAD
```

Use the actual worker path as the plan's `checkout`. Relative checkout paths are interpreted relative to the plan file. Save the approved plan as `plan.json` in the private run directory created in step 4.

#### Step 2 — start the supervisor

From the cloned tool repository, use the same config path and run directory:

```powershell
$plan = Join-Path $runDir 'plan.json'
$ledger = Join-Path $runDir 'quotas.json'
$state = Join-Path $runDir 'state.json'

node .\handoff-flux\scripts\launch.mjs --plan $plan --config $config --ledger $ledger --state $state
```

The launcher starts a detached local process and returns its PID, state path, log path, and pause-signal path. The foreground alternative is `supervise.mjs` with the same arguments. Launch it before the coordinator is out of budget.

The diagram below illustrates the default Ollama-last configuration.

```mermaid
sequenceDiagram
    participant C as Codex
    participant S as Local supervisor
    participant A as Antigravity
    participant O as Ollama
    C->>S: Approved ordered plan and quota budgets
    S->>A: Implement, test, and repair next task
    A-->>S: Verified result
    S->>S: Save local checkpoint and check quotas
    alt Antigravity still available
        S->>A: Continue approved plan
    else Both limits reached and an exact local plan exists
        S->>O: Execute exact approved edits
        O-->>S: Verify and checkpoint
    else No eligible continuation
        S->>S: Pause and preserve state
    end
```

#### Step 3 — monitor, pause and resume

Inspect the state and log while the supervisor runs:

```powershell
Get-Content -LiteralPath $state -Raw
Get-Content -LiteralPath "$state.log" -Tail 30
```

| File | Contents |
|------|----------|
| `project-config.json` | Chosen project preferences and budgets |
| `plan.json` | Approved task instructions, scope, and verification |
| `quotas.json` | Quota readings and observed consumption |
| `state.json` | Active task, completed tasks, and local Git checkpoints |
| `state.json.metrics.jsonl` | Delegated task timings and provider-reported token metrics |
| `state.json.log` | Local supervisor progress and errors |

Pause after the current task by creating a stop file:

```powershell
New-Item -ItemType File -Path "$state.stop" -Force | Out-Null
```

To resume, remove that signal after the supervisor has paused and run the same launcher command with the same paths. A changed plan, dirty worktree, scope violation, incomplete repair, or abandoned lock requires review before continuing. Check that the previous supervisor process has exited before resolving a lock.

Codex can later review and integrate the checkpoints into the primary project branch. The supervisor does not publish commits to GitHub automatically. For an additional independent verification of delegated code, use the same isolated verification helper instead of running generated code directly:

```powershell
node .\handoff-flux\scripts\verify.mjs --cwd '<absolute-worker-checkout>' --control $plan -- node --test
```

## Measuring the result

HandoffFlux records three distinct kinds of data:

| Metric | What it tells you |
|--------|-------------------|
| **Delegated effort** | Planned and actually accepted implementation share, based on relative task effort estimates. |
| **Agent usage** | Provider-reported tokens, cache reads and reasoning tokens when available. |
| **Quota consumption** | Change in account-level quota percentages observed at task boundaries. |

Quota budgets are checked between tasks and repair handoffs. In-flight requests may exceed a cap, and other sessions using the same account can affect a reading. These are observational subscription-quota budgets, not guaranteed financial limits. Measure end-to-end elapsed time, coordination effort, and integration corrections against an equivalent Codex-only baseline before claiming cost or time savings.

## Security and privacy

The public PoC contains source code and fictional example configuration; personal session transcripts, credentials and real usage records do not belong in the repository.

| Data | Where it is used |
|------|------------------|
| Provider credentials | Managed by Codex and Antigravity CLI authentication |
| Quota ledger and supervisor state | Private local run directory |
| Task instructions and project context | Sent to Antigravity when delegated; exact local edits go to the local Ollama server |
| Verification output | Raw output stays within the verification process; repairs receive only a generated failure-status message and the approved verification command |
| Worker checkpoints | Local Git worktree, pending review and integration |

The first security review identified four risks. The corresponding controls in this version are:

| Risk | Control |
|------|---------|
| Unsandboxed verification | Codex native sandbox with workspace-scoped filesystem access, denied credential paths, restricted environment, and network disabled. The supervisor checks that the private plan is inaccessible before delegating. |
| Executable substitution | Explicit resolution to a trusted absolute executable outside the checkout. |
| Hidden Git changes | The commit, reference and Git directory are pinned and checked after delegation, verification and before accepting a checkpoint. Index flags that hide tracked changes are rejected; staged and committed paths are audited. Use a full worktree. |
| Diagnostic leakage | Automatic repair messages contain only bounded, generated failure status; raw stdout, stderr, and exception text are excluded. |

Run the focused regression tests from the repository root:

```sh
node --test tests/security.test.mjs
```

The tests verify that the approved sandbox permits legitimate tests while denying access to a private file outside the checkout, `.env` contents, inherited secret environment variables, and a synthetic network connection. They also test executable substitution, HEAD drift and diagnostic filtering. They require Git, Node and a supported Codex sandbox.

Keep runtime plans, logs, and account readings outside version control, even when using `.gitignore`. Antigravity's sandbox support depends on the installed CLI and operating system; the independent verification sandbox is a separate control. Scope audits cover Git-visible changes. Use disposable trusted worktrees, avoid secrets and production access during automated execution, and review checkpoints before integrating them.

## Project structure

```text
handoff-flux/
├── handoff-flux/          # Codex skill
│   ├── SKILL.md
│   ├── agents/openai.yaml
│   └── scripts/
│       ├── configure.mjs  # Guided setup and configuration
│       ├── status.mjs     # Provider quota readings
│       ├── budget.mjs     # Per-agent quota accounting
│       ├── allocation.mjs # Planned and accepted effort
│       ├── delegate.mjs   # Worker implementation and repairs
│       ├── launch.mjs     # Detached supervisor launcher
│       ├── supervise.mjs  # Durable plan execution
│       ├── security.mjs   # Trusted tools, sandbox and scope guards
│       ├── verify.mjs     # Isolated verification entry point
│       └── demo.mjs       # Synthetic fallback test
├── examples/              # Fictional config and plan templates
└── tests/security.test.mjs # Focused security regression tests
```

## Project status

HandoffFlux is in active proof-of-concept development. Synthetic tests have validated Antigravity continuation after the coordinator's configured limit, exact Ollama fallback, routing, checkpoint persistence, and the four security controls on Windows. Representative real-project benchmarks and broader platform/security review remain open.

## License

HandoffFlux is available under the [MIT License](LICENSE). The license requires the copyright and permission notices to be retained in copies or substantial portions of the software. Visible credit in a product is appreciated but is not required by MIT.

Created by [@mau-castro](https://github.com/mau-castro).
