# A child script that never ran any assertions can still exit with code zero.
$ErrorActionPreference = 'Stop'
foreach ($suite in 'delegation','buffered-portability') {
    $platform = if ($suite -eq 'delegation') { 'delegation' } elseif ($IsWindows) { 'windows' } else { 'unix' }
    $minimum = @{delegation=130; windows=41; unix=50}[$platform]
    $scriptFile = Join-Path $PSScriptRoot "$suite.test.ps1"
    $output = @(& (Join-Path $PSHOME 'pwsh') -NoProfile -NonInteractive -File $scriptFile)
    if ($LASTEXITCODE) { throw "$suite failed with exit code $LASTEXITCODE" }
    $receipt = @($output | Where-Object { $_ -cmatch "^legatus-tests $platform " })
    if ($receipt.Count -ne 1 -or $receipt[0] -cnotmatch "^legatus-tests $platform ([0-9]+)$" -or [int]$Matches[1] -lt $minimum) {
        throw "$suite did not confirm the expected checks for $platform"
    }
    $required = if ($platform -eq 'delegation') {
        @('First request was accepted', 'Recovery used the checkpoint Response ID', 'One review admits no work',
            'A legacy checkpoint still supports startup checks', 'An old receipt does not imply what was requested')
    } else {
        @('An empty output array is valid.', 'Batch Cancel did not classify the effect.', 'Tool classification approval-required',
            'Tool classification tool-failed', 'Tool classification tool-pending', 'Tool classification tool-unverified',
            'Tool classification structured', 'The Batch recovery ID was lost.')
        if ($IsWindows) { 'Windows Doctor changed its output fields.' } else { 'Native count lost its count.'; 'The buffered helper lost the Batch ID.' }
    }
    foreach ($case in $required) {
        if ($output -cnotcontains "legatus-check $case") { throw "$suite did not execute $case" }
    }
    $receipt
}
