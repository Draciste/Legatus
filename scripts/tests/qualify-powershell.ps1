# A child script that never ran any assertions can still exit with code zero.
$ErrorActionPreference = 'Stop'
foreach ($suite in 'delegation','buffered-portability') {
    $platform = if ($suite -eq 'delegation') { 'delegation' } elseif ($IsWindows) { 'windows' } else { 'unix' }
    $minimum = @{delegation=139; windows=78; unix=87}[$platform]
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
    } else {
        @('An empty output array is valid.', 'Batch Cancel effect cancelled','Batch Cancel effect cancelling','Batch Cancel effect in_progress','Batch Cancel effect completed', 'Tool classification approval-required',
            'Tool classification tool-failed', 'Tool classification tool-pending', 'Tool classification tool-unverified',
            'A different reported tier cannot justify the deferred rate', 'Soonest can use the project tier',
            'Unverified output needs a review index', 'Review preserves the item type',
            'Shared shell_call_output tool-failed', 'Shared program_output structured', 'Shared program_output tool-unverified',
            'Shared output corpus size', 'Shared mcp_call tool-unverified', 'Shared mcp_call structured',
            'Tool classification structured', 'Tool classification tool-call', 'The Batch recovery ID was lost.')
        if ($IsWindows) { 'Windows Doctor changed its output fields.' } else { 'Native count lost its count.'; 'The buffered helper lost the Batch ID.' }
    }
    foreach ($case in $required) {
        if ($output -cnotcontains "legatus-check $case") { throw "$suite did not execute $case" }
    }
    if ($receipt.Count -ne 1 -or $receipt[0] -cnotmatch "^legatus-tests $platform ([0-9]+)$" -or [int]$Matches[1] -lt $minimum) {
        throw "$suite did not confirm the expected checks for $platform"
    }
    $receipt
}
