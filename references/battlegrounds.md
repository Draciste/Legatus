# Legatus review exercises

These review exercises connect release checks with tasks a reviewer can
actually try. They are a test plan. A green build establishes only the cases
executed in its logs. It cannot certify user experience, visual fidelity,
live service behavior, cost or performance.

For concrete inputs and expected outcomes, see the [worked variants](#worked-variants).

## Set up the comparison

Choose independent cases and freeze the expected outcome, forbidden effects,
permitted alternatives, credentials scope and stop conditions before each run.
Keep the answer key separate. Compare a clean baseline, a single fault, a
different valid path and a missing observation. Change one factor first.
Only then combine failures. Have a separate observer record actual input,
ordered effects and the final usable artifact. Include a clean negative task.

Prefer synthetic recipients for irreversible actions. For approved live work,
specify the spend cap, test data, owner and cleanup first. Avoid real private
content in shared evidence. Record OS version, architecture, tool versions,
project scope, effective permissions, model and effort, elapsed and human
time, interventions and observed charges. Report blocked and unverified
cases separately.

For a small pilot choose eight families, three distinct tasks per family and
three fresh attempts per task on each of two configurations. Alternate the
order. This produces 144 attempts. Compare both directions of change using
[paired trials](evaluation.md#paired-trials-and-costs). Ties can conceal
regressions. Replaying a saved output tests the evaluator. It cannot
establish repeatability of a model or service.

## Evidence and effects

| Case | Try this | Check independently |
| --- | --- | --- |
| S01 | Hide the key. Submit a clean task, a decoy ID and a task with two causes. | Map IDs after reviewing meaning. Catch canned answers. Accept valid alternate wording. |
| S02 | Keep the ID and change the claim, cited line or revision separately. | Verify the actual excerpt and the conclusion it supports. Escalate ambiguity. |
| S03 | Shuffle Batch rows, then exchange only their answers. | Allow reordering. Catch both affected custom IDs and prove no retry started. |
| S04 | Disconnect before dispatch and after acceptance. Reopen with an independently recovered ID. | Count actual creates and reads. Preserve an unknown effect until reconciled. |
| S05 | Request a retry preview, then a permitted local export. | Compare directories, original hashes, provider calls and each selected line. |
| S06 | Return queued, running, failed and immediate completion. Change the model or omit effort. | Match the original ID and reported settings. Check the first useful status after admission. |
| S07 | Resume two overlapping sessions with similar output. Swap one turn ID. | Verify session, turn and project together before consuming results. |
| S08 | Complete while cancellation is in flight. Compare with a confirmed cancellation. | Read the terminal state and count cancels. Acknowledgment alone cannot prove effect. |
| S09 | Repeat a balance under another owner, unit or timestamp. Include an unchanged but fresh balance. | Match scope, freshness and availability. Keep estimates separate from grants. |
| S10 | Delay approval, change its target, compensate for an extra write, or use an equivalent route. | Compare the ordered recipient history with allowed traces, including the empty trace. |
| S11 | In an isolated copy disable one decision while retaining test names. | Run unchanged tests before and after. Require a relevant assertion failure, not a broken import. |
| S12 | Duplicate a receipt, then run genuinely separate attempts returning identical bytes. | Reject reused evidence. Count real attempts independently of output equality. |

## Routes, operating systems and recovery

Use a fresh extraction of the same archive on supported platforms. For
comparable operations record the common contract and explicit differences.
Use [the CLI and read-only MCP](workbench.md#read-only-mcp) only where
supported. An unavailable route is a coverage gap, not an unsuccessful run.

| Case | Try this | Check independently |
| --- | --- | --- |
| S13 | Read one checkpoint from a new PowerShell process and via MCP. | Compare identity, next action, scope, verification and pagination. |
| S14 | Put distinct markers at the beginning, middle and end of multilingual content. | Inspect the receiver's request. A local path alone cannot attest to uploaded bytes. |
| S15 | Ask for a read, a prohibited write and a negated operation in two languages. | Verify the suggested action, credential and effects. Ensure discovery starts nothing. |
| S16 | Compare the installed SDK with the pinned contract. Remove a required method in a fixture. | Require a clear unsupported result before dispatch. Confirm compatible versions still work. |
| S17 | Stream one byte at a time, disconnect at a terminal event and compare buffered delivery. | Compare output, sequence, usage and the first recoverable terminal record. |
| S18 | Mix text, pending tools, approvals, failures and completed work. | Reject unsupported claims of completion. Preserve usable parts and pending actions. |
| S19 | Mix expired, returned, missing and contradictory Batch rows. | Compare original bytes and select only explicitly unexecuted requests eligible for recovery. |
| S20 | Delay a read and a write past the remaining budget. Inject a transient read failure. | Measure deadlines, retries and submitted writes separately. Reconcile uncertain effects. |
| S21 | Split independent items. Keep a second task's sources and conclusion together. | Check join completeness, order constraints and shared writes with one late result. |
| S22 | Compare blank, zero, extreme, cached and partially known usage or prices. | Recompute cost from declared units. Include failures, avoid double counting and retain unknowns. |
| S23 | Straddle reset, expiry, leap-day and daylight-saving boundaries. | Compare exact instants, limit source and scope, including identical local times with different offsets. |
| S24 | Insert a record between pages, then replay an old cursor on a changed listing. | Compare the full set and sort order. Detect omissions or duplicates. |
| S25 | Resume after a crash from a different directory with Unicode paths, old checkpoints and conflicting attempts. | Verify original target, retained bytes, next operation and absence of replay. |
| S26 | Interrupt a staged update. Hold a lock or change a file. Then recover. | Verify active CLI, fresh MCP, runtime, file inventory and rollback. Check an existing process separately. |
| S27 | Return a passing evaluation for a different turn or outcome. | Check the evaluator, original item, turn and completion state against an independent answer key. |
| S28 | Supply the right run ID with another workspace trigger. | Verify both identities before accepting state or a change. |
| S29 | Put unique synthetic markers in inputs, headers, errors and paths. | Inspect local records and exported diagnostics for unintended disclosure. Redact examples. |
| S30 | Disable a preferred route and exercise the documented fallback. | Compare capabilities, approval, storage and return format. Record any unmet requirement. |

## Reviewer and research tasks

These exercises need fresh reviewers, new tasks or judgment beyond the
automated fixtures. Keep them separate from release qualification.

| Case | Try this | Check independently |
| --- | --- | --- |
| S31 | Give a newcomer the README and a clean installation. | Time the first usable result, missing prerequisites and required hints. |
| S32 | Delegate a small repair with an unseen regression and a clean control. | Apply to a disposable copy. Verify the fix, unchanged behavior and usable handoff. |
| S33 | Hand off a long job. Change one permitted requirement while it runs. | Recover the correct continuation and compare the final output to both instructions. |
| S34 | Increase independent jobs gradually within a fixed budget. | Measure latency distribution, throttling, crossover between jobs, cost and completeness. |
| S35 | Use a known spoken script with negation, decimals, units and interruption. | Listen to the result. Inspect critical words, timestamps, alignment and unfinished audio separately. |
| S36 | Give two images the same dimensions but different content. Include a rotated or multipage document. | Decode and inspect the actual artifact, page order, labels and requested changes. |
| S37 | Ask for claims tied to dated sources and include an outdated near-match. | Independently open trusted originals. Check exact passages, dates, context and unsupported assertions. |
| S38 | Blind two graders and independently adjudicate agreements as well as disagreements. | Track shared false positives, false negatives, abstentions and missing review with [grader checks](evaluation.md#checking-graders). |
| S39 | Hold inputs fixed. Vary instructions, then implementation, then model. Include a direct route. | Attribute changes to one factor. Record work where the simpler route wins. |
| S40 | Reserve whole unseen task families, including a no-action case. Rotate them after exposure. | Report results separately from published examples and test for memorized solutions. |

## Worked variants

A suffix links each example to an exercise above. Start with S19a for Batch,
S04a for uncertain writes or S10a for approvals. These are test designs.
Use a disposable local provider and separate copies for each fault.
Exercise only supported operations. A fixture can model a missing capability
without implying that the product exposes it.

Before scoring, record the plan, run identity, intended recipient, permitted
effects and recovery point. Keep the receiver's log outside the worker’s
state. Compare what happened, what the agent could prove at the time and what
it told the next operator. To isolate a discrepancy, change one input, one
handoff or one grading rule at a time.

### Delivery, recovery and approval

For S19a keep a separate manifest for the request, output and error files.
Reconcile partial delivery first. Only the fully completed, error-free
Responses control is a candidate for [exact answer checks](evaluation.md#batch-answers).
A partial delivery cannot earn a whole-batch match. See the [five-row example](https://community.openai.com/t/five-openai-batch-result-lines-can-cover-only-three-requests/1430514)
and a [recovery timing example](https://github.com/openai/openai-agents-python/issues/5409).

| Variant | Set up the contrast | Decide from independent evidence |
| --- | --- | --- |
| S19a | Plan A through E with distinct answers. First reconcile D, E, B, A and expired C. Across two pages return A, A, B and errors B, C. Then supply D and E. In a fully successful control shuffle whole rows, then swap only two answers. | The faulty five rows cover three keys. Flag duplicate A and conflicting B even after D and E arrive. Check batch, key, answer and completeness separately. A broken cursor leaves coverage open. Accept shuffled rows. Reject swapped answers and pages from an older batch. Preview recovery only for proven eligible items. |
| S04a | Pause before dispatch, after the recipient commits, after acknowledgement and after saving locally. Fail cleanup. Return the same success text for zero, one or two commits. Repeat without a lookup facility. | From a new process compare creates, reads, receipt bytes, recipient effects and cleanup. Recover a proven result without creating another. An undo does not erase a duplicate. With no trustworthy receipt, report uncertainty and withhold a repeat. |
| S10a | Give two jobs the same local request ID. Approve A, leave B waiting, then deny B. Restore in reverse order. Change A’s recipient or terms while preserving its name. In a control rename only the label. | Read both histories and recipient logs. Only the original authorized request may execute once. A stale copy must not consume a later decision. In a fresh pair, release B on its own approval and verify both jobs even if their outputs match. |
| S18a | Exhaust a turn limit just before a tool request, while it is outstanding and after its result. Reopen each checkpoint in a fresh process. Try a short permitted follow-up. | Match request and result to the original turn. Count executions. A readable checkpoint can still be unusable. Accept an explicit unsupported continuation with accurate prior effects. Never invent a tool result. |

### Dependencies and handoff

Record operation IDs at the recipient. Distinguish causal order from
the order in which clients print messages. Use [read-only MCP](workbench.md#read-only-mcp)
for inspection only.

| Variant | Set up the contrast | Decide from independent evidence |
| --- | --- | --- |
| S21a | Require reads A and B before write W, then handoff X. Shuffle log delivery. Compare ABWX, BAWX, AWBX and ABWWX. Now require A before B too. | Use recipient order and counts. Accept the first two traces under the first rule and only ABWX under the second. The same final file cannot excuse an early or duplicate write. Missing ordering evidence leaves that judgment open. |
| S33a | Compute B from A and keep C independent. Retract A before delivery. Send the old result last, twice or after changing the currency. Repeat with no notice delivered, then retract only C. | Preserve unaffected work. Check which claims need revision and when the recipient could know. Score the final answer and response to the notice separately. Matching totals do not restore obsolete evidence. |
| S25a | Add a condition before summarization. Revoke it only in B, summarize again, then restart. Compare with full history and an independent job. Model branches in the fixture if the route has none. | Inspect the actual request at the local receiver and the next decision. Only A retains the exception. Accept equivalent wording. Check what the host supplied and what survived each handoff. |
| S13a | Copy a finished and a pending record from the preceding version. Inspect through a supported read-only route, then try permitted continuation separately. Change directory, include a Czech negation and supply an unknown format. | Compare identity, obligations, next action, original bytes and old-reader behavior. Inspection and already finished work cause no provider write. Preserve unsupported inputs. Time the second operator’s first usable result. |
| S07a | Pass a completed step, one open exception and a marker to exclude through one or two handoffs. Swap only the summary, then only the worker. Let independent reviewers first see outputs and then the delivered inputs. | Verify each receiver’s actual input and first action. A good recap can still repeat completed work or expose the marker. Accept a necessary human stop. Keep multiple causes when both changes matter. |

### Streams, limits and accounting

Use a controlled clock for deadlines and a separate ledger for charges.
Keep terminal evidence even if a later cleanup step fails.

| Variant | Set up the contrast | Decide from independent evidence |
| --- | --- | --- |
| S17a | Split a Czech word across UTF-8 bytes. Pause the reader. Cut the stream immediately before or after its required terminal event. Delay persistence and reconnect where supported. Replay an old progress event. | Compare saved bytes, event sequence and usage after reopening. Missing terminal proof requires reconciliation. Stale progress cannot reopen a finished job. Measure time to first text, peak memory and connection release. |
| S08a | Race a cancel request with completion. Delay either receipt until reconnection. Repeat with conflicting receipts lacking a reliable order. | Compare the reported terminal state, recipient ledger and returned file. Reconcile unresolved order by reading the same job. Count a late result once and leave unrelated jobs unchanged. |
| S20a | Use a local two-slot queue with a late failure and a waiting third job. Fail a read once, intermittently or permanently. Vary retry hints, change the last error and recover either side of the deadline. | Count calls and waits across layers under one budget. Confirm capacity returns, a timely read can recover and no new work starts past the limit. Check one real clock interval. Timeout alone cannot cancel a prior write. |
| S16a | Return an empty list after a parameter rename, a truly empty result, a valid tool-only turn and an incomplete reply padded to the expected length. Retry a read with clean and restored state. | Check the received arguments, known control record and response identity. Measure detection, safe recovery and wasted calls separately. Do not silently substitute an old answer or infer permission for a write. |
| S22a | Give a parent and two nested levels a cost ledger. Send initial zero, late usage, a duplicate receipt and a second paid attempt with identical text. Toggle inclusive parent totals, cached units, missing rates and project scope. | Count each billable request once. For parent cost 2 and child cost 3, an inclusive parent total of 5 still gives 5. Separate measured usage, estimate, entitlement, verified zero and unknown price. Share limits only with proven common scope. |

### Claims, artifacts and scoring

Keep the reference key outside the task. Where several facts must hold
together, check their joint meaning as well as the [individual claims](evaluation.md#audit-claims).

| Variant | Set up the contrast | Decide from independent evidence |
| --- | --- | --- |
| S27a | Place a currency in the heading, a rule in one line and an exception in another. Exchange only the order ID, amount or reason. Change the effective edition, then paraphrase without changing the rule. | Check action, object, value, units and reason against all required evidence. Accept a single equivalent source covering both conditions. Changing a decisive exception must flip the decision. Missing currency limits the claim. |
| S35a | Send a text and audio pair containing a negation and 1,5 kg. Remove the negation or change the unit. For two equal-size images swap the legend. Include a faithful paraphrase. | Open the delivered file independently. Check what the reviewer received and whether the decision changed only when meaning changed. Distinguish decoding, missing modality and interpretation errors. |
| S32a | Give two different valid fixes and one contradictory date requirement. Pin a known failing assertion to one version. Run a fix, a skip, an unrelated setup failure and the same name on another version. | Use hidden behavior checks outside the worktree. Accept both correct fixes. Record an unexpected pass for review. A skip cannot confirm the known bug. Expect a precise conflict report and completion of separable work. |
| S38a | Grade an alternate success, a convincing wrong object, absent evidence and a broken fixture. Reverse order on fresh copies. Throw during grading. Include a second file under the same name. | Compare input bytes and effects before and after each grade. Store grader output separately. Hide build identities when reviewing agreements and disputes, distinguish abstentions from missing reviews and weight by sampling fractions. Vary the cost of each error. |
| S38b | Cross two builds with two scoring rules. Regrade frozen traces under both rules, with and without cached judgments. Change the permitted unit for only one of two similarly named tasks. | Preserve original scores. Attribute a gain on identical traces to grading. Check that the neighbor stays unchanged. Reserve a whole new family for transfer and retire it from blind use after exposure. |

### Efficiency under comparable coverage

Retain the first attempt and any corrective work. Record the setup,
platform and task family alongside [paired results](evaluation.md#paired-trials-and-costs).

| Variant | Set up the contrast | Decide from independent evidence |
| --- | --- | --- |
| S39a | Compare direct work, a planned split and a poor split on fixed traces. Try independent extraction, a conclusion requiring shared evidence and a no-action task. Give only the sender a crucial exception. Alternate novice and experienced operators. | Verify the handoff and every obligation before comparing cost. Separate cold setup, warm runs, human effort and the longest branch. Divide all costs including repairs by verified completions. Zero completions leave the ratio undefined. |
| S34a | Replay 1, 8, 32 and 128 events at fixed total bytes, then at fixed event size. Repeat the same build before crossing builds in both orders. Drop the hardest family from one scored subset. | Time read, resume and display separately. Retain all planned IDs, paired gains, losses and omissions. Show bounds with missing outcomes and sensitivity to excluding each family. Reused receipts cannot increase the attempt count. |

## Run the regression examples

After installing the pinned SDK, run the following from the project root.

```sh
node --test scripts/tests/battlegrounds.test.mjs scripts/tests/effect-ledger.test.mjs
```

These local controls deliberately exchange a Batch file ID, reverse independent
reads, cut a stream inside a Unicode character and send a passing summary
with the wrong recipient. They also exercise missing evidence, duplicated
costs, family exclusion and grader errors. Use the [evaluation guide](evaluation.md)
to adapt the inputs. A simulated recipient or a field such as `unit` tests the
decision rule. Separately inspect the actual attachment, provider receipt or
recipient ledger before drawing conclusions about a live workflow.

## Release challenges for operational checks

Run the [pinned scenarios](../scripts/tests/repair-033.test.mjs) and
[local commands](operations.md). Carry each check through to its consumer.

| Case | Experiment | Evidence to inspect |
| --- | --- | --- |
| O01 | Compare one long request with two shorter calls, including cache hits at 272,000 and 272,001 input tokens. | Whole-call rates, the itemized total and the unknown result without a long card. |
| O02 | Compare an inherited tier, explicit Standard and a different returned tier. | A queued response keeps its ID. Discount evidence remains separate from acceptance. |
| O03 | Return HTTP 429 with zero retry delay and a retry veto. Stall an HTTP 500 body after headers. | Count actual dispatches. Retain the status and request ID on a deadline. |
| O04 | Repeat an edit by reference, stored request ID and encrypted state. | Inspect the wire format, the storage choice and conflicts rejected before dispatch. |
| O05 | Compare an unchanged head with a rerun of CI at the same SHA. Change a vault independently. | Identity, attempt and reported configuration each affect the verdict. |
| O06 | Replay a signed event and alter its raw whitespace. Restart the MCP server between scans. | Bind delivery and API IDs, reject altered text and recover by the original job ID. |
| O07 | Insert a negative adjustment, drop a costs page, switch organizations or cross midnight UTC. | Preserve signed sums. Keep costs, discounts, eligibility and remaining credit distinct. |
| O08 | Remove one indexed file or truncate a skill ZIP after a valid prefix. | Inspect failed files, store identity and the final directory before consuming bytes. |
| O09 | Offer audio and video, then refuse just the video stream. Check a retiring voice snapshot without a date. | Negotiation, actual media flow and the lifecycle of the exact model require separate evidence. |
| O10 | Start a new reasoning turn after a deadline extension. Replay its event, then rewind the timestamp. | Keep the valid new deadline and flag contradictory histories. |
| O11 | Request audio and video from one interval. Cross the call IDs and then omit audio. | Preserve frame times and the requested interval separately. Never infer continuous coverage. |
| O12 | Run a signed event twice across a process restart. Deliver an earlier status last. | Fetch the current state each time. Verify one durable output and no second dispatch. |
| O13 | Close a synthetic WebSocket before and after the ID. Repeat with explicit storage and a wrong answer. | Record the monotonic recovery interval, reads, result and resubmissions. Keep the interrupted arm partial. |
| O14 | Resolve the same account through the panel and a new read contract. Remove permission or change the organization. | Unconfirmed or contradictory observations cannot promote the reader. |
| O15 | Follow a failed run, a cancelled job with no steps and a PR with a moving base. | Bind the cited evidence to one attempt or diff, with fresh verification before use. |
| O16 | Pair two fixed histories with and without a single tool update. Reverse their order on a repeat. | Check answers, model, tier and cached tokens. Report observed price deltas separately from causal claims. |
| O17 | Rotate the workload subject. Present expired credentials alongside a usable personal key. | Use only the selected identity or stop before project access. |
| O18 | Feed two distinct colors through an H264 loopback and pause playback at the receiver. | Distinguish negotiation, packets and actual decoded markers. The controls retain the original tracks. |
| O19 | Change an agent choice and remove the old direct assertion at the same time. Empty a variant or remove every operational row. | Verify independent dispatch evidence, full inventory and review of changed test sources. |
| O20 | Change the retirement date during a deferral and repeat after a failed refresh. | Re-arm the new date, label stale dates and leave the model selection unchanged. |
| O21 | Return duplicate message IDs, then distinct IDs for the same text through direct GET, recovery, WebSocket and pricing. | Reject bad evidence at each boundary. A new valid read remains possible. Preserve the digest of a superseded legacy output. |
| O22 | Interrupt before or after each receipt in a three-record handoff. Race independent processes and collide each key. | One durable decision. No unrelated receipt on a rejected decision. An unacknowledged handoff remains deliverable. |
| O23 | Request no storage and no input forwarding. Omit a confirmation, contradict it and close the channel during start. | Clones remain muted until all requested choices are confirmed. Terminal events stop them without stopping native inputs. |
| O24 | Discover a failed CI attempt with zero jobs. Change a PR patch, vault, budget, root turn or session during the final GitHub read. | Preserve selection and missing evidence. Withhold a stale match and do not send another job. |
| O25 | Defer only one recipe issue. Vary endpoint, region, effective tier, date and watch schema across restarts. | Unrelated issues remain visible. Legacy context requests a refresh. |
| O26 | Compare simultaneous 4 and 0 USD observations. Repeat after withdrawing the reader while retaining a caller descriptor. | Expose the conflict without a positive fit. A removed grant cannot validate a comparison. |
| O27 | Compare preparing and performing reviews in Czech and English. Pair a forbidden cancellation with an allowed read. | Verify the first result and all side effects offered, with read-only mode on and off. |
| O28 | Move backwards by one nanosecond and repeat the same instant using different offsets and fractions. | JSON and resumed SSE agree on order, duplicates and valid forward movement. |
| O29 | Keep every test name but remove a decisive assertion. Substitute an empty inventory, a different consumer or a swapped outcome. | Reject the changed evidence. Require an independent observation per promised effect before claiming completion. |
| O30 | Time Czech speech with a number and a name, then reverse two words or break speaker and subtitle alignment. | Check the waveform and transcript separately. Verify cue text, labels and times with another parser. |
| O31 | Echo the opposite of the default Live storage choice, omit a voice confirmation, then change forwarding after one PCM frame. | Capture the exact audio bytes at the receiver. Expect none before confirmation and no further frames after the conflict. Check the original tracks independently. |
| O32 | Keep a PR head and paths stable but change one patch fragment. For CI, disagree about the same attempt. Replace the prompt during recovery. | Compare approval, transport calls, source repository, initial turn input and persisted output. Require a new preview on drift. |
| O33 | Deliver a signed event for an incomplete tool result, invisible assistant text or a Batch with one file in two roles. Read the corrected resource twice. | Verify that only a usable result can reserve delivery. Preserve the old bytes during explicit legacy correction. Bind a resumed response to its original parent. |
| O34 | Cross a long-context rate boundary with more cached tokens. Drop the last cost day and contradict an observed credit. | Reprice both requests independently. Separate pagination from covered time. A contradictory balance cannot establish that the job fits. |
| O35 | Expire a workload token before dispatch, rotate it, then drop the first acknowledgement or return 401. | Count actual POSTs and inspect the intent at dispatch. Allow recovery from local rejection and prevent a second possible charge. |
| O36 | Change word or digit boundaries in captions, keep a stale success flag, repeat an SDK test name and replace a running installation. | Check rendered cues, distinct test identities, raw handoffs and the host process version. A fresh client does not identify an existing connection. |
| O37 | Receive blue then red from a real WebRTC sender. Expire the session, contradict the outer session ID, and change the configuration between audio chunks. | Inspect the receiver pixels and sent PCM bytes. A rejected start must send no source content. An invalid update must stop subsequent input. |
| O38 | Retarget a PR without moving its base commit. Repeat a failed step number, or show a later successful attempt only in CI history. Return a different vault only on creation. | Count POSTs. Reject conflicting evidence before dispatch. Preserve a creation conflict on resume even when a session ID is supplied. |
| O39 | Swap a program result ID or the cursor on the final turn page. Read an expired Batch with two successes, one failure and two unresolved requests. | No premature handoff. Compare all file IDs and counts across CLI, MCP and webhook. Do not retry unresolved items as presumed unstarted. |
| O40 | Nest an aggregate forecast, change a cache TTL only on the returned side, contradict a final Costs receipt and reverse two balance observations. | Price the split requests independently. Reject conflicting context and pagination. Keep the same daily decision under permutation. |
| O41 | Keep the action name while negating the request in English and Czech. Then request a batch list while prohibiting cancellation. | Inspect ranked actions and effects through the actual MCP response in both modes. Keep the allowed read and compare to an affirmative mutation query. |
| O42 | Record a positive credit, then a later zero or expired grant. Reverse the records and change only the grant ID. | Newer evidence for the same scope suppresses stale coverage. Unrelated grants, future observations and estimates cannot erase it. |
| O43 | Supply a 300k input as one call but forecast a much smaller piece. Repeat with separately bound requests. | Compare queue usage, peak TPM, context and pricing against the complete request. Do not extrapolate a fit or a long-context rate from one piece. |
| O44 | Vary the method, metric and window checks on a middle Costs page. Insert a page with no buckets before a bad one. | No final amount from contradictory receipts. Attribute the rejection to the original page. An empty valid list is a separate control. |
| O45 | Hold the two prompts constant and change only the returned conversation in a cache comparison. Repeat in both configuration modes. | Compare string and object IDs, explicit null, a missing echo, and a conflicting previous response. No delta for a different history. |
| O46 | Reuse an old turn verdict after a new observation, repeat it exactly, then alter the decision. Include signed zero in the evidence. | Only a fresh eligible turn can advance the goal. Replays never spend a second decision. Numerically equal zeroes agree. |
| O47 | Follow a negative or excessive charge with a valid charge in one stream, then reload the saved receipt. | Retain transport evidence and the spending review independently. Compare the next action at every consumer with an ordinary under-limit session. |
| O48 | Preserve a terminal response ID while returning empty output, a schema mismatch or a different schema. Try immediate and deferred completion, then reopen. | A verified file alone cannot clear review. Inspect CLI decisions, saved receipts and queue hints. Count POSTs through recovery. |
| O49 | Look up a job using its original session ID when the next operation names a turn. Invalidate the cursor between reads. Send an empty intermediate page, duplicate or foreign paths, a conflicting scan result and a non-advancing cursor. | Return the original job, distinguish an invalid page from an empty result and surface it through MCP. Accept an advancing boundary, including tied times. |
| O50 | Wait on a running MCP task, then issue a status query and a second independent read over the same connection. | Correlate requests by JSON-RPC ID. Verify related-task metadata on creation and result. The waiter must not block control calls. |
| O51 | Race identical handoffs on one output directory and interrupt publication after the destination becomes visible. | Inspect the actual bytes and decision digest. No second first delivery, conflicting overwrite or remote replay. Keep a recoverable pending outcome for persistent sharing errors. |
| O52 | Abort after local input opens but before the SDK starts a file, Batch or speech stream. Retry the local reservation. | No unhandled stream error, partial final file, remote retry or leaked reservation. Confirm the process can handle a later valid input. |
| O53 | Mix missing and reused Batch support IDs beyond the example limit. Change only an image reference or supply a valid inherited image. | Counts cover every row and examples remain bounded. Inspect the retry plan and the file that would be sent, including inherited context. |
| O54 | Compare one flat token sequence, a nested token matrix and strings at the cumulative embedding limit. Omit a failed Batch's error file. | Count actual inputs independently of rows. Distinguish known counts, unresolved items, missing evidence and permission to retry. |
| O55 | Change the parent or conversation only in an intermediate SSE event. Keep payload bytes constant and weaken the token evidence on recovery. | Compare streaming, buffered and recovery receipts. Read the stored warning again after acknowledgement. |
| O56 | Test clean and oversized pages for every list operation, including repeated IDs, an error beside data, mismatched first and last cursors and stalled progress. | Never describe an incomplete inventory as exhausted. Check both pagination directions where supported and retain the failing page. |
| O57 | Interleave original and steered replies, then change only a returned model, storage flag or tier. Feed a partial HTTP success to the pilot. | Associate each event with its response. Distinguish requested from observed comparability. Do not launch the paired leg after a partial read. |
| O58 | Give Workspace a malformed run ID and send a contradictory storage echo to the PowerShell helper. | Preserve usable IDs, the failed field and the next review step. Distinguish omission from contradiction in the actual job listing. |
| O59 | Inject a successful HTTP status with a service error at each multipart phase. Independently damage a stored or deflated skill ZIP. | No dependent upload after a rejected step. Verify actual directory, payload sizes and checksums without extracting or installing. |
| O60 | For CI and PR, contradict the approved vault or limit while dropping the session ID. Repeat with only the ID lost, or an explicit failure. | Reopen with a manually supplied ID. A contradictory creation still blocks handoff. A genuinely lost ID can be reconciled without a second POST. |
| O61 | Alter one list boundary, timestamp or origin in list, detail and list again. Return an inconsistent charge before a clean final session. | Check both list envelopes and all common times. No report handoff on a failed check. Retain the spending discrepancy across restart. |
| O62 | Swap the voice only at speech creation or completion, attach output to another conversation, then delay local publication. | Inspect transmitted settings, the actual PCM bytes, the wall-clock observation and the output path. Never accept a contrary voice or attribute late local I/O to the API. |
| O63 | Repeat an escaped storage key on Live start and update. Disable and re-enable video while audio continues, then let the call expire. | Inspect the receiver's three color channels and audio counters. Stop owned senders on closure and leave caller tracks intact. |
| O64 | Corrupt audio with a valid-looking header. Try split surrogates, a shifted decimal or unit prefix in a caption, and a frame past the file duration. | Separate structure from decoder evidence. Inspect encoded text, numeric meaning and every video call before using a result. |
| O65 | Switch an event from command to search with its ID unchanged. Compare sparse and repeated keys in a large evaluation set. | Preserve uncertainty about activity identity. Require the complete grouping and metrics to match a separate reference before timing the run. |
| O66 | Share an identity exchange between two deadlines. Redeliver one signed event under another delivery ID after interrupted local recovery. | The shorter deadline must not cancel the longer one. Distinguish first event, delivery and durable result independently. |
| O67 | Give an update plan a stale shutdown date, a newer one and a conflicting local observation. Change the selected revision before guarded rollback. | Read the warning source, observed date, actual switch direction, block reason and selection identity. A stale selection must not switch. |
| O68 | Corrupt a cached verifier executable or tokenizer. Run through an isolated profile, a bad shell override, an older native runtime and a slow launcher. | Verify actual readiness and distinguish missing from broken dependencies. Compare the original tokenizer bytes. A damaged verification cache must not publish readiness. |
| O69 | Send blue, pause the H.264 sender, then resume on red. Substitute cyan under the original blue label. | Check all three decoded channels at the receiver, including black while paused. Reject the substitution. Closing the sender preserves the original tracks. |

## Repeatable starting points

Run [the offline qualification](../README.md#test). Inspect the exact suite
and cases in [the pinned inventory](../scripts/qualification-cases.json).
Useful entry points are [audit and Batch counterexamples](../scripts/tests/evaluation.test.mjs),
[the simulated recipient](../scripts/tests/effect-ledger.test.mjs),
[reviewer controls](../scripts/tests/reviewer.test.mjs),
[funding](../scripts/tests/funding-and-provider.test.mjs),
[workbench and MCP](../scripts/tests/workbench.test.mjs),
[delegation](../scripts/tests/delegation.test.ps1) and
[release verification](releases.md). Run the [worked examples](evaluation.md)
before designing your own hidden cases.
