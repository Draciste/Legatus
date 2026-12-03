param([string]$CacheDirectory)

$ErrorActionPreference = 'Stop'
$scripts = Split-Path $PSScriptRoot
$installer = Join-Path $scripts 'Install-OpenAiRuntime.ps1'
$launcher = Join-Path $scripts 'openai-agents.ps1'
$previousState = $env:LEGATUS_STATE_DIR
$workspace = Join-Path ([IO.Path]::GetTempPath()) ('legatus-repair-fixture-' + [guid]::NewGuid().ToString('N'))
$env:LEGATUS_STATE_DIR = $workspace
function Assert-RuntimeRejection([string]$Action, [string]$ExpectedMessage) {
    try { $null = & $launcher $Action }
    catch {
        $detail = $_.Exception.Data['OpenAiLocalAgents']
        if (!$detail) { throw }
        $message = if ($detail.message) { $detail.message } else { $_.Exception.Message }
        if ($detail.stage -ne 'preflight' -or $detail.dispatch -ne 'not-attempted' -or
            $detail.outcomeUnconfirmed -isnot [bool] -or $detail.outcomeUnconfirmed -or
            $message -notmatch $ExpectedMessage) { throw }
        return
    }
    throw "Damaged runtime unexpectedly passed $Action."
}
try {
    $parameters = @{ Activate = $true }
    if ($CacheDirectory) {
        $parameters.Offline = $true
        $parameters.CacheDirectory = $CacheDirectory
    }
    $initial = & $installer @parameters
    $metadata = Join-Path $initial.runtime 'node_modules/openai/package.json'
    [IO.File]::Move($metadata, ($metadata + '.unavailable'))
    Assert-RuntimeRejection doctor 'Agents API runtime is missing'
    $repaired = & $installer @parameters
    $selected = & $launcher doctor | ConvertFrom-Json
    if (!$repaired.selected -or !$selected.ready -or !$repaired.retainedInvalidRuntime -or
        $repaired.lockSha256 -ne $initial.lockSha256 -or $repaired.node -ne $selected.node -or
        $repaired.nodeExecutable -ne $selected.nodeExecutable -or !(Test-Path -LiteralPath $metadata -PathType Leaf)) {
        throw 'Runtime repair and launcher do not agree on a qualified installation.'
    }
    $parser = Join-Path $repaired.runtime 'node_modules/saxes/saxes.js'
    [IO.File]::WriteAllText($parser, 'module.exports = {};')
    Assert-RuntimeRejection doctor 'missing the required SVG XML parser'
    [IO.File]::WriteAllText($parser, 'exports.SaxesParser = class { on() {} write() { return this; } close() {} };')
    Assert-RuntimeRejection doctor 'structural validation for svg'
    Assert-RuntimeRejection qualify 'qualification failed: valid SVG publication'
    $parserRepaired = & $installer @parameters
    if (!$parserRepaired.selected -or !$parserRepaired.retainedInvalidRuntime -or
        'svg-validation' -cnotin $parserRepaired.offlineQualification) {
        throw 'Installer did not recover the SVG validation route.'
    }
    $qualification = & $launcher qualify | ConvertFrom-Json
    if ($qualification.sdk -ne $selected.sdk -or $qualification.networkUsed -ne $false -or
        'svg-validation' -cnotin $qualification.passed) { throw 'Repaired launcher failed offline SVG qualification.' }
    $fixtureScripts = Join-Path $workspace 'missing-selector'
    $fixtureManifest = Join-Path $fixtureScripts 'agents-sdk'
    [void][IO.Directory]::CreateDirectory($fixtureManifest)
    # This partial installation has neither a selector nor the updater. Runtime qualification
    # and offline diagnostics must still work through the actual PowerShell and Node entry points.
    Get-ChildItem -LiteralPath $scripts -File | Copy-Item -Destination $fixtureScripts
    $manifestDirectory = Join-Path $scripts 'agents-sdk'
    $recovered = & (Join-Path $fixtureScripts 'Install-OpenAiRuntime.ps1') @parameters -ManifestDirectory $manifestDirectory
    $fixtureLauncher = Join-Path $fixtureScripts 'openai-agents.ps1'
    $confirmed = & $fixtureLauncher doctor | ConvertFrom-Json
    if (!$recovered.selectionChanged -or !$recovered.selected -or !$confirmed.ready -or $confirmed.sdk -ne $selected.sdk) {
        throw 'Activation did not restore the missing selector and select the qualified runtime.'
    }
    $fixtureEntry = Join-Path $fixtureScripts 'openai-agents.mjs'
    $release = Get-Content -Raw -LiteralPath (Join-Path $fixtureScripts 'RELEASE.json') | ConvertFrom-Json
    $directVersion = & $selected.nodeExecutable $fixtureEntry --version | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $directVersion.version -cne $release.version) { throw 'Offline CLI version lookup failed.' }
    $inputVersion = '{"action":"version"}' | & $selected.nodeExecutable $fixtureEntry $recovered.runtime | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $inputVersion.version -cne $release.version) { throw 'Offline JSON version lookup failed.' }
    [pscustomobject]@{ repaired = $true; node = $selected.node; nodeExecutable = $selected.nodeExecutable; sdk = $selected.sdk;
        lockPreserved = $true; missingSelectorRestored = $true; damagedInstanceRetainedUntilCleanup = $true;
        missingParserBlocked = $true; brokenParserBlocked = $true; svgRuntimeRecovered = $true;
        offlineChecksWithoutUpdater = $true } | ConvertTo-Json -Compress
} finally {
    $env:LEGATUS_STATE_DIR = $previousState
    if (Test-Path -LiteralPath $workspace -PathType Container) {
        $absolute = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $workspace).Path)
        if ($absolute -eq [IO.Path]::GetFullPath($workspace)) {
            [IO.Directory]::Delete($absolute, $true)
        }
    }
}
