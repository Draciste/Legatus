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
one gain alongside one loss, and two shared errors with two missing references.
Of five rows, three have matching binary decisions. Both reviewed agreements
(`one` and `three`) disagree with their reference. The other agreement (`two`)
and the nonbinary row (`five`) have no reference. Some strata are unsampled,
so these counts do not give a point estimate for the whole population.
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
   reference must be approved for that finding. A stale key, duplicate
   criterion, incomplete run or conflicting identity stops the check.

By default, each excerpt is sufficient on its own. For a conclusion that
depends on both a rule and an exception, put
`"evidenceSets":[["terms#L2","terms#L5"],["summary#L1"]]` on the expected
finding. Cite both lines from the terms or the one equivalent summary.
Declare all three locations in `evidence` and use each in at least one set.
Partial coverage requires review. A reviewer still needs to check whether
each group actually supports the conclusion.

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
unverified. A forbidden observed step fails even if undone.

When two reads can commute, replace `traces` with
`"order":{"events":["readA","readB","send"],"before":[["readA","send"],["readB","send"]]}`.
Either read may come first. Require every event exactly once. Use different
IDs for separate occurrences. Cycles, repeated edges and unknown endpoints
invalidate the plan. Limits are 2,048 events and 8,192 dependencies per case.

For an independently observed handoff add `"checks":{"to":"A","count":1}`
to the case and `"observations":{"to":"A","count":1}` to each run. Allow
1–128 named checks with literal booleans, safe integers or visible strings
up to 1,024 UTF-16 units. Omit an unknown observation. A missing field leaves
the result unverified unless another check already proves failure. A wrong
recipient fails even if the run reported success. Extra keys are invalid.
Inspect the names and counts under `pairs[].sides[].checks`. The output
omits the observed values. Keep unredacted inputs private.

These checks can downgrade a reported pass but cannot create one. Without
effect or observation rules the reported verdict carries through. Changed
conditions leave the pair unresolved. The profile's `differentConditions`
is included in `unverified`. Compare individual verdicts under `pairs`.

- `both`, `gained`, `lost` and `neither` compare the second profile with
  the first. `unresolved` keeps missing and uncertain outcomes in view.
  `netPassBounds` covers possible net changes in pass counts. Pass rate
  bounds are fractions. Neither range is a statistical confidence interval.
  Inspect `families[].excludingFamilyNetPassBounds` for a change of sign
  when removing one family. It is null for a single family.
- `firstPass`, `anyPass` and `allPass` count cases meeting each criterion
  across the planned slots. Check coverage before interpreting them.
- Use integer `billedMicros` in one agreed currency, `elapsedMs`,
  `inputTokens`, `outputTokens` and `cachedInputTokens`. Enter actual costs
  including failed attempts. Omit unknown metrics. Report retries within
  an attempt consistently, without double counting. Keep estimates, subsidies,
  human effort and balance separate. Large exact totals can be decimal strings.
  `microsPerVerifiedPass` is null on unresolved outcomes, incomplete cost,
  unsafe numeric totals or zero passes. It depends on your verdicts.

For an itemized bill, add
`"charges":[{"id":"parent","micros":2},{"id":"child","micros":3}]` to the
run. The optional inclusive `billedMicros` must then be 5. Use one globally
unique ID per billable request, including every paid retry. Within one run
an identical receipt counts once. Use null for an unknown amount until the
same ID has a measured value. Zero is a confirmed price. Conflicting amounts,
an unsafe sum, a total with missing items or reuse in another run are invalid.
Use an inclusive total alone if exclusive amounts are unavailable.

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

`missingReferences` counts omitted labels. `unresolvedReferences` counts
explicitly unverified references. Check `reviewedBinaryAgreements` before
interpreting the number of shared errors. Each grader's `falsePassBounds`
and `falseFailBounds` include all possible outcomes of unresolved or missing
binary references. To see the impact of a bad approval versus a missed
success, add `"errorCosts":{"falsePass":4,"falseFail":2,"abstain":1}` at
the top level. `lossBounds` uses these nonnegative integer weights, charging
each abstention once. These are decision weights, independent of API billing.

See [OpenAI evaluation guidance](https://developers.openai.com/api/docs/guides/evaluation-best-practices/)
and the [review exercises](battlegrounds.md).
