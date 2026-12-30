# SkillOpt Paper Search Scaffolding

## Live JEV search reranking

The server-side JEV reranker is automatically active when `TYPESAFE_API_KEY` is
present in the server environment; there is no separate enable switch. Without
the key, search reports `jev_mode=disabled_no_api_key` and retains the existing
ranking. Never put the key in frontend configuration or send it to a browser.

For eligible topic/relevance searches, JEV reranks up to the first 20 papers in
HybridRanker order. It is skipped for fast searches, exact DOI/arXiv/title
routes, and explicit date sorts. Deep-search routes use the same reranker within
their existing absolute request deadline. Scoring is limited to 8 seconds and
uses concurrency capped at 8; it does not extend the request budget. A timeout,
provider error, or cancellation preserves the complete hybrid order and applies
no partial JEV scores. Missing evidence is skipped rather than treated as a
negative judgment. Cache keys fingerprint only key presence and the pinned
model, rubric, candidate-cap, and reranker-version configuration (never the
secret), keeping keyless, active, and changed JEV variants isolated; cached
responses restore the actual mode that produced their order.

Live scoring sends the search query and candidate paper titles/abstracts to
TypeSafe. Send only content whose external processing is authorized; confirm
privacy, retention, and account terms before configuring the server key. The
runtime integration is separate from the offline evaluation commands below and
does not establish any relevance-quality or efficacy improvement.

## JEV offline relevance evaluation

This offline harness remains an evaluation-only candidate reranker, not a
replacement for retrieval, query generation, or human judgments. It does not
enable or measure the separate live runtime integration above. It uses the
existing HTTP dependency and TypeSafe's documented Score API, pinned to
`jev-1.13.0`.
The installed project skill is `.agents/skills/typesafe-ai/SKILL.md`; GJC
discovers it through `.gjc/skills`. Consult the live
[API](https://docs.typesafe.ai/api.md) and
[model limits](https://docs.typesafe.ai/models.md) before changing the integration.

The checked-in `data/search_eval/jev_public_smoke_v1.json` contains two paired
English/Korean development queries and three public paper abstract excerpts per
query. Its labels are **synthetic**, not independently human-reviewed. The
deliberately simple input order is a fixture baseline, not the production
HybridRanker. This fixture checks API plumbing and replay, not search quality,
Korean generalization, or deployment eligibility.

Explicitly export `TYPESAFE_API_KEY` in the local shell or inject it from a secret
manager. Do not paste a key into commands, source, report files, or frontend
environment variables. The CLI does not implicitly load `.env`; an exported key
alone does not authorize offline CLI network calls, which still require the
explicit `--allow-network` flag. In contrast, the server automatically uses the
key for eligible live searches as described above.

```bash
# Up to six requests; only the public fixture is sent externally.
python -m src.search_eval.jev_eval \
  --input data/search_eval/jev_public_smoke_v1.json \
  --out artifacts/jev-public-live.json \
  --allow-network --max-calls 6

# Deterministic scoring replay: no key or network access needed.
python -m src.search_eval.jev_eval \
  --input data/search_eval/jev_public_smoke_v1.json \
  --out artifacts/jev-public-replay.json \
  --replay artifacts/jev-public-live.json
```

Use fresh output paths; existing reports and inputs must not be overwritten.
Network use is opt-in and bounded by the call cap and deadline. Failed or
malformed provider responses are errors, not invented scores or successful
fallback evaluations. Results retain the same candidate identities; ties retain
their input order. Missing title/abstract evidence is rejected before calling
the provider rather than treated as a verified negative.

Observed API responses round probabilities and scores to hundredths. Validation
allows the resulting bounded rounding error (0.02 across four probabilities,
0.035 for a four-level expected score, plus floating-point epsilon), while still
rejecting nonfinite values, invalid ranges, and larger inconsistencies. Raw
probabilities and scores are retained without renormalization. This numerical
tolerance is not a relevance or confidence threshold.

Inputs use `jev-evaluation-input-v1`, with `evidence_kind` and `queries`. Each
query has `query_id`, `query`, `language`, `split`, `candidates`, and `judgments`.
Candidates contain `paper_key`, `title`, and `abstract`. Complete judgments carry
`paper_key`, grade 0..3, `required`, `excluded`, `evidence_refs`, `author_id`,
`reviewer_id`, and `review_status`. Human-reviewed data requires distinct author
and reviewer identities and evidence references; these declarations do not
authenticate the humans. Do not derive ground truth from JEV itself.

Reports bind input and scoring provenance, retain score probabilities and
confidence, and reuse the identity-based evaluator's nDCG@10, MRR@10, required-
positive Recall@5/10, and excluded-paper handoff metrics. `METRIC` stdout lines
are suitable for local benchmark consumption. The comparison is fixed-pool and
timing is JEV scoring only, not live retrieval or browser latency.
`promotion_eligible` is always false, even for human-reviewed inputs. Deterministic
replay verifies scoring composition, not repeatability of the hosted model.

The reported token cost uses the documented $0.042 per million input tokens,
excluding taxes and other services. Review current pricing and limits before
larger runs. Score confidence is distribution concentration, not a correctness
guarantee; no automatic confidence-based promotion threshold is supplied.
Apply deterministic DOI/author/year filters before preparing candidate pools.
Validate hard negatives, absent metadata, Korean queries, and held-out relevance
judgments before proposing a separate online integration.

Send only content whose external processing is authorized. No-training is not
zero retention; verify the account's DPA/ZDR and query privacy requirements.
TypeSafe's customer agreement also restricts model distillation and imitation;
these outputs are not an unrestricted training-label source.

## Search runtime and evidence contract

Normal SearchPage submission remains **standard**, with `use_llm_search=false`,
six sources (`arxiv`, `connected_papers`, `google_scholar`, `openalex`, `dblp`,
`openalex_korean`) and `max_results=50` per source. Opt-in API `fast_mode=true`
is not a promoted frontend default. Fast capabilities prohibit backend search
GraphRAG, HyDE, cross-encoder, embedding API and embedding precomputation,
including optional work after saving. Later independent frontend graph/reference
requests remain nonblocking and are outside backend search-call cost.

Explicit filters override suggestions: inclusive year bounds, token-boundary
Unicode author matching, and verified arXiv taxonomy categories are hard filters.
Missing metadata fails an active filter rather than silently relaxing it.
Invalid ranges/counts/sources/sorts return 422. Relevance uses fusion;
date sorts put missing dates last, and publication year is not an updated date.
The candidate ranking cap is 80. Exact DOI/arXiv and quoted-title routing must
preserve identity; translated provider queries must be disclosed as executed,
not inferred from analyzer suggestions.

`metadata.executed_query` / `metadata.executed_queries` describe actual execution.
The UI also displays `metadata.partial`, `degraded`, `source_timeouts`,
`stage_modes.source_modes`, and `metadata.save_status`. `result_key` identifies
the rendered/selected result, including same-title papers with different DOIs.
`doc_id` remains a storage reference; review and download resolve the exact
selected record rather than all records sharing a storage ID.

Saving is asynchronous best effort, not durability promised by HTTP 200.
`accepted` means admission, **not saved**; `not_admitted_capacity` means the
save/enrichment slot was unavailable and search results still return;
`not_requested` means no save was requested. `skipped_cache` means no new
save job for cached results; `no_results` means there was nothing to save.
`not_admitted_shutdown` and `not_admitted_disconnect` mean shutdown or
disconnection prevented admission. None of these statuses means saved.
Per-request `query_analysis_mode` fallback and `ranking_mode` failure are
disclosed separately from source failures and startup degradation, using fixed
user-facing messages rather than raw backend diagnostics.
Clients requiring persistence use the explicit save endpoint and its result.
The approved resource contract bounds `search_save_enrichment` to two
outstanding jobs without a waiting queue, with a 30-second monotonic callback
budget. Saving precedes optional work with embeddings disabled. Running blocking
work remains charged until completion; a deadline does not kill a Python thread.
No detached per-request fallback or unbounded retry is permitted. Foreground
partial results are not cached as complete healthy results.

### Finite operation ownership

The bounded labels below are per process/owner, not per request. All reuse
SearchAgent's `_OperationGeneration` accounting: at most two retained
generations per label, each configured with an eight-worker executor.

| Owner / work | Stable labels | Bound |
|---|---|---|
| SearchAgent source operations | `search_all_sources`, `enhanced_search_all_sources`, `search_by_paper_title`, `find_similar_papers`, `llm_context_search`, `search_with_filters` | 6 × 2 × 8 = 96 configured workers |
| SearchAgent nested Scholar | `google_scholar_extra_queries` | 2 × 8 = 16 configured workers; at most 3 submitted variants per generation |
| SearchAgent smart ranking/model work | `smart_search` | 2 × 8 = 16 configured workers; one ranking submission per generation |
| ReAct provider and gap-model work, shared by deep/SSE | `react_search` | 2 × 8 = 16 configured workers; at most 2 simultaneous provider submissions, gap calls sequential |
| Router blocking stages | `search_analysis`, `search_rank`, `search_graph`, `search_cache_io`, `search_llm`, `search_legacy` | 6 × 2 = 12 callbacks; exactly one submission per generation |
| Router save/enrichment callback | `search_save_enrichment` | 2 callbacks; exactly one submission per generation |

There are 16 labels and at most 32 retained generations: **256 configured
executor worker slots**, not 256 necessarily started threads. Applying the
router's one-submission rule gives a conservative **158 simultaneously running
owned-callback upper bound** (144 source/nested/ReAct slots + 14 router callbacks);
the narrower Scholar/smart/ReAct submission limits reduce attainable occupancy.
Nested ownership can occupy both a waiting router callback and source workers,
so they are included in the sum, not mistaken for independent request capacity.
Deep/SSE reuse `react_search`; do not count it again per endpoint or turn.
Model calls run in their owning analysis/rank/LLM/smart/ReAct stage rather than
receiving unbounded per-request labels. These are code admission bounds, not a
measured concurrency or latency guarantee, and exclude library-internal threads.

Cleanup stops new admission/stages and cancels queued work where possible.
Timed-out, disconnected or shutting-down callers do not release ownership of
still-running underlying futures. Router shutdown accounting includes both
router and source owners; retained generations drain only after their futures
finish. Callback admission has no waiting queue or detached-thread fallback.
An admitted save may outlive the client; optional stages still observe the
stop/deadline. Shutdown/drain does not promise forcible thread cancellation.

### Identity-judged replay

The 24-query `data/search_eval/search_review_matrix_v1.json` pairs 12 English/
Korean cases, with 16 holdout queries. The checked-in
`search_review_synthetic_v1.json` is explicitly synthetic, not human judgment.
Commands below are evaluator entry points, not a receipt of successful execution:

```bash
python -m src.search_eval.judged_replay validate --matrix M --capture C --judgments J
python -m src.search_eval.judged_replay replay --matrix M --capture C --mode standard --out B
python -m src.search_eval.judged_replay replay --matrix M --capture C --mode fast --out K
python -m src.search_eval.judged_replay compare --matrix M --capture C --judgments J --baseline B --candidate K --scope routed_replay --out REPORT
python -m src.search_eval.judged_replay capture --matrix M --mode standard --out-dir D --max-candidates-per-query 80
```

`M`, `C`, `J`, `B`, `K`, and `REPORT` are caller-supplied JSON paths; `D` is an
output directory. Capture is explicitly network-enabled, never a unit-test
prerequisite. Repeat capture with `--mode fast` to assemble the other mode;
conflicting responses for one request key must be resolved into one documented
frozen snapshot, not mode-specific answers. Replay is offline and uses exact
effective provider requests: provider, operation, effective query, filters, sort,
limit, cursor and API version. Unsupported requests are explicit replay misses,
never an original-query or live-network fallback.

Schemas use `search-review-{matrix,capture,judgments,run,comparison}-v1`.
Canonical compact sorted-key JSON hashes bind matrix, capture, judgments and
runs, excluding each artifact's own hash. Judgments bind query ID to canonical
paper identity with integer grade 0..3, required/excluded booleans and evidence,
author/reviewer provenance. Excluded papers have zero gain and cannot be required;
duplicate/conflicting identities cannot earn repeated credit. Unjudged is unknown,
not a verified negative. At most 80 union identities per query are eligible.

Promotion requires independently authored and separately human-reviewed frozen
judgments covering every compared top-10 identity and declared required positive,
complete effective-request replay, and pinned baseline revision
`99c77237d8a8d2adb6e6e73419cc79213aa1357d` with its actual tree/dependencies/model/
policy configuration. Baseline and candidate need isolated source environments;
current code plus an old revision label is not the baseline. Compare standard
baseline against opt-in fast candidate with otherwise identical requests.
Zero unrounded regression is required in nDCG@10, MRR@10, Recall@5/10 across
aggregate and all language/intent/filter slices, for both matrix and holdout.
Every baseline required top-10 hit must remain; excluded-paper handoff cannot
increase per query or aggregate. Browser evidence must establish nonblocking
optional enrichment independently.

Compare exit codes: 0 structurally completed (inspect `promotion_decision`),
2 invalid schema/binding, 3 inconclusive evidence, 4 qualifying regression.
Synthetic, fixed-pool, missing baseline, incomplete judgments/replay or missing
independent evidence cannot qualify promotion. Neither replay nor ranker-only
timing measures live provider latency or browser paint; declared-positive recall
is not global live-corpus recall. No CLI automatically changes defaults.
No real-human qualification or live-speed evidence is asserted here; the normal
standard default remains unchanged.

## Phase 6: default-off observability evidence

Phase 6 adds a read-only evidence plane around sealed `skillopt-run-request-v2`
and `skillopt-run-result-v2` capabilities and the exact active coordinator
artifacts: `skillopt-orchestrator-status-v2`,
`skillopt-orchestrator-journal-v2`, and
`skillopt-orchestrator-heartbeat-v2`. Its canonical summary is
`skillopt-attempt-observability-v1`. The separate
`approved-skillopt-policy-v3` capability remains evaluation approval only and is
not an observability input or deployment authorization. Summaries never carry raw
prompts, policy content, queries, user/session data, credentials, URLs, or logs.

The evidence ladder is strictly ordered:

`fixture < compatibility < measured_research < shadow < production`

A lower class cannot satisfy a higher gate. This phase constructs compatibility
evidence only; caller labels cannot construct fixture, measured-research, shadow,
or production evidence. In operational terms, production remains unsupported
and activation is a no-go. Wave 3 cannot begin without explicit external authority.
The observability module is not a promotion authority, never mutates runtime state,
and always requires `authorization_status=not_authorized`, runtime default-off, and
zero runtime traffic.

```bash
python -m pytest -q tests/test_skillopt_observability.py
```

## Ranking sweep — the real ranker against the labelled benchmark

`score_retrieval_results` had only ever been fed `build_fixture_retrieval_results`,
whose own docstring says it is not a live search claim. `src/search_eval/ranking_sweep.py`
supplies the missing half: it ranks a real candidate pool with the production
`HybridRanker` and scores it with that same scorer.

```bash
python -m src.search_eval.ranking_sweep capture              # once; needs network
python -m src.search_eval.ranking_sweep sweep --weights 0 0.5 1 2 4
```

`capture` queries arXiv, OpenAlex and DBLP (no API key) for each benchmark query
and pins the union by sha256. `sweep` then ranks that fixed pool at each weight,
so every arm sees identical candidates and only the fusion varies. Records come
out as `measured` evidence bound to the pool hash.

### Result: the benchmark cannot resolve the cross-encoder weight

The sweep was run three times and reversed twice. The history matters more than
any one table, so it is recorded here.

| run | queries | verdict |
|---|---|---|
| 1 | 8 | `0.0` best; quality degrades monotonically with weight |
| 2 | 24 | `2.0` best — the exact opposite |
| 3 | 24, debiased | no difference: nDCG@10 spans 0.2866–0.2979 across `0.0`–`4.0` |

Run 2 reversed because of how the added queries were written: many paraphrased
the target paper's own title (`"adam stochastic optimization method"` for
*Adam: A Method for Stochastic Optimization*), and phrase restatement is exactly
what `ms-marco-MiniLM-L-6-v2` is trained to reward. Splitting run 2 by query
type showed the effect concentrated in those queries.

Run 3 rewrote every query whose text covered ≥60% of a ≥4-word target title,
as a rule fixed before re-measuring rather than after seeing results. The effect
disappeared. Absolute scores also dropped (0.40 → 0.30) because the queries no
longer hand the answer to a lexical matcher — the benchmark got harder and more
honest at the same time.

`CROSS_ENCODER_RRF_WEIGHT` stays `0.0`, but the reason is now performance, not
quality: no weight measurably beats another, Recall@10 mildly prefers low
weights, and `0.0` is the only value that lets the ranker skip the model pass
entirely. Settling it properly needs click data, not this instrument.

Caveats that bound all three runs: 24 hand-written queries, and labels matched
by case-insensitive substring over title+abstract — which cannot distinguish
"ranked the canonical paper first" from "some paper mentioned the phrase".
Queries whose target title is one or two words (*Mamba*, *Informer*,
*Batch Normalization*) are especially weak for this reason.

## Measured ranking quality from real clicks

Everything else in this directory scores *fixtures*. `src/search_eval/click_metrics.py`
is the one evaluation path scored from behaviour: it reports MRR@k, CTR@1/5/k,
and the clicked-rank histogram. It is read-only, offline, and imports nothing
from the approval chain.

```bash
python -m src.search_eval.click_metrics --days 30              # anonymous + signed-in
python -m src.search_eval.click_metrics --days 30 --by-variant
python -m src.search_eval.click_metrics --source events        # signed-in only
```

It reads two ledgers, and the default is the one with the volume:

- **`analytics`** (default, `data/analytics.db`) — the consented first-party
  channel, which covers anonymous visitors. Impressions are the existing
  `search` event, clicks the existing `paper_select` event; no new event type
  and no new tracking identity were introduced.
- **`events`** (`data/events.db`) — the `user_events` ledger, which only records
  signed-in users. It held **zero** clicks over four months and eight
  `query_submit` rows in thirty days, which is why it cannot be the primary
  source.

The two are joined by `search_id`: a random value minted per search, sent with
the impression and echoed on each click. Deliberately **not** a hash of the
query — 48 bits of sha256 over a common academic search is reversible by
dictionary, and this channel promises not to carry search text. The payload
sanitizer strips anything matching `query`/`title`/`paper`/… before storage, so
the promise is enforced rather than merely intended; `test_click_metrics.py`
pins it.

Coverage is bounded by consent: visitors who decline analytics contribute
nothing, so treat the numbers as a sample rather than a census.

`--by-variant` groups impressions by `ranking_variant` (the cross-encoder RRF
weight `ce_w=<value>`, with a JEV fingerprint appended only when live JEV
scoring completed, and `named=1;` in front when the search led with a paper it
confirmed the query names), which is how
`CROSS_ENCODER_RRF_WEIGHT` should be settled: change it, let both variants
accumulate impressions, compare MRR@10. Cache hits are excluded from that split
because a cached body retains the exact ranking variant and outcome from when it
was written. Clicks with no recorded position appear as `clicks_without_rank`
rather than being scored or dropped.

This output is the `measured` evidence class the approval chain below asks for —
fixture evidence validates the pipeline only.


This directory documents the offline foundation for applying Microsoft SkillOpt
to Jiphyeonjeon paper search, including the PR0-PR2 artifact-only automation
boundary and the PR2.5 accepted-import-to-approval trust chain.

PR1 intentionally avoids production search behavior changes. It adds:

- a baseline QueryAnalyzer search skill description;
- a synthetic/public benchmark fixture;
- an execution-control matrix;
- candidate artifact metadata checks;
- rollback metadata checks.

The v1 scope is QueryAnalyzer standard search only. `use_llm_search`, HyDE prompt optimization, and RelevanceFilter prompt optimization are later phases and are excluded from v1 promotion metrics.

See also:

- `docs/skillopt_search/operations.md` — PR0-PR2.5 safety, ownership, lifecycle,
  recovery, quarantine, and operator contract;
- `data/search_eval/skillopt_paper_search_v0.json`
- `data/search_eval/skillopt_execution_control_v0.json`
- `data/search_eval/skillopt_candidate_artifact_example.json`
- `src/search_eval/skillopt_contract.py`

## PR0-PR2 automation boundary

The repository-side automation foundation is deliberately uncredentialed and
default-off. It may construct a versioned, hash-bound handoff request in dry-run
mode or validate an externally produced result in import-only mode. It does not
launch SkillOpt, access a provider or network, approve a candidate, append reward,
set runtime policy environment variables, or change production traffic.

Operators and implementers must follow
[`operations.md`](operations.md). In particular, an imported result remains
untrusted until its exact request identity, declared runner metadata, paths,
hashes, resource caps, privacy flags, sanitized log digests, and attestation
fields are internally consistent. Signature-backed runner provenance is not
verified until PR3. Invalid imports are quarantined and never proceed to
evaluation or runtime use.

Use `python -m src.search_eval.orchestrator` for the credential-free coordinator
CLI. Successful imports atomically publish canonical, hash-bound local candidate
and summary copies under `artifacts/accepted_*`; downstream evaluation must use those fixed
copies, not the external runner's mutable source paths recorded for provenance.
Every authoritative operation resolves one deployment-owned canonical context
from `SKILLOPT_AUTHORITY_CONTEXT_PATH`. That context pins the coordinator root,
namespace and ID, the exact trusted-policy path/bytes/identity, and issuer,
verifier, and store allowlists. Missing or changed pins fail closed; requests and
API calls cannot select or override that authority.

PR2.5 closes the next trust boundary: offline approval accepts only the canonical
`artifacts/acceptance_manifest.json` published by that coordinator. The exporter
revalidates the sealed request/result, accepted snapshot, request/result IDs, and
the dataset, execution-control, and baseline hashes used by the
evaluation. There is no `best_skill_path` argument that can bypass this chain.

The authoritative consumer schema is `approved-skillopt-policy-v3`. Operators
must use its fully revalidating loader, which replays the canonical v2 acceptance
manifest, sealed request/result, evidence and output snapshots,
compatibility/custody identities, authority policy/store receipt, usage/privacy
receipts, and disabled runtime-policy bytes before returning a typed object.

Raw dictionaries are never approval capabilities, even when their fields and
hashes look self-consistent. Existing v0/v1 approvals, `best_skill_path`,
`external_run`, version relabels, and synthesized acceptance hashes fail closed.
Rerun sealed import and approval to produce v2; there is no auto-upgrade or
v0-to-v2 converter.

## Runtime application gate

The runtime hook is now wired only into the standard `/api/search` QueryAnalyzer path.
Generic `SearchAgent.smart_search`, `SearchAgent.llm_context_search`, `search_with_context`, HyDE,
RelevanceFilter, and `use_llm_search=true` paths do not receive the SkillOpt policy block.

Production remains default-off. To apply an externally approved SkillOpt candidate policy, all of
these environment gates must be present:

SkillOpt evaluation and approval artifacts are not production authorization and
require a separate external approval and deployment system.

- `SKILLOPT_SEARCH_POLICY_ENABLED=true`
- `SKILLOPT_SEARCH_POLICY_PATH=/absolute/path/to/approved_skillopt_policy.md`
- `SKILLOPT_SEARCH_POLICY_HASH=sha256:<sha256-of-policy-file-bytes>`
- optional `SKILLOPT_SEARCH_POLICY_SCOPE=query_analyzer_standard_search`

When enabled, the policy file must be UTF-8, a regular file, under 16 KiB, hash-pinned, and must
state the v1 safety invariants: QueryAnalyzer standard search only, no `use_llm_search`, no HyDE,
and no RelevanceFilter prompt promotion. Invalid configuration fails closed: no policy is injected,
a warning is logged, and baseline QueryAnalyzer behavior continues. Cache keys include the validated
policy hash so policy and baseline results cannot reuse each other's 24-hour analysis cache entries.

## Manual external SkillOpt training / approval pipeline

The repo now includes a dev-only bridge for the upstream Microsoft SkillOpt trainer.
SkillOpt itself remains an optional external dependency; production does not import it.
The commands below are manual instructions for a separately controlled external
environment. The PR0-PR2 repository coordinator treats rendered commands and
generated modules as inert artifacts and never executes or imports them.

For the v1 canonical-reward materializer, the generated directory is only a
logical bundle. Never copy or symlink it into an upstream checkout. Create a new,
hermetic executable tree exclusively through
`stage_skillopt_search_benchmark_v1(...)`, then execute only the hash-bound
`train_argv` and `eval_argv` returned by that staging API.

1. Materialize the SkillOpt-compatible benchmark tree with
   `src.search_eval.skillopt_materializer.materialize_skillopt_search_benchmark(...)`.
   The generated tree follows the upstream custom benchmark contract: split data,
   `skillopt/envs/jiphyeonjeon_search/{dataloader.py,rollout.py,adapter.py}`, seed
   `initial.md`, and a YAML config.
2. In a SkillOpt checkout, register `JiphyeonjeonSearchAdapter` using the manifest's
   registration snippet, then run the manifest's `python scripts/train.py --config ...`
   command. The expected optimizer output is a `best_skill.md` artifact.
3. Score baseline and candidate production-like retrieval outputs with
   `src.search_eval.retrieval_eval.score_retrieval_results(...)`. The approval gate
   requires each split baseline record's `evaluated_skill_hash` to match the pinned
   baseline skill and each candidate record's hash to match the accepted candidate.
   It then
   requires candidate `nDCG@10` to improve baseline by at least `+0.01`, MRR/Recall guardrails not to
   regress, latency/token/cost estimates not to regress, and the wrong-paper handoff
   rate not to regress.
4. Import the sealed external result through `src.search_eval.orchestrator`, then
   export only its canonical `acceptance_manifest.json` with
   `src.search_eval.approved_policy.export_approved_skillopt_policy(...)`. The API
   requires both `acceptance_manifest_path` and its `run_root`; it derives the
   accepted `best_skill.md` internally. This writes
   `best_skill.md`, `approved_policy_artifact.json`, and a disabled `runtime_env.sh`
   template containing the exact policy path/hash/scope with
   `SKILLOPT_SEARCH_POLICY_ENABLED=false`. PR2.5 and the 0% handoff never generate
   an enabled environment; PR6 must create any separately reviewed rollout manifest.

PR2.5 verifies repository-local consistency, not external-runner authenticity.
The attestation reference remains descriptive until PR3 verifies a signature or
trusted statement against an approved runner identity. Do not treat
v3 approval artifacts as deployment authorization; approver identity, expiry, shadow evidence,
canary routing, telemetry, and rollback automation remain later gates.

### Selection split coverage requirement

The live SkillOpt trainer evaluates candidate edits on the generated `selection` split
before any offline retrieval approval/export. Upstream SkillOpt names this same split
`val`, so the materializer mirrors `selection/items.json` to `val/items.json`.

The selection/val gate must include at least two public/synthetic queries and must cover
both:

- `author_search` with a high-confidence author+concept canonical paper-title anchor;
- `method_search` with a high-confidence method/architecture canonical paper-title anchor.

This prevents a method-search improvement from being rejected solely because the gate
only exercises author search, and prevents aggregate retrieval metrics from hiding a
selection-critical canonical-title recall miss. Approved exports persist
`selection_gate` evidence, including the required intent coverage and per-query
`nDCG@10`/`Recall@10` pass status.

The upstream-required physical `test/` directory is explicitly the logical
`optimizer_test` split. It is visible to SkillOpt and can be used for optimizer
diagnostics, so it must never be described as a release holdout or as production
approval evidence. Generated item metadata and both materialization/staging
manifests preserve the `optimizer_test -> test` mapping.

The independent release holdout belongs only to the post-optimization approval
boundary. Its path, hash, generation, labels, manifest, and rows are not inputs to
materialization or hermetic staging and must not appear in generated inventories,
configuration, argv, mounts, reward evidence, reflection, or candidate output.
Approval may bind and reveal that separate holdout only after optimizer selection
has completed; optimizer-test results cannot substitute for that release gate.
The release manifest is accepted only under the deployment-owned
`SKILLOPT_RELEASE_HOLDOUT_AUTHORITY_CONTEXT_PATH`. That canonical context pins
manifest issuer, evaluator and verifier allowlists; the immutable-store root,
ID, namespace and object prefix; governance-compliance retention; receipt/ACL
issuers and hashes; and a validity window. The manifest binds the context hash
and the exact store receipt, while evaluation reopens the stored holdout bytes
and rechecks the authority before and after terminal mutation. A v3 approval
persists only a narrow capability reference and replays the complete release
manifest/precommit/status/journal/evaluation/store chain on every load. This is
same-domain Wave1-2 evidence and does not claim Wave3 cryptographic authenticity.

Persisted v3 approval artifacts explicitly state `evaluation_status=qualified` and
`authorization_status=not_authorized`. Their `evaluation_evidence` marks CI/demo
records as `fixture`; measured records require a capture ID/hash and positive
latency measurement. Fixture evidence validates the pipeline only and cannot
authorize runtime use.

Dataset and execution-control identifiers are canonical self-hashes. Reward-memory
duplicate detection and append run under one cross-process lock, and iteration
artifacts are staged before the positive reward append so partial failures remain
retryable without committing reward.

CI uses deterministic fixture retrieval outputs to verify the materialization, scorer,
and approval/export contract without live APIs. A live SkillOpt run still requires the
external `skillopt` package and separately authorized model credentials. Those
requirements do not apply to credential-free PR0-PR2 dry runs or validation of
synthetic imported fixtures. Production-like captures are a later privacy-reviewed
evaluation input, not a coordinator precondition.

Approval v2 files are audit-only historical evidence. They are not accepted by
the v3 loader and must never be relabeled or upgraded in place; regenerate the
acceptance and approval chain to obtain a canonical v3 artifact.

## Canonical v3 post-approval bookkeeping loop

After an approved `best_skill.md` has been exported, the continuous optimizer can
record one safe post-approval iteration without changing production behavior:

1. Load the persisted `approved_policy_artifact.json` with
   `src.search_eval.continuous_optimizer.load_approved_policy_artifact_from_path(...)`.
2. Build an optimizer decision with
   `build_optimizer_decision_record(...)`. The decision is accepted only when the
   approved artifact, baseline/candidate eval payloads, dataset, execution-control
   file, and baseline skill all match their recorded
   hashes. Eval payload hashes include every key, so hidden extra fields cannot
   bypass approval lineage.
3. Append reward memory with `append_reward_memory_entry(...)`. This API reloads
   the persisted approved artifact from disk, verifies both schema and file hashes,
   rejects duplicate `run_id` / duplicate approved artifact entries, and rejects
   rolled-back, quarantined, rejected, hash-mismatched, or holdout-leaked outcomes.
4. Create the next iteration seed with `build_next_iteration_seed(...)`. The next
   baseline is the accepted candidate hash, and a different holdout generation id
   is required so repeated optimization cannot train against the same holdout
   feedback.
5. Optionally create a live-canary handoff with `build_live_canary_handoff(...)`.
   The handoff remains `rollout_fraction=0.0` and only records manual approval
   evidence, artifact freshness, expiry, and rollback SLA. It does not enable live
   rollout by itself.

For a single dev/eval bookkeeping step, use
`run_continuous_optimization_iteration(...)`. It writes:

- `optimizer_decision.json`
- `reward_memory_entry.json`
- `next_iteration_seed.json`
- optional `live_canary_handoff.json`
- `continuous_iteration_manifest.json`

The iteration manifest binds all operating artifacts by path and SHA-256 hash.
It is intentionally a bookkeeping/orchestration layer only: SkillOpt training,
production traffic collection, and runtime policy enablement remain external and
manual-gated.

## Legacy candidate-generation characterization

The `skillopt-candidate-generation-manifest-v0` helper remains readable only for
fixture/dev characterization. It is deprecated with `authority=none`,
`evidence_class=fixture`, `authorization_status=not_authorized`, and
`authoritative_use=false`. It is not exported from the authoritative package
surface and cannot feed approval, reward, optimizer, shadow, or canary
consumers. For historical fixture work only, record a run with
`src.search_eval.skillopt_candidate_generation.record_candidate_generation_manifest(...)`.
Likewise, v0 materialization remains byte-compatible for fixture/dev replay only;
it is not measured compatibility evidence, trusted provenance, or authorization.

The generated `candidate_generation_manifest.json` binds:

- the materialized benchmark manifest path and hash;
- materialization source hashes for dataset/control/baseline skill;
- the generated `best_skill.md` path and hash;
- the external runner, command, run id, completion time, and explicit
  `raw_user_logs_included=false` / `pii_included=false` evidence;
- `requires_approved_export=false`, which prevents this legacy fixture from
  entering approval or any upgrade path.

This wrapper intentionally does not reimplement SkillOpt or launch model-backed
training. It records a reproducible fixture boundary only.

## Operator summary artifact

`run_continuous_optimization_iteration(...)` now writes both machine-verifiable
and operator-friendly artifacts. In addition to the manifest, it emits
`continuous_iteration_summary.json`, which summarizes:

- run id and reward delta;
- candidate/baseline/approved artifact hashes;
- reward-memory append status and entry hash;
- next baseline hash, without any release-holdout generation or feedback;
- live canary state, approver, approval/expiry timestamps, rollback SLA, and
  `rollout_fraction=0.0` when a handoff is present.

The summary remains hash-bound by the iteration manifest, so it is safe to use as
an operator-facing packet without weakening the underlying JSON artifact checks.
The optimizer retains only an opaque v3 approval receipt containing file/schema,
skill, baseline, dataset, control, rollback, and default-off anchors. It does not
retain or emit release-gate capability, holdout metrics, thresholds, evaluator
identity, generation identity, labels, rankings, prompts, or per-query detail.
Reward memory is committed atomically and idempotently before the terminal
summary/manifest are atomically published; retry reconciles an identical prior
commit instead of appending a second reward row.
