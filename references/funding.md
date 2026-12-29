# Funding routes and evidence

See [reader discovery and comparison](continuity.md#watch-services-and-access) for refresh sources and revocation.


Read `dailyCoverage` for the overall daily-sharing decision. A positive
observed organization balance, project and model eligibility, a current
token allowance and an explicit estimate are all needed. Check again
after 00:00 UTC. An estimated fit cannot guarantee free execution.
Use [recorded costs](operations.md) separately from credit evidence.

For current terms check [public observations](public-sources.md).
A changed sharing rule or an expired review can leave eligibility
unresolved even with a recently observed balance.

## Test the intended request against a daily allowance

This synthetic example is for a clock at 10:01 UTC on 28 December.
Save the selected request with a conservative input bound and **one**
output limit. Use `funding` or the funding input of [work.plan](planning.md)
before committing funds.

<!-- legatus-example daily -->
```json
{
  "workload":"platform","scope":{"organization":"org-test","project":"proj-test"},
  "freeOnly":true,"request":{"model":"gpt-6-luna","input":"Hello","max_output_tokens":30},
  "inputTokens":50,"expectedFinish":"2026-12-28T10:03:00Z",
  "sharing":{"organization":"org-test","project":"proj-test","tier":"Build",
    "eligible":true,"enabled":true,"checkedAt":"2026-12-28T10:00:00Z","validUntil":"2026-12-28T10:05:00Z"},
  "panel":{"organization":"org-test","organizationAfter":"org-test","loaded":true,
    "label":"Remaining credit","value":"$4.00","currency":"USD","checkedAt":"2026-12-28T10:00:00Z"},
  "observations":[{"kind":"daily-sharing","source":"panel","modelGroup":"first","unit":"tokens",
    "available":true,"evidence":"observed","remaining":80,"scopeId":"proj-test",
    "checkedAt":"2026-12-28T10:00:00Z","validUntil":"2026-12-28T10:05:00Z"}]
}
```

An estimate of 80 against 80 gives `estimated-fit`. Add one input token
and the request exceeds the allowance. An uncertain group, an unlisted
model, a fine-tune, a tool or a rollover can invalidate the comparison.
An overrun can make the entire request billable. Use current public terms
and separate balances for each group. The calculator requires a terms
refresh after 30 days. It does not enable sharing or reserve funds.
`freeOnly` returns `blocked` or `review-required` with
`dispatchAuthorized: false`. Do not copy this local option into an API body.

The host can also supply `preview.organization`, `preview.checkedAt` and
the optional `offer.claimable_credit_amount_usd` or
`benefit.period_credit_amount_usd` objects under `preview` from a
sanitized `preview_api_credit_promo` observation. The `promotion` section
shows offers and periodic benefits separately from remaining credit.
A claim or account link requires a separate decision.

## Match work and account

Match the task to the account that will pay for it. Inspect the provider's
status and the corresponding balance on demand. A grant amount, remaining
balance, model entitlement, rate limit and permission to launch work are
independently observed. Offer availability, model lists and prices can change.

| Route | What to check |
| --- | --- |
| Platform API | The project key's API organization, the actual grant delivered, remaining balance, expiration and eligible operations. The linked paid Pro or Business benefit has its own cadence. [API credits](https://developers.openai.com/api/docs/guides/chatgpt-api-credits) · [Platform billing](platform-billing.md) |
| Daily complimentary API tokens | Organization eligibility, positive API balance, the selected project's voluntary sharing setting, model group, remaining daily capacity and workload eligibility. Quotas reset at 00:00 UTC. Crossing the quota can bill an entire request. Check the current model list against deprecations. Tool charges have separate conditions. [Data sharing incentive](https://help.openai.com/en/articles/10306912-sharing-feedback-evaluation-and-fine-tuning-data-and-api-inputs-and-outputs-with-openai) |
| Daybreak Defense Factory | The signed-in Codex identity, connected repository, current availability and cloud scan allowance. [Defense Factory billing](https://learn.chatgpt.com/docs/security/faq#billing) |
| Workspace and Codex | The signed-in workspace, eligible surfaces and terms for its own balance. Business plugin offers, Desktop referrals, student credits and resets each have separate eligibility. A reset refreshes usage limits. [Business offers](https://help.openai.com/en/articles/20001514-chatgpt-business-plugin-credit-promotions) · [Codex usage](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) |
| AWS Bedrock | The AWS account, region, supported models and actual AWS grant. The advertised Daybreak offer for selected essential-services customers is funded by OpenAI and applied on Bedrock. [Offer announcement](https://openai.com/index/openai-aws-reinvent-2026/) |

For project-specific funding, consult [Codex for Open Source](https://developers.openai.com/community/codex-for-oss),
[Patch the Planet](https://openai.com/index/patch-the-planet/),
[Daybreak for Frontline Defenders](https://openai.com/index/daybreak-for-frontline-defenders/),
[Researcher Access](https://openai.com/science/researcher-access/),
[OpenAI for Startups](https://openai.com/business/why-openai/startups/),
[Codex Ambassadors](https://developers.openai.com/community/codex-ambassadors)
or [community hackathon support](https://developers.openai.com/community/hackathons).
Use the awarded terms and confirmed destination to plan an actual job. The
older introductory trial allowances and ended partner campaigns are historical
context. [Service credit terms](https://openai.com/policies/service-credit-terms/)

Compare supported Batch and discounted Background windows, cache rates, tool
charges and deadlines separately. Use the free Moderation endpoint for an
incidental API probe only when that endpoint tests the required behavior.
[Deferred work](deferred-work.md) · [Pricing](https://developers.openai.com/api/docs/pricing) ·
[Moderation](https://developers.openai.com/api/docs/guides/moderation)

## Review a Developers panel

For a current API balance use OpenAI's signed-in
[Billing overview](https://platform.openai.com/settings/organization/billing/overview).
As of 28 December 2026 we found no documented public API or CLI balance
command. The signed-in OpenAI Developers panel in Codex can sometimes
show a total. We hope OpenAI will add a supported direct check.
Check [Credit grants](https://platform.openai.com/settings/organization/billing/credit-grants)
separately for promotional amounts and expiry. Purchased credits can cover
usage after promotional credit runs out. See [OpenAI's credit terms](https://developers.openai.com/api/docs/guides/chatgpt-api-credits).

Follow [panel access](platform-billing.md#balance-and-usage). The host reads
the visible billing fields. The CLI and MCP perform local validation only.
Send the following shape to `review_funding` or save it as `funding.json`
for `node scripts/openai-workbench.mjs funding funding.json`. These are
synthetic values. The example becomes stale five minutes after the timestamp.

<!-- legatus-example panel -->
```json
{
  "workload": "platform",
  "scope": {"organization": "org-demo"},
  "panel": {
    "loaded": true,
    "organization": "org-demo",
    "organizationAfter": "org-demo",
    "checkedAt": "2026-12-16T10:00:00Z",
    "fields": [{"label": "Remaining credit", "value": "$12.50", "currency": "USD"}]
  }
}
```
At 10:01 UTC on the example date, the result is `observed` with USD 12.50
and `freePortion: null`. At 10:06 UTC, the result is `unknown`, with a stale
panel issue. Run the file as written for a historical check. Replacing just
its timestamp would make old evidence misleading.

Use stable organization IDs and the real observation time with a zone.
Include optional `dataAsOf` only when the panel shows its data time. Keep
each label with its own value and currency. `Zbývající kredit` and
`12,50 US$` are also accepted. Ambiguous amounts, multiple matches,
organization changes, missing units and stale fields give a `panelIssue`.
Do not infer a key's billing organization from its display name.

`organizationBalance.state` is `observed` for a fresh direct observation,
`estimated` for an estimate and `unknown` when the amount cannot be established.
Unknown amounts are `null`. A confirmed zero or negative amount keeps its sign.
`freePortion` remains unknown even for a visible total. For separately
supplied observations use `evidence` (`observed`, `estimated` or `unknown`),
`platform-balance` for an organization total and `platform-grant` with an
a stable grant identifier (`grantId`) for a specific grant. The input
format still accepts rows lacking this ID for historical comparisons. Legacy positive reports without an
evidence type can still be compared numerically as `reported`. They cannot
verify the total. Keep an estimate's basis, movements and uncertainty with
the task. Never treat a token allowance or a workspace balance as API dollars.

### Check for new support

On setup, after a connector, CLI, SDK or schema change, or when support is
uncertain, inspect available read tools, local help and current official
schemas. Reuse a recent inventory for the same versions. Refresh it on a
change or access failure. Keep secrets and balances out of the inventory.
Supply `capabilities` with the current tool names, surfaces and versions.
For plugin and MCP tools include `annotations` and `outputSchema` from the
host. The checker recognizes explicit read-only organization API balance
contracts and typed output. For other confirmed descriptions supply a
normalized entry such as this **hypothetical** contract.

```json
{"surface":"api","version":"2.0","name":"read_balance","method":"GET",
 "readOnly":true,"meaning":"remaining-api-credit","scope":"organization",
 "fields":["remaining","organization","currency","asOf"]}
```

A candidate still requires a successful authorized read and comparison
with billing for the same account, currency and period. Investigate time
differences or intervening charges before accepting differing amounts.
On a mismatch, removal, missing field or denial, refresh the panel or
return unknown. Never probe private URLs or switch to an Admin key.
The inventory check does not invoke candidates or poll in the background.

## Compare recorded observations offline

Run `node scripts/openai-workbench.mjs funding funding.json`. Use the exact
scope of the intended request, and supply sanitized observations from the
appropriate account or host. Example shape:

```json
{
  "workload": "defense-factory",
  "scope": {"workspace": "workspace_example"},
  "estimatedAmount": 20,
  "unit": "USD",
  "observations": [{
    "kind": "defense-factory",
    "scopeId": "workspace_example",
    "source": "defense-factory-usage",
    "checkedAt": "2026-12-03T20:00:00Z",
    "validUntil": "2026-12-03T20:20:00Z",
    "unit": "USD",
    "remaining": 300,
    "available": false,
    "outcome": "credits_exhausted"
  }]
}
```

Other `workload` values are `platform`, `workspace-agents`, `codex` and
`bedrock`. Kinds and matching keys are `platform-grant` → `organization`,
`daily-sharing` → `project`, `workspace-credits` → `workspace`, and
`bedrock-credit` → `awsAccount`. Units are USD for monetary balances,
`credits` for the workspace unit and `tokens` for daily sharing. For daily
sharing supply `modelGroup` on both the request and its observation. Set
`sharingEligible` only from confirmed project and workload evidence.
Choose a freshness window in `validUntil` and preserve `expiresAt` when
known. Daily sharing observations become stale at the next UTC midnight even
when a supplied validity window extends beyond the reset. Estimate fit is numerical and advisory. The command keeps conflicting
availability visible and leaves fit unknown for inapplicable, expired, stale,
blocked or unpriced comparisons. Each observation is reported independently.
For example, `outcome: insufficient_quota`, `credit_balance_exhausted`, `insufficient_workspace_credits`, `billing_hard_limit_reached` or
`permission_denied` conflicts with a positive availability assertion. Resolve
the cause and obtain fresh evidence for that scope. A denied operation does
not establish the balance or availability of another source.

## Daybreak Defense Factory

In Codex, detect the optional connected **Daybreak** plugin, which exposes
Defense Factory. Resolve the signed-in workspace and intended repository,
then use its supported read operations for allowance, usage history, an
existing run and findings. Keep run ID, repository, revision, status, links
and timestamps when recording results. Preserve partial or deferred findings
with their state. The visible cost can be fully or partly covered by allowance.
Check the reported billable remainder separately from the gross scan cost.
Feed verified balance and availability into the offline comparison above.
If the host lacks the connector, use supported user-provided exports or links
and preserve unavailable fields explicitly.

Locally installed Codex Security and its standalone CLI have separate checkout
and CI workflows. Daybreak Trusted Access through an API project has separate
authorization and provider billing. Follow the [Agents guide](agents-api.md#optional-daybreak)
for that route. [Defense Factory setup](https://learn.chatgpt.com/docs/security/setup)

## Resolve competing observations

Keep organization totals, named grants, daily token groups and workspace
credits separate. A grant ID on a total does not create another balance.
Use the effective time of the value (`dataAsOf` where supplied) before the
time someone opened the panel. Keep that time with the corresponding row.
If simultaneous observations disagree or a relevant rejection invalidates a
positive estimate, reconcile the account before submission. A zero balance
can be a valid observation without covering any work. A separate grant
requires its own identity. A newer confirmed expiration supersedes an older
positive row for the same grant, even if the positive row appears last.
When the newer observation ages out, the old positive amount remains
superseded. This also applies to a newer confirmed zero. Refresh the
specific balance before relying on it again.
An observed extension with a later effective time can restore eligibility.
The field `estimateFits` compares one row numerically. Use
`eligibleEstimateFits` to see whether a current, identified, observed
row supports that comparison. A null result means the comparison cannot
establish coverage. Review `warnings`, especially when an apparent grant
exceeds the organization total. Never add overlapping rows together.
A daily observation from the previous UTC day remains stale when reopened. Do not treat an unlabelled rejection as proof
that a particular grant is usable.

An advertised reader may have only declared output fields. Check
`fieldGuarantee` and compare the actual account, currency, amount and time
with the signed-in billing view. A schema requiring all four fields still
cannot prove the resulting balance. Discovery never invokes a candidate.
