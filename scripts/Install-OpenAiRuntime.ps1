[CmdletBinding()]
param(
    [string]$ManifestDirectory = (Join-Path $PSScriptRoot 'agents-sdk'),
    [switch]$Activate,
    [switch]$Offline,
    [string]$CacheDirectory
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'OpenAiChildEnvironment.ps1')
. (Join-Path $PSScriptRoot 'OpenAiLocalJson.ps1')
. (Join-Path $PSScriptRoot 'OpenAiPlatform.ps1')
$runtime = & (Join-Path $PSScriptRoot 'Get-OpenAiRuntime.ps1') -ManifestDirectory $ManifestDirectory
$candidatePackageHash = (Get-FileHash -LiteralPath $runtime.Package).Hash
$candidate = ConvertFrom-OpenAiJsonObject (Read-OpenAiLocalText $runtime.Package 1MB)
if ($candidate['dependencies']['openai'] -cne $runtime.Version) {
    throw 'Candidate package.json does not match its OpenAI SDK lock.'
}
$node = Get-LegatusNode
$entry = Join-Path $PSScriptRoot 'openai-agents.mjs'
$mediaSetup = Join-Path $PSScriptRoot 'setup-portable-media.mjs'
$expectedChecks = 'exact-json','multipart-bytes','split-utf8-sse','partial-sse','unknown-write-once','blocked-preflight','daybreak-session-json','svg-validation','request-timeout','fresh-process-recovery'
$loadLock = [string]::Intern('OpenAiLocalApi.TypeLoad.V4')
[Threading.Monitor]::Enter($loadLock)
try {
    if (!('OpenAiLocalTransportV7' -as [type])) { Add-Type -LiteralPath (Join-Path $PSScriptRoot 'OpenAiLocalTransport.cs') }
} finally { [Threading.Monitor]::Exit($loadLock) }

function Invoke-RuntimeProcess([string]$Executable, [string[]]$Arguments, [string]$Directory, [string]$InputText) {
    $start = [Diagnostics.ProcessStartInfo]::new($Executable)
    $start.WorkingDirectory = $Directory
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
    $start.RedirectStandardOutput = [bool]$InputText
    $start.RedirectStandardError = [bool]$InputText
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    if ($InputText) {
        Clear-OpenAiChildEnvironment $start -Offline
    } else {
        Clear-OpenAiChildEnvironment $start -Sdk
        foreach ($name in @($start.Environment.Keys)) {
            if ($name -match '^NPM_(?:CONFIG_|TOKEN$)') { [void]$start.Environment.Remove($name) }
        }
    }
    $process = [Diagnostics.Process]::Start($start)
    try {
        if ($InputText) {
            $budget = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds($(if ($Arguments[0] -eq $mediaSetup) { 600 } else { 45 })))
            try {
                $capture = [OpenAiLocalTransportV7+NativeCapture]::new()
                $payload = [Text.Encoding]::UTF8.GetBytes($InputText)
                $pending = [OpenAiLocalTransportV7]::ReadNativeAsync($process, $payload, 64KB, $budget.Token, $capture)
                $result = $pending.WaitAsync($budget.Token).GetAwaiter().GetResult()
                return [pscustomobject]@{ exitCode = $result.ExitCode; output = $result.Output }
            } catch { throw "Runtime qualification exceeded its local budget or failed to produce a report. Directory: $Directory" }
            finally { $budget.Cancel(); $budget.Dispose() }
        }
        $process.StandardInput.Close()
        if (!$process.WaitForExit(600000)) { throw "Runtime npm installation exceeded its local deadline. Stage: $Directory" }
        [pscustomobject]@{ exitCode = $process.ExitCode }
    } finally {
        try { if (!$process.HasExited) { $process.Kill($true); [void]$process.WaitForExit(1500) } }
        catch { Write-Warning "Could not confirm termination of the local runtime maintenance process. Directory: $Directory" }
        finally { $process.Dispose() }
    }
}

function Assert-LegatusDependencyEvidence($Record) {
    $portable = $Record['portableMedia']
    if ($portable['ready'] -isnot [bool] -or !$portable['ready'] -or
        $portable['required'] -isnot [bool] -or !$portable['required'] -or
        $portable['pack'] -cne $expectedMedia['pack'] -or @($portable['providers']).Count -ne 2) {
        throw 'Missing required portable media evidence.'
    }
    foreach ($index in 0,1) {
        $row = $portable['providers'][$index]
        $source = $expectedMedia['providers'][$index]
        if ($row['provider'] -cne @('ffmpeg.wasm','mediabunny')[$index] -or
            $row['version'] -cne $source['version'] -or $row['pack'] -cne $portable['pack'] -or
            $row['name'] -cne $source['name'] -or $row['provider'] -cne $source['provider'] -or
            ($index -eq 0 -and $row['engine'] -cne $source['engine']) -or
            @($row['files']).Count -ne @($source['files']).Count -or
            $(if ($Record.Contains('passed')) {
                $row['state'] -cne 'verified-sample' -or
                $row['sample']['decoder'] -cne $row['provider'] -or
                $row['sample']['state'] -cne 'decoded' -or
                $row['sample']['output'] -cne '24kHz-mono-s16le' -or
                $row['sample']['decodedBytes'] -ne 4800 -or
                $row['permissions']['mode'] -cne 'scoped-child' -or
                $row['permissions']['transport'] -cne 'stdin-only' -or
                $row['sample']['outputSha256'] -cne '0f26ae938101372c9822b499924ec3e4b47ee15d719b28236b77c6eb3d4ca7bc'
            } else { $row['state'] -cne 'verified-files' })) {
            throw 'Unexpected portable media provider or sample.'
        }
        foreach ($i in 0..(@($source['files']).Count - 1)) {
            foreach ($key in 'file','bytes','sha256') {
                if ($row['files'][$i][$key] -cne $source['files'][$i][$key]) {
                    throw 'Portable media inventory mismatch.'
                }
            }
        }
        if ($Record.Contains('passed')) {
            foreach ($key in 'child','worker','write','addons') {
                $permission = $row['permissions'][$key]
                if ($permission -isnot [bool] -or $permission) { throw 'Unexpected worker permissions.' }
            }
        }
    }
    $backup = $Record['tokenizerBackup']
    $packages = $Record['loaded']['packages']
    $encodings = @($backup['encodings'])
    if ($backup['name'] -cne 'gpt-tokenizer' -or
        $backup['version'] -cne $candidate['dependencies']['gpt-tokenizer'] -or
        $backup['required'] -isnot [bool] -or !$backup['required'] -or $backup['role'] -cne 'backup' -or
        $backup['integrity'] -cne 'verified' -or $backup['knownAnswers'] -cne 'passed' -or
        $backup['mode'] -cne 'ordinary' -or $encodings.Count -ne 3 -or
        'o200k_base' -cnotin $encodings -or 'cl100k_base' -cnotin $encodings -or 'o200k_harmony' -cnotin $encodings -or
        $Record['loaded']['lockSha256'] -ine $runtime.Hash) {
        throw 'Missing backup tokenizer or lock evidence.'
    }
    foreach ($name in 'ajv','openai','saxes') {
        $pkg = $packages[$name]
        if ($pkg['loaded'] -isnot [bool] -or !$pkg['loaded'] -or $pkg['version'] -cne $candidate['dependencies'][$name]) {
            throw "Could not verify the selected $name dependency."
        }
    }
}

function Test-LocalRuntime([string]$Directory) {
    if (!(Test-LegatusSdkInstalled $Directory)) { throw 'SDK installation metadata is missing.' }
    $run = Invoke-RuntimeProcess $node @($entry, $Directory) $Directory '{"action":"doctor"}'
    if ($run.exitCode -ne 0) { throw 'Runtime contract check failed.' }
    $report = ConvertFrom-OpenAiJsonObject $run.output
    if ($report.ready -isnot [bool] -or !$report.ready -or $report.sdk -cne $runtime.Version -or
        $report.liveWebSocket -isnot [bool] -or !$report.liveWebSocket -or
        $report.responsesWebSocketPilot -isnot [bool] -or !$report.responsesWebSocketPilot) {
        throw 'Runtime contract check did not confirm the expected SDK and Live transport.'
    }
    $qualification = Invoke-RuntimeProcess $node @($entry, $Directory) $Directory '{"action":"qualify"}'
    if ($qualification.exitCode -ne 0) { throw 'Offline runtime fixture qualification failed.' }
    $evidence = ConvertFrom-OpenAiJsonObject $qualification.output
    Assert-LegatusDependencyEvidence $report
    Assert-LegatusDependencyEvidence $evidence
    $passed = $evidence['passed']
    if ($evidence.sdk -cne $runtime.Version -or $evidence.version -cne $report.version -or
        $evidence.networkUsed -isnot [bool] -or $evidence.networkUsed -or
        $evidence['syntheticRequests'] -isnot [long] -and $evidence['syntheticRequests'] -isnot [int] -or
        $evidence['syntheticRequests'] -ne 11 -or
        $passed -isnot [array] -or $passed.Count -ne $expectedChecks.Count -or
        @($expectedChecks | Where-Object { $_ -cnotin $passed }).Count) {
        throw 'Missing evidence for the candidate runtime fixture qualification.'
    }
    $report['offlineQualification'] = $evidence['passed']
    $report
}

$probe = Invoke-RuntimeProcess $node @((Join-Path $PSScriptRoot 'file-identity.mjs'), $runtime.Root) $PSScriptRoot '{}'
$volume = ConvertFrom-OpenAiJsonObject $probe.output
if ($probe.exitCode -ne 0 -or $volume['ready'] -isnot [bool] -or !$volume['ready']) {
    throw ('Runtime volume check failed before installation. ' + $volume['message'])
}

$active = Join-Path $PSScriptRoot 'agents-sdk'
$gateKey = [Text.Encoding]::UTF8.GetBytes([IO.Path]::GetFullPath($runtime.Root))
$installName = 'Legatus.RuntimeInstall.' + [Convert]::ToHexString(
        [Security.Cryptography.SHA256]::HashData($gateKey))
$gateName = if ($IsWindows) { 'Local\OpenAiLocalApi.RuntimeActivation' } else {
        'Legatus.RuntimeActivation.' + [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData(
            [Text.Encoding]::UTF8.GetBytes($active)))
    }
# Detect an unusable shared lock namespace before creating an npm stage.
foreach ($name in @($installName; if ($Activate) { $gateName })) {
    try {
        $probe = [Threading.Mutex]::new($false,$name)
        $probe.Dispose()
    } catch {
        if (!$IsWindows) {
            throw 'Cannot open the shared runtime lock. Before starting pwsh, use the same private, user-owned XDG_RUNTIME_DIR (0700) for all Legatus processes. Do not chmod a shared WSLg directory.'
        }
        throw
    }
}
$report = $null
$unusedStage = $null
$retainedRuntime = $null
function Test-ExistingRuntime([string]$Directory) {
    if (!(Test-Path -LiteralPath $Directory -PathType Container)) { return }
    $lock = Join-Path $Directory 'package-lock.json'
    $package = Join-Path $Directory 'package.json'
    if (!(Test-Path -LiteralPath $lock -PathType Leaf) -or
        !(Test-Path -LiteralPath $package -PathType Leaf) -or
        (Get-FileHash -LiteralPath $lock).Hash -ne $runtime.Hash -or
        (Get-FileHash -LiteralPath $package).Hash -ne $candidatePackageHash) { return }
    try { Test-LocalRuntime $Directory }
    catch { Write-Verbose "Existing runtime requires repair: $($_.Exception.Message)" }
}
$mediaArgs = @($mediaSetup, 'install')
if ($Offline) { $mediaArgs += '--offline' }
$mediaResult = Invoke-RuntimeProcess $node $mediaArgs $PSScriptRoot '{}'
if ($mediaResult.exitCode -ne 0) { throw 'Required portable media setup failed. Run node scripts/setup-portable-media.mjs check.' }
$expectedMedia = ConvertFrom-OpenAiJsonObject $mediaResult.output
if ($expectedMedia['ready'] -ne $true) { throw 'Unverified portable media installation.' }
$report = Test-ExistingRuntime $runtime.Runtime
if (!$report) {
    $npmSelection = Invoke-RuntimeProcess $node @((Join-Path $PSScriptRoot 'npm-host.mjs')) $PSScriptRoot '{}'
    if ($npmSelection.exitCode -ne 0) { throw "Install npm with a compatible Node.js runtime. $($npmSelection.output)" }
    $selectedNpm = ConvertFrom-OpenAiJsonObject $npmSelection.output
    $npmNode = $selectedNpm['node']
    $npm = $selectedNpm['script']
    foreach ($program in $npmNode,$npm) {
        if (![IO.Path]::IsPathFullyQualified($program) -or !(Test-Path -LiteralPath $program -PathType Leaf)) {
            throw 'Invalid installer selection. Install npm with a compatible Node.js runtime.'
        }
    }
    [void](New-LegatusStateDirectory $runtime.Root)
    $stage = Join-Path $runtime.Root ('.staging-' + [guid]::NewGuid().ToString('N'))
    [void](New-LegatusStateDirectory $stage)
    Copy-Item -LiteralPath $runtime.Package,$runtime.Lock -Destination $stage
    $stagedLock = Join-Path $stage 'package-lock.json'
    if ((Get-FileHash -LiteralPath $stagedLock).Hash -ne $runtime.Hash) {
        throw 'The candidate lock changed before staging.'
    }
    if ((Get-FileHash -LiteralPath (Join-Path $stage 'package.json')).Hash -ne $candidatePackageHash) {
        throw 'The candidate package manifest changed before staging.'
    }
    $npmArguments = @('ci', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund',
        '--registry', 'https://registry.npmjs.org', '--userconfig=.legatus-user.npmrc',
        '--globalconfig=.legatus-global.npmrc')
    if ($Offline) { $npmArguments += '--offline' }
    if ($CacheDirectory) { $npmArguments += @('--cache', [IO.Path]::GetFullPath($CacheDirectory, $PWD.ProviderPath)) }
    $install = Invoke-RuntimeProcess $npmNode (@($npm) + $npmArguments) $stage
    if ($install.exitCode -ne 0) { throw "npm ci failed. The existing selection is intact. Stage: $stage" }
    if ((Get-FileHash -LiteralPath $stagedLock).Hash -ne $runtime.Hash) {
        throw 'Installation changed the candidate lock.'
    }
    $stageTest = Test-LocalRuntime $stage
    $installGate = [Threading.Mutex]::new($false, $installName)
    $installHeld = $false
    try {
        try { $installHeld = $installGate.WaitOne([TimeSpan]::FromSeconds(60)) }
        catch [Threading.AbandonedMutexException] { $installHeld = $true }
        if (!$installHeld) { throw 'Another Legatus runtime publication is in progress.' }
        $report = Test-ExistingRuntime $runtime.Runtime
        if ($report) {
            $unusedStage = $stage
        } else {
            if (Test-Path -LiteralPath $runtime.Runtime) {
                $retainedRuntime = Join-Path $runtime.Root ('.invalid-runtime-' + [guid]::NewGuid().ToString('N'))
                [IO.Directory]::Move($runtime.Runtime, $retainedRuntime)
            }
            try { [IO.Directory]::Move($stage, $runtime.Runtime) }
            catch {
                if ($retainedRuntime) { [IO.Directory]::Move($retainedRuntime, $runtime.Runtime) }
                throw
            }
            $report = $stageTest
        }
    } finally {
        if ($installHeld) { $installGate.ReleaseMutex() }
        $installGate.Dispose()
    }
}
if ((Get-FileHash -LiteralPath (Join-Path $runtime.Runtime 'package-lock.json')).Hash -ne $runtime.Hash) {
    throw 'The selected runtime differs from its lock.'
}
$qualifiedPackage = Join-Path $runtime.Runtime 'package.json'
if ((Get-FileHash -LiteralPath $qualifiedPackage).Hash -ne $candidatePackageHash) {
    throw 'Candidate package.json differs from the qualified manifest for this lock.'
}
if ($unusedStage) {
    $stagePath = [IO.Path]::GetFullPath($unusedStage)
    $runtimeRoot = [IO.Path]::GetFullPath($runtime.Root)
    if ([IO.Path]::GetDirectoryName($stagePath) -eq $runtimeRoot -and
        [IO.Path]::GetFileName($stagePath) -cmatch '\A\.staging-[a-f0-9]{32}\z') {
        try { [IO.Directory]::Delete($stagePath, $true) }
        catch { Write-Warning "Could not remove the unused qualified stage: $stagePath" }
    }
}
$changed = $false
$manifestRepaired = $false
$activeLock = Join-Path $active 'package-lock.json'
$activePackage = Join-Path $active 'package.json'
if ($Activate) {
    $gate = [Threading.Mutex]::new($false, $gateName)
    $held = $false
    try {
        try { $held = $gate.WaitOne([TimeSpan]::FromSeconds(15)) }
        catch [Threading.AbandonedMutexException] { $held = $true }
        if (!$held) { throw 'Another runtime activation is in progress.' }
        $lockChanged = !(Test-Path -LiteralPath $activeLock -PathType Leaf) -or
            (Get-FileHash -LiteralPath $activeLock).Hash -ne $runtime.Hash
        $packageChanged = !(Test-Path -LiteralPath $activePackage -PathType Leaf) -or
            (Get-FileHash -LiteralPath $activePackage).Hash -ne (Get-FileHash -LiteralPath $qualifiedPackage).Hash
        if ($lockChanged -or $packageChanged) {
            $suffix = '.candidate-' + [guid]::NewGuid().ToString('N')
            $newPackage = Join-Path $active ('package.json' + $suffix)
            $newLock = $activeLock + $suffix
            [IO.File]::Copy($qualifiedPackage, $newPackage)
            [IO.File]::Copy((Join-Path $runtime.Runtime 'package-lock.json'), $newLock)
            if ((Get-FileHash -LiteralPath $newLock).Hash -ne $runtime.Hash) {
                throw 'The qualified runtime lock changed before activation.'
            }
            # Readers select the runtime from the lock. Publish that single selector last.
            [IO.File]::Move($newPackage, $activePackage, $true)
            if ($lockChanged) {
                [IO.File]::Move($newLock, $activeLock, $true)
                $changed = $true
            } else {
                [IO.File]::Delete($newLock)
                $manifestRepaired = $true
            }
        }
        if ((Get-FileHash -LiteralPath $activeLock).Hash -ne $runtime.Hash) {
            throw 'The active lock did not select the intended runtime.'
        }
    } finally {
        if ($held) { $gate.ReleaseMutex() }
        $gate.Dispose()
    }
}
[pscustomobject]@{ sdk = $report.sdk; actions = $report.actionCount; runtime = $runtime.Runtime;
    node = $report.node; nodeExecutable = $report.nodeExecutable; retainedInvalidRuntime = $retainedRuntime;
    portableMedia = $report.portableMedia; offlineQualification = $report.offlineQualification; tokenizerBackup = $report.tokenizerBackup;
    lockSha256 = $runtime.Hash; selected = ((Test-Path -LiteralPath $activeLock -PathType Leaf) -and
        (Get-FileHash -LiteralPath $activeLock).Hash -eq $runtime.Hash);
    selectionChanged = $changed; manifestRepaired = $manifestRepaired }
