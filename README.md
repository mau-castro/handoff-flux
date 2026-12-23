# HandoffFlux

**A budget-aware coding-agent skill with durable handoffs.**

HandoffFlux is an experimental Codex skill that delegates implementation to Antigravity, tracks account quota changes, and can keep an approved work plan moving through an independent local supervisor. Ollama can execute exact, pre-approved edits as an optional fallback.

## Getting started

Requirements: Node.js 20+, Git, Codex, and an authenticated Antigravity CLI (`agy`). Install Ollama and a local model if you want local continuation.

Copy the repository's `handoff-flux/` skill directory into your Codex skills directory. Start a project conversation and invoke:

```text
$handoff-flux
Guide me through the project configuration.
```

The skill is explicitly invoked. Choose a profile or customize delegation, concurrency, implementation permissions, model, quota budgets, repair attempts, and fallback preferences. You can change them during a project conversation.

The same configuration wizard is available in a terminal:

```sh
node handoff-flux/scripts/configure.mjs --wizard --output project-config.json
```

Run it again with the same output path to review or change existing values. The configuration can also be generated non-interactively:

```sh
node handoff-flux/scripts/configure.mjs --delegation 75 --parallel 2 --codex-5h 5 --codex-weekly 2 --antigravity-weekly 20 --last-resort ollama --output project-config.json
```

Budgets are percentage points of account quota consumed from the first reading in the project's ledger. Other activity on the same account can affect the readings. The skill tracks the five-hour and weekly Codex windows and the Gemini weekly quota when available. Checks occur at task boundaries, so an in-flight request can exceed a configured cap. The tool currently measures quota changes and provider-reported usage; monetary cost and comparative savings require separate measurement.

## Configure continuation

| Last resort | Behavior when Codex reaches its limit |
|---|---|
| `ollama` (default) | Continue using Antigravity; when both budgets are exhausted, execute approved exact local edits with Ollama. |
| `antigravity` | Try approved exact local edits first; use Antigravity for tasks beyond the local handoff or a failed local attempt that leaves the checkout clean. |
| `none` | Pause when Codex becomes unavailable. |

## Independent supervisor

Prepare and approve an ordered task plan with bounded paths, verification commands, optional exact local edits, and a worktree isolated from your own checkout. The plan must explicitly authorize local checkpoints. See [example plan](examples/plan.example.json) and [example configuration](examples/config.example.json). Keep the plan, quota ledger, and state outside the worker checkout.

Start the supervisor before the coordinating model runs out of budget:

```sh
node handoff-flux/scripts/launch.mjs --plan plan.json --config project-config.json --ledger quotas.json --state state.json
```

The launcher returns a process ID and paths for the state, log, and pause signal. Each task runs in the order approved by the plan, and verified changes become local Git checkpoints in the detached worker worktree. The user's primary checkout is available for separate work and integration. The supervisor may also run directly in the foreground via `supervise.mjs` with the same arguments.

Create `state.json.stop` to pause after the current task. To resume, remove the pause signal and launch with the same plan, configuration, ledger and state. A change to the plan or worktree, a scope violation, or an incomplete repair requires review before resuming. An abandoned lock after a crash requires checking the original process and worktree before recovery.

## What the proof of concept supports

- Codex as coordinator with optional parallel Antigravity implementations, scoped file changes, tests and bounded repair handoffs.
- A sequential, independent supervisor that can continue a prepared plan after the coordinator's budget is reached.
- Adjustable budgets, a guided configuration wizard, and configurable last-resort priority.
- Candidate exact replacements from Ollama, checked against the approved plan before applying them.
- Persistent task status and local checkpoints, without publishing changes automatically.

Scope auditing covers Git-visible changes in the isolated worktree. Approved verification commands run locally, and Antigravity's terminal sandbox is used when supported by its CLI. Treat plans and project code as trusted input. Review checkpoints before integrating them into the primary branch.

## Status

This is a proof of concept, with synthetic-fixture validation of worker continuation, local fallback, and configuration routes. A representative project benchmark is still needed to quantify time and quota savings. The supervisor is sequential; normal skill-directed delegations can run in parallel.

The current draft leaves the repository license for its owner to select before publication.
