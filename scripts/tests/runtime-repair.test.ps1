param([string]$CacheDirectory)

$ErrorActionPreference = 'Stop'
$scripts = Split-Path $PSScriptRoot
$installer = Join-Path $scripts 'Install-OpenAiRuntime.ps1'
$launcher = Join-Path $scripts 'openai-agents.ps1'
$previousState = $env:LEGATUS_STATE_DIR
$previousPython = $env:LEGATUS_UPDATE_PYTHON
$previousMediaHome = $env:DRACISTE_MEDIA_HOME
$previousMediaSeed = $env:DRACISTE_MEDIA_SEED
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
    # Export an already qualified installation, then work only on a private copy.
    $mediaSetup = Join-Path $scripts 'setup-portable-media.mjs'
    $seed = Join-Path $workspace 'off-line 音.zip'
    $exported = & $initial.nodeExecutable $mediaSetup export $seed | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $exported.pack -cne $initial.portableMedia.pack -or
        $exported.sha256 -ne (Get-FileHash -LiteralPath $seed).Hash) { throw 'Unexpected offline media export.' }
    # macOS can expose a temporary directory through /var -> /private/var.
    # Keep the no-link rule for the media store. Resolve the fixture's parent once.
    $physicalWorkspace = & $initial.nodeExecutable -p "require('node:fs').realpathSync.native(process.argv[1])" $workspace
    if ($LASTEXITCODE -ne 0 -or $physicalWorkspace -isnot [string] -or
        ![IO.Path]::IsPathFullyQualified($physicalWorkspace) -or
        (Split-Path -Leaf $physicalWorkspace) -cne (Split-Path -Leaf $workspace) -or
        (Get-FileHash -LiteralPath (Join-Path $physicalWorkspace (Split-Path -Leaf $seed))).Hash -ne $exported.sha256) {
        throw 'Cannot identify the private repair workspace.'
    }
    $env:DRACISTE_MEDIA_HOME = Join-Path $physicalWorkspace 'shared media'
    $env:DRACISTE_MEDIA_SEED = $seed
    $onlyLocal = & $installer -Activate -Offline
    if (!$onlyLocal.portableMedia.ready -or !$onlyLocal.selected -or
        $onlyLocal.portableMedia.pack -cne $exported.pack) { throw 'Offline media installation failed.' }
    $privateGeneration = Join-Path $env:DRACISTE_MEDIA_HOME $exported.pack
    $component = Join-Path $privateGeneration 'mediabunny.min.cjs'
    if (!(Test-Path -LiteralPath $component -PathType Leaf)) { throw 'Missing private media copy.' }
    [IO.File]::AppendAllText($component, ' ')
    $fault = '{"action":"doctor"}' | & $initial.nodeExecutable (Join-Path $scripts 'openai-agents.mjs') $initial.runtime | ConvertFrom-Json
    if ($LASTEXITCODE -ne 1 -or $fault.ready -or $fault.portableMedia.ready -or
        $fault.portableMedia.providers[1].code -cne 'MEDIA_PACK_INTEGRITY') { throw 'Doctor accepted damaged media.' }
    $rejected = $false
    try { $null = & $installer -Activate -Offline }
    catch {
        if ($_.Exception.Message -notlike '*portable media setup failed*') { throw }
        $rejected = $true
    }
    if (!$rejected) { throw 'Installer accepted damaged media.' }
    $healed = & $initial.nodeExecutable $mediaSetup install --offline --repair | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$healed.ready -or $healed.installation -cne 'repaired' -or
        $healed.pack -cne $exported.pack -or !(Test-Path -LiteralPath $healed.retained -PathType Container)) {
        throw 'Offline media recovery failed.'
    }
    $check = & $launcher qualify | ConvertFrom-Json
    if (!$check.portableMedia.ready -or $check.portableMedia.pack -cne $exported.pack) {
        throw 'The launcher cannot see the recovered portable media.'
    }
    foreach ($dependency in 'saxes','ajv','gpt-tokenizer') {
        $unavailable = Join-Path $initial.runtime "node_modules/$dependency/package.json"
        [IO.File]::Move($unavailable, ($unavailable + '.unavailable'))
        Assert-RuntimeRejection doctor ("Agents API runtime is missing " + $dependency)
        [IO.File]::Move(($unavailable + '.unavailable'), $unavailable)
    }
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
    $backup = Join-Path $parserRepaired.runtime 'node_modules/gpt-tokenizer/cjs/encoding/o200k_base.js'
    $expectedHash = (Get-FileHash -LiteralPath $backup).Hash
    [IO.File]::AppendAllText($backup, ' ')
    Assert-RuntimeRejection doctor 'required gpt-tokenizer backup is incomplete'
    Assert-RuntimeRejection qualify 'required gpt-tokenizer backup is incomplete'
    $backupRepaired = & $installer @parameters
    if (!$backupRepaired.selected -or !$backupRepaired.retainedInvalidRuntime -or
        $backupRepaired.tokenizerBackup.knownAnswers -cne 'passed' -or
        (Get-FileHash -LiteralPath $backup).Hash -cne $expectedHash) {
        throw 'The selected backup or its retained evidence is incomplete.'
    }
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
    # A user can have only the PowerShell installation and an empty direct
    # dependency directory. Exercise both entry points without a usable Python.
    $update = Join-Path $fixtureScripts 'update'
    [void][IO.Directory]::CreateDirectory($update)
    Get-ChildItem -LiteralPath (Join-Path $scripts 'update') -File | Copy-Item -Destination $update
    [void][IO.Directory]::CreateDirectory((Join-Path $fixtureManifest 'node_modules'))
    $env:LEGATUS_UPDATE_PYTHON = Join-Path $workspace 'intentionally absent'
    $doctor = & (Join-Path $fixtureScripts 'openai-api.ps1') -Operation Doctor -CheckReadiness
    $counter = $doctor.readiness.tokenizerLocal
    if ($counter.status -cne 'passed' -or $counter.source -cne 'gpt-tokenizer' -or
        $counter.installation -cne 'versioned-locked' -or $counter.selection -cne 'explicit' -or
        $counter.fallbackReason -cne 'tokenizer-interpreter-unavailable') {
        throw ('The versioned tokenizer selection is incorrect: ' + ($counter | ConvertTo-Json -Compress))
    }
    $sample = Join-Path $workspace 'pozdrav ž.txt'
    [IO.File]::WriteAllBytes($sample, [Text.Encoding]::UTF8.GetBytes('hello'))
    $bench = Join-Path $fixtureScripts 'openai-workbench.mjs'
    $count = & $selected.nodeExecutable $bench tokens.local o200k_base $sample | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $count.tokens -ne 1 -or $count.bytes -ne 5 -or
        $count.sha256 -cne '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824' -or
        $count.installation -cne 'versioned-locked' -or $count.version -cne $counter.version -or
        $count.source -cne $counter.source -or $count.serverRequest -ne $false) {
        throw 'PowerShell and direct local counting disagree on selection or bytes.'
    }
    [pscustomobject]@{ versionedLocalCount = $true; repaired = $true; node = $selected.node; nodeExecutable = $selected.nodeExecutable; sdk = $selected.sdk;
        lockPreserved = $true; missingSelectorRestored = $true; damagedInstanceRetainedUntilCleanup = $true;
        missingParserBlocked = $true; brokenParserBlocked = $true; svgRuntimeRecovered = $true;
        allDependenciesRequired = $true; backupCorruptionBlocked = $true; backupRecovered = $true;
        portableMediaRecovered = $true; offlineChecksWithoutUpdater = $true } | ConvertTo-Json -Compress
} finally {
    $env:LEGATUS_STATE_DIR = $previousState
    $env:LEGATUS_UPDATE_PYTHON = $previousPython
    $env:DRACISTE_MEDIA_HOME = $previousMediaHome
    $env:DRACISTE_MEDIA_SEED = $previousMediaSeed
    if (Test-Path -LiteralPath $workspace -PathType Container) {
        $absolute = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $workspace).Path)
        if ($absolute -eq [IO.Path]::GetFullPath($workspace)) {
            [IO.Directory]::Delete($absolute, $true)
        }
    }
}
