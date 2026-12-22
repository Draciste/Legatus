# Checking results and comparing runs

Use these offline checks to answer four separate questions. Does a claim
match the evidence selected for this task? Did each Batch answer go to the
right request? Which tasks improved or regressed? How often do two graders
agree on the same error?

Run the examples from the Legatus root with Node.js. The files are public
teaching examples. None of the commands contacts a provider or needs a key.

```text
node scripts/openai-workbench.mjs audit.review references/review-key.json references/review-record.json
node scripts/openai-workbench.mjs batch.check references/batch-check.json references/batch-check-input.jsonl references/batch-check-output.jsonl
node scripts/openai-workbench.mjs trials.compare references/trial-pairs.json
node scripts/openai-workbench.mjs judges.review references/judgments.json
```

You should see a supported finding, two matching answers in reverse order,
one gain alongside one loss, and two shared errors with a missing reference.
Exit zero means the command produced an assessment. Inspect the JSON even
on success. Invalid inputs can give a nonzero exit. Never submit another job
just because an answer fails a check. The read-only MCP can discover these
CLI commands through `find_action`. File access stays with the local caller.

## Audit claims

1. Freeze the source revision, decide which findings the task requires and
   prepare the [key](review-key.json) separately. Keep it away from the
   agent. Give the agent the task and sources, without expected IDs. Include
   a clean control with `expected: []`.
2. Keep the original result. In a separate [record](review-record.json)
   bind its case, revision and attempt to the key using independent job
   records. Set `completed` to true only after checking completion. Review
   meaning before mapping the candidate's IDs to expected IDs. Preserve
   wording, uncertainty and evidence. Give genuine extra findings unique IDs.
3. For each expected ID list acceptable literal titles in `claims`. Optional
   `contradictions` name known opposites. Each approved evidence location
   has the source ID, one-based line number and exact whole-line quote.
   Provide the corresponding source text in the key. Use `source#L2` in
   the finding. LF, CRLF and CR delimit lines. Quotes are case-sensitive.
4. Only an observed claim with a listed title, blank uncertainty and one
   or more approved references qualifies as supported. Every supplied
   reference must be approved for that finding. The listed locations are
   alternatives. If the conclusion needs several lines together, review
   that relationship separately. A stale key, duplicate criterion,
   incomplete run or conflicting identity stops the check.

`matches-key` means all required findings matched these rules with no extras.
`mismatch` flags missing findings or explicit contradictions. `review` leaves
an unfamiliar paraphrase, extra finding, uncertainty or unresolved evidence
for adjudication. Read individual findings even on mismatch. The checker
does not authenticate sources, follow links, execute submitted code or decide
whether an arbitrary argument is true. Retain the original report with the
reviewer's mapping. For schema checks and historical ID counts use
[the workbench](workbench.md#structured-audit-findings-and-benchmark).

## Batch answers

Start from an independently retained [plan](batch-check.json), the
[original request file](batch-check-input.jsonl) and the [downloaded answers](batch-check-output.jsonl).
For your own data copy the complete terminal Batch object to `batch`. Put
only `fileId`, `bytes` and `sha256` from the respective transfer receipts in
`input` and `output`. Preserve the exact bytes, including line endings.
Use a trusted copy of the input hash and Batch ID for `target.inputSha256`
and `target.batchId`. Prepare expectations before inspecting answers.

- `kind: "after-prefix"` requires the same literal `prefix` at the start of
  every string input. The answer must equal the entire remainder exactly.
- `kind: "exact-text"` uses `rows` instead of `prefix`. Supply exactly one
  `{"customId":"fr","text":"coût"}` per original request. Each ID must
  occur once. Keys travel separately from the model's answer.

The [OpenAI Batch guide](https://developers.openai.com/api/docs/guides/batch/)
allows results in a different order. Legatus binds by `custom_id` and
checks the content while reading the same files used for delivery checks.
Only fully completed `/v1/responses` batches without errors qualify. Each
answer needs one completed assistant message with one output text part.
Reasoning items can accompany it. Multiple messages, tools and ambiguous
bindings need separate review. Matching here concerns the extracted text,
not citations or other metadata. For open-ended work use a task-specific
review.

Inspect `delivery` and the top-level `state` first. `matches-key` confirms
all exact answers. `mismatch` identifies a proven difference under the
checked bindings. `unverified` means the evidence was insufficient.
`content` can be null or provisional. The issue sample is capped at twelve,
with full counts and `omitted`. A normal `batches.wait` reports task content
as `not-assessed`. It cannot infer your key. Use [Batch recovery](workbench.md#recover-a-partly-completed-batch)
only for an independently justified retry decision.

## Paired trials and costs

Copy [the comparison plan](trial-pairs.json). Declare two ordered profiles,
the case roster, a family and a stable conditions ID per case, and the number
of repetitions before running. Keep the conditions manifest with the inputs,
model and effort, permissions, environment, budget and pinned revision.
Vary only the intended factor between profiles. Record what actually ran.

Supply one row per observed attempt with a one-based trial, a unique
`attemptId`, a unique `receiptId`, a timestamp with UTC offset, observed
conditions and `state` of `pass`, `fail` or `unverified`. Use simple ASCII
IDs of 1–128 letters, digits, dots, underscores or hyphens. Up to 20,000
planned pairs fit the trial inventory, subject to the 16 MiB JSON file limit.
Archive independent receipts. Different labels alone cannot prove independent
execution. Mark a replay as a replay. Do not silently drop missing slots.

If effects matter, list alternative ordered `traces` per case. Use `[[]]`
when no effect is allowed. Encode the target in each event ID when identity
matters. Record effects from an independent observer starting at the first
event, and supply `traceComplete`. An incomplete compatible prefix remains
unverified. A forbidden observed step fails even if undone. Without a trace
rule the reported verdict carries through. Changed conditions are reported
separately and leave the pair unresolved. Inspect `pairs` for individual
verdicts, including reported and effect verdicts.

- `both`, `gained`, `lost` and `neither` compare the second profile with
  the first. `unresolved` keeps missing and uncertain outcomes in view.
  `netPassBounds` covers possible net changes in pass counts. Pass rate
  bounds are fractions. Neither range is a statistical confidence interval.
- `firstPass`, `anyPass` and `allPass` count cases meeting each criterion
  across the planned slots. Check coverage before interpreting them.
- Use integer `billedMicros` in one agreed currency, `elapsedMs`,
  `inputTokens`, `outputTokens` and `cachedInputTokens`. Enter actual costs
  including failed attempts. Omit unknown metrics. Report retries within
  an attempt consistently, without double counting. Keep estimates, subsidies,
  human effort and balance separate. Large exact totals can be decimal strings.
  `microsPerVerifiedPass` is null on unresolved outcomes, incomplete cost,
  unsafe numeric totals or zero passes. It depends on your verdicts.

## Checking graders

Supply [judgments](judgments.json) with one ID, `left` and `right` per
item and an optional independent `reference` using the same three verdicts.
Use a fixed `seed` and `perGroup` (default five, maximum 100). At most 50,000
rows are accepted. First freeze the paired labels. Then have a reviewer
assess suggested IDs without seeing the graders' answers. Include agreements,
disagreements and abstentions. Resolve contested labels separately.

`falsePass` and `falseFail` count observed errors against binary references.
`referenceDisputesOnAgreements` counts shared binary disagreements with the
reference. An abstention cannot confirm either side. Suggestions select
previously unreviewed IDs in a deterministic order within each label pair.
Estimated error shares weight each pair by its population and describe the
whole input population. They require a binary reference in every populated
group and representative sampling within groups. One label per group is
insufficient for a precise estimate. Inspect raw counts and uncertainty.
See [OpenAI evaluation guidance](https://developers.openai.com/api/docs/guides/evaluation-best-practices/)
and the [review exercises](battlegrounds.md).
