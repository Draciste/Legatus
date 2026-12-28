# A child script that never ran any assertions can still exit with code zero.
$ErrorActionPreference = 'Stop'
foreach ($suite in 'delegation','buffered-portability') {
    $platform = if ($suite -eq 'delegation') { 'delegation' } elseif ($IsWindows) { 'windows' } else { 'unix' }
    $minimum = @{delegation=195; windows=94; unix=100}[$platform]
    $scriptFile = Join-Path $PSScriptRoot "$suite.test.ps1"
    $output = @(& (Join-Path $PSHOME 'pwsh') -NoProfile -NonInteractive -File $scriptFile)
    if ($LASTEXITCODE) { throw "$suite failed with exit code $LASTEXITCODE" }
    if ($suite -eq 'delegation' -and (@($output | Where-Object { $_ -clike 'legatus-wire *' }) -join ',') -cne 'legatus-wire POST') {
        throw 'Missing or inconsistent submitted request trace'
    }
    $receipt = @($output | Where-Object { $_ -cmatch "^legatus-tests $platform " })
    $required = if ($platform -eq 'delegation') {
        @('Only one POST happened', 'Recovery reused the saved terminal result', 'A failed job never counts as running',
            'First request was accepted', 'Recovery used the checkpoint Response ID', 'One review admits no work',
            'A legacy checkpoint still supports startup checks', 'An old receipt does not imply what was requested',
            'A retired ambiguous work ID cannot be replayed by Submit', 'Uncertain dispatch stays blocked',
            'The launcher received the fingerprinted snapshot', 'Retrieval observed actual execution',
            'Only exact comparison is claimed', 'A failed GET does not confirm current execution',
            'The saved result prevented an uncertain release', 'Changed content is detected even with its Response ID and status intact')
        'A different Response ID requires review'
        'A machine-readable reason survives a foreign read'
        'Never replay to recover verification'
        'Create kept the original ID'
        foreach ($phase in 'immediate','deferred') {
            foreach ($variant in 'empty','tool','explicit','mismatch','invalid-or-unverified-json','missing','matches-checked-subset','swapped','plain') {
                "Decision for $phase $variant"
                if ($variant -notin 'empty','tool','explicit','plain') { "Schema for $phase $variant"; "Schema source for $phase $variant" }
            }
        }
    } else {
        @('A new independent request unexpectedly used an existing conversation.',
            'Review the response before reusing its output.',
            'String and object conversation IDs agree.', 'The response confirmed disabled storage.',
            'Missing storage echo is not a contrary claim.', 'Missing history echo is not a contrary claim.',
            'The conflicting echo must reach the buffered receipt.', 'Conflicting evidence must preserve the response ID.',
            'A different model calls for review.', 'Conflicting evidence cannot confirm a completed output.',
            'Different model IDs must remain visible for alias review.',
            'An empty output array is valid.', 'Batch Cancel effect cancelled','Batch Cancel effect cancelling','Batch Cancel effect in_progress','Batch Cancel effect completed', 'Tool classification approval-required',
            'Tool classification tool-failed', 'Tool classification tool-pending', 'Tool classification tool-unverified',
            'A different reported tier cannot justify the deferred rate', 'Soonest can use the project tier',
            'Unverified output needs a review index', 'Review preserves the item type',
            'Shared shell_call_output tool-failed', 'Shared program_output structured', 'Shared program_output tool-unverified',
            'Shared output corpus size', 'Shared mcp_call tool-unverified', 'Shared mcp_call structured',
            'Tool classification structured', 'Tool classification tool-call', 'The Batch recovery ID was lost.')
        if ($IsWindows) { 'Windows Doctor changed its output fields.' } else {
            'Invalid Node override was accepted.'
            'Explicit absolute Node override lost to PATH.'
            'Native count lost its count.'; 'The buffered helper lost the Batch ID.' }
    }
    foreach ($case in $required) {
        if ($output -cnotcontains "legatus-check $case") { throw "$suite did not execute $case" }
    }
    $executed = @($output | Where-Object { $_ -clike 'legatus-check *' } | Sort-Object -CaseSensitive -Unique)
    if ($receipt.Count -ne 1 -or $receipt[0] -cnotmatch "^legatus-tests $platform ([0-9]+)$" -or [int]$Matches[1] -lt $minimum -or [int]$Matches[1] -ne $executed.Count) {
        throw "$suite did not confirm the expected checks for $platform"
    }
    $receipt
}
