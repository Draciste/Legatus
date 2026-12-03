function Get-OpenAiBillingFailure($Code, $Type) {
    foreach ($value in $Code, $Type) {
        switch -CaseSensitive ($value) {
            'organization_spend_limit_exceeded' { return @{ reason = 'hard-spend-limit'; scope = 'organization' } }
            'project_spend_limit_exceeded' { return @{ reason = 'hard-spend-limit'; scope = 'project' } }
            'api_key_spend_limit_exceeded' { return @{ reason = 'hard-spend-limit'; scope = 'api-key' } }
            'organization_usage_limit_exceeded' { return @{ reason = 'approved-usage-limit'; scope = 'organization' } }
            'credit_balance_exhausted' { return @{ reason = 'credit-balance'; scope = 'organization' } }
            'insufficient_workspace_credits' { return @{ reason = 'credit-balance'; scope = 'workspace' } }
            { $_ -cin 'insufficient_quota','billing_hard_limit_reached' } { return @{ reason = $value } }
        }
    }
}

function Get-OpenAiQuotaCategory($Code, $Type, $HttpStatus) {
    if (Get-OpenAiBillingFailure $Code $Type) { return 'billing' }
    if ($HttpStatus -eq 429 -and $Code -ceq 'slow_down') { return 'traffic_ramp' }
    if ($HttpStatus -eq 503 -and $Code -ceq 'server_is_overloaded') { return 'provider_overloaded' }
    if ($Code -ceq 'rate_limit_exceeded' -or $Type -cin 'rate_limit_exceeded','rate_limit_error') { return 'capacity' }
    if ($HttpStatus -eq 429) { return 'unclassified_429' }
}
