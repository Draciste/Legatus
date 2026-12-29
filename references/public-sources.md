# When a plan depends on changing public information

A cached rate, retirement date or time zone can change a decision even if
the installed program is still current. Check the source that applies to the
actual request. Use private project data only for its intended task.

```text
node scripts/openai-agents.mjs update check --only dependencies --fresh
node scripts/openai-agents.mjs update status
```

The first command asks for current public observations. The second reads
local state offline. [Update policy](updates.md) also governs passive
refreshes during use. A due date is the next opportunity to check, without
a requirement to run a background service. An explicit fresh check can
request new observations sooner. Expect six daily references under
`publicSources` plus a weekly IANA check. The model watch and funding
discovery have their own outputs.

| Public reference | What can change | Next step |
|---|---|---|
| [Sharing terms](https://help.openai.com/en/articles/10306912-sharing-feedback-evaluation-and-fine-tuning-data-and-api-inputs-and-outputs-with-openai) | Groups, ceilings, excluded work, balance requirement, scope, whole-request rule or reset | Recheck eligibility and the actual remaining allowance for this organization and project. |
| [API pricing](https://developers.openai.com/api/docs/pricing/) | Input, cached input, output, context thresholds, service tier, tools and units | Obtain an applicable quote and recalculate affected estimates, including additional charges. |
| [Fast](https://developers.openai.com/api/docs/guides/fast-mode/) and [Ultrafast](https://developers.openai.com/api/docs/guides/ultrafast-mode/) | Tier-specific limits and conditions | Check the selected model, project, region and request options. |
| [Rate limits](https://developers.openai.com/api/docs/guides/rate-limits/) | Limits, dimensions and queue rules | Recheck current account limits, in-flight work and headroom. |
| [OpenAPI](https://github.com/openai/openai-openapi) | Paths, parameters, request and response fields | Compare the changed revision with the pinned schema, then exercise the affected operations. |
| [Time zones](https://data.iana.org/time-zones/tzdb/NEWS) | Civil time, offsets and transitions | Check the named zone at each proposed instant, including the next transition. |

Inspect `origin`, `reference`, `lastAttempt`, `lastSuccess`, `nextEligibleAt`,
`freshness`, `state` and `observation`. Times here are Unix milliseconds.
The fingerprint binds the observation to the source and reference. It helps
detect accidental changes in a private cache. It provides no signature from
the publisher. A source change gets its own `changeId`. A failed refresh
can leave a prior successful observation visible. Look for `refresh-failed`,
`unavailable`, `invalid-clock`, `unverified` or `stale` before relying on it.
A saved success becomes stale after two normal source intervals. A missing
check gives no evidence that the upstream information is current.

## Before committing money or time

- **Cost.** `work.plan` and the estimate routes use supplied pricing.
  The public monitor compares the pinned tables and rules. It does not
  turn a changed page into automatically trusted prices. A change to a
  specific model and rate class can leave unrelated plans usable. Unknown
  coverage or changed general conditions call for wider review. Inspect
  the estimate's reasons and any missing totals before accepting a budget.
  Check the [service tier and deadline](planning.md) separately for each option.
- **Daily tokens.** Reviewed terms have a 30-day window, with a reminder
  in its last seven days. A matching normalized page and all reviewed
  conditions can advance the reference time. A failed read cannot. A change
  or a plan reaching the end of the window calls for review. Offline,
  the bundled review or last confirmed match still has its original expiry.
  [Funding](funding.md) distinguishes a potential fit from actual usage and
  [billing](platform-billing.md). Only use a sharing program the user chose.
- **Retirements.** Check [deprecations](https://developers.openai.com/api/docs/deprecations/)
  and [watch active recipes](continuity.md#watch-services-and-access).
  A shutdown can affect a whole model, an endpoint, a region, or a particular
  tier within that region. Carry the original context and the expected finish.
  Missing details and contradictory dates require review. Check queued work
  over its whole completion window. Do not retry an uncertain write.
- **Provider interfaces.** When the specification revision changes, the
  monitor compares the fields and checks the local route inventory. Inspect
  `impacted`, `changedFields` and `routeChecks` and use `interfaces.compare`
  on the two local files for detail. A wording change may have no runtime
  impact. A new endpoint, parameter or billing field still needs review,
  a documented transport, appropriate rights and its own tests. The monitor
  never enables newly discovered actions or sends a trial job.

## Check wall time at the intended instant

Save this as `preview.json`. Run
`node scripts/openai-workbench.mjs automations.preview preview.json`.

```json
{
  "action": "automations.create",
  "now": 1798545600,
  "limit": 1,
  "request": {
    "name": "Time zone example",
    "type": "periodic",
    "expression": "0 14 * * *",
    "timezone": "America/Havana",
    "target": {
      "type": "existing_session",
      "session_id": "example",
      "instructions": "Preview only."
    }
  }
}
```

The example requests a local preview only. At 14.00 in Havana on 29 December
2026, IANA 2026f gives `2026-12-29T18:00:00.000Z`. Some older runtimes give
19.00 UTC. Compare `next[].local`, `next[].utc`, `next[].zoneEvidence` and
`zoneRules`. Inspect skipped and repeated wall times and the preview horizon.
Unix times in this command are **seconds**.

The bundled [zone table](../scripts/zone-data.json) covers 1970 through 2109
with a short margin on its lower bound. Legatus prefers newer identifiable
Node rules when available and uses the host outside the table or for other
recognized zones. A missing suitable source can prevent a preview. The
weekly check reports a revision for review without overwriting signed files.
Consult the [data notice](../scripts/tzdata-NOTICE.txt) when updating the table.

A local preview cannot establish the provider's daylight-saving policy.
For a one-off task, agree on the exact UTC instant. For recurring work,
keep the named zone, check the provider's next executions and revisit them
after a rule change. Fixing every future run to today's UTC offset can move
the intended local hour.
