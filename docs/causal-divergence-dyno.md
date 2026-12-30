# Causal divergence dyno — agent prompt

**Proposed harness.** Give the following assignment to the implementation agent. The commands below specify the interface to build.

## Assignment

Build and run a headless causal divergence benchmark for **The Cathedral of Ash (Diablo Bootleg)** using both local inference and OpenRouter. You are authorized to launch, monitor and resume both workers in parallel, including paid OpenRouter calls. Run the baseline and counterfactuals on each provider independently.

Answer one question above all. **From the same starting world, do we get materially different histories whose consequences make sense and continue to matter?** A thousand differently worded accounts of the same outcome score as one outcome. Chaotic changes without evidence of a cause are failures of coherence. A stable peace can be a valid result.

## Use the real world simulator

Read AGENTS.md, [living world library](living-world-library.md), [simulation history](visual-simulation-history.md) and [spatial benchmark](spatial-authority-and-dungeon-benchmark.md). Inspect the current working tree and preserve concurrent work. Trace these paths before editing.

- [Stock world builder](../public/scripts/multihog/world-library-package.js) — buildDiabloBootlegWorld.
- [Independent simulation](../src/multihog/world-simulation.js), [worker](../src/multihog/world-simulation-worker.js), [scheduler](../src/multihog/world-simulation-scheduler.js) and [integration tests](../tests/world-simulation.test.js).
- [Campaign balance runner](../scripts/test-campaign-balance-prompt.js) — reuse compatible provider, telemetry and fixture plumbing. Its player-driven outcomes answer a different question.

Create scripts/test-causal-divergence-prompt.js. Use the actual library import, independent simulation scope, clock, due ticks, production prompts, agent calls, tools, validators, retries, repositories and recorded history. No protagonist, player pilot, fabricated chat turns, Narrator, browser or forced story events. Advance through the stock cadence across all eligible maps. Verify the elapsed world time and committed updates. A scheduler acknowledgement alone proves nothing.

Freeze one validated starting package before the batch and record its hash, source revision, relevant working-tree differences, configuration and model settings. Allow both processes to read the identical frozen fixture. Use a fresh temporary per-user SQLite database per replicate. Preserve semantic identity across generated ID remapping. Never touch live data. Close and clean up disposable state. Reopen repositories during runs to check persistence.

## Experiment

1. Run offline contracts, dry-run prompt inspection and a live smoke run on each provider spanning multiple due ticks. Confirm real provider traffic, costs in calls/tokens, clock progression and evidence recovery. Estimate runtime and OpenRouter spend from measured usage before scaling up.
2. Launch **100 independent baseline worlds for 30 in-world days each**. Hold authored facts and settings constant. Vary sampling across replicates, record seeds where supported and distinguish engine randomness from provider sampling. Verify repeatability claims empirically. Do not assume a provider honors seeds.
3. Run matched one-change experiments. Start with **half of Hearthwick’s initial grain**. Then test Captain Bren absent, Stone Bridge impassable, increased refugee pressure and a different governing priority for Elder Mara. Inspect the actual fixture first. Use valid existing representations and record exact diffs. If a quantity has no baseline or a crossing cannot be blocked faithfully, report that limitation and define a separate controlled pair or skip it. Avoid contradictory lore and dangling references. Never change the shipped package for an experiment.
4. Start with ten matched pairs per intervention, reusing baseline replicates where appropriate. Expand promising or uncertain comparisons toward 100 pairs. Reuse matching seeds where possible. If sampling cannot be paired, use independent groups and say so. Keep providers and models in separate cohorts. Never treat a model change as a world intervention.
5. Include restraint and boundary cases, such as a quiet interval before a tick is due, depleted stores and an unavailable route. Check reload and duplicate delivery of the same tick request for double application. Keep deliberate faults separate from natural history statistics.

Measure the baseline before tuning. Do not change production behavior to improve a score. Isolate suspected defects in reproducible cases and distinguish harness errors from simulation shortcomings.

## What counts as evidence

Capture the starting state, committed changes per tick, durable entity identities, elapsed time, journeys, stocks, ownership, casualties, decisions and relevant recorded causes. Link findings to run, tick and source records. Distinguish attempted actions, rejected operations, narrative claims and committed consequences. Record missing observations as unknown.

For example, follow grain from the barn to a carrier, across the road and into Tristram’s stores. Did it arrive, get lost, or stay put? Did a later decision depend on that outcome? Account for consumption, production and losses where evidenced. Never infer that a shipment occurred just because two counts changed. Treat this as a probe, never a desired plot.

Report separately:

- **Diversity** — predefine meaningful outcomes before scoring. Compare settlement survival, supply status, route access, migration, deaths and control at days 1, 7, 14 and 30. Report frequencies, collisions and how often two runs differ. Ignore UUIDs, prose variation and irrelevant ordering. Show histories that diverged and later converged.
- **Causal depth** — reconstruct supported chains across ticks and sites. Identify the first consequential fork and earliest unsupported transition. Count later actions that use earlier changes. Separate recorded causes, plausible interpretations and contradictions.
- **Coherence** — check conservation, location continuity, irreversible facts, character motives and decisions based on available knowledge. Flag teleportation, resource duplication, unearned knowledge and unexplained reversals. Account for legitimate exceptions.
- **Stagnation** — distinguish justified stability from ignored pressures, repetitive churn and technical failure. Show whether additional time produces new consequences.
- **Sensitivity** — compare outcome rates and effect sizes with uncertainty against ordinary baseline variation. Use worlds as independent samples. Report denominators, incomplete runs and selection effects. Avoid declaring causality from one striking anecdote.

Use a separate read-only evaluation pass on representative, anomalous and randomly selected histories. Blind it to intervention labels and expected outcomes. Require evidence references and an uncertainty judgment. Check citations mechanically where possible. Keep judge disagreements and unsupported judgments visible. Never feed scores or hidden targets back into the simulation.

## Provider isolation and operation

Default to http://127.0.0.1:8080/v1 with model and slot discovery. Run sequentially for one or unknown slots. Follow AGENTS.md local inference rules. Support native tool calls, null content, reasoning preservation and all required telemetry flags. No local output caps.

Support OpenRouter through https://openrouter.ai/api/v1 with an explicitly chosen tool-capable model and OPENROUTER_API_KEY from the environment. Keep the key out of arguments, logs, manifests, errors and saved payloads. Send it only to the intended OpenRouter endpoint. Never forward it to local inference or arbitrary base URLs. Fail clearly on missing configuration. Use bounded backoff for rate limits, record retries and support a per-run request budget for external calls. Never silently switch providers.

Each process needs independent output, temporary state, counters, locks and checkpoints. Reject conflicting writers. Keep shared inputs read-only. Save results incrementally and support safe resume without double-counting completed worlds or replaying committed ticks. If interrupted mid-world without a verified checkpoint, mark that attempt incomplete and restart it cleanly. Test concurrent isolation with offline provider fixtures before either live batch.

Provide this CLI or document equivalent working commands. Create the frozen fixture once before starting either worker.

```powershell
node scripts/test-causal-divergence-prompt.js --export-fixture runs/diablo.json
# Agent worker 1
node scripts/test-causal-divergence-prompt.js --fixture runs/diablo.json --case baseline --runs 100 --days 30 --output runs/local --save
# Agent worker 2, concurrent with worker 1
node scripts/test-causal-divergence-prompt.js --fixture runs/diablo.json --provider openrouter --model $env:OPENROUTER_MODEL --case baseline --runs 100 --days 30 --output runs/openrouter --save
```

## Delivery and handoff

Run both cohorts through completion where available. Track OpenRouter usage across smoke tests, retries, evaluations and resumed runs. Honor configured spending and request limits. Stop the affected worker at its limit and report partial results. For long batches, persist progress, inspect early results and provide exact status, process and resume instructions. Never report planned or running worlds as completed. If one endpoint is unavailable or OpenRouter credentials or model selection are missing, continue the other worker and report the specific blocker. Ask only for missing configuration and never request a key in chat. Keep raw artifacts and credentials out of Git.

Print first-shot results separately from retry recoveries, including rejected calls and exact first errors with secrets redacted. Report calls, rounds, state reads, time, tokens, failures and committed versus expected outcomes. Preserve failed attempts. Produce machine-readable per-world results, a cohort comparison and a short Markdown report with contrasting histories, counterexamples and the strongest supported conclusion about simulation quality.

Add deterministic regression tests for scoring, fixture isolation, counterfactual diffs, provider routing, persistence and recovery. Run applicable suites, ESLint and Git checks. Update this document with shipped usage, measured results, limitations and remaining experiments. Commit focused changes without pushing.
