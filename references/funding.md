# Funding routes and evidence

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
For example, `outcome: insufficient_quota`, `billing_hard_limit_reached` or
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
