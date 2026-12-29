#Requires -Version 7.2
param(
    [ValidateSet('Models', 'Responses', 'RetrieveResponse', 'InputTokens', 'Batch', 'Security', 'SecurityLogin', 'Doctor')]
    [string]$Operation = 'Models',

    [string]$Json,

    [string]$ResponseId,
    [string]$ExpectedCacheBaseline,

    [ValidateSet('Http', 'Cli', 'Wsl')]
    [string]$Transport = 'Http',

    [switch]$AllowCliManagedRetries,

    [string[]]$SecurityArgs,

    [ValidateSet('Submit', 'List', 'Get', 'Cancel', 'File')]
    [string]$BatchAction,

    [string]$BatchTarget,

    [string]$BatchAfter,

    [ValidateRange(1,10000)]
    [int]$ModelLimit,

    [ValidateSet('asc','desc',IgnoreCase=$false)]
    [string]$ModelOrder,

    [ValidatePattern('\A[A-Za-z0-9_][A-Za-z0-9_.:-]{0,255}\z')]
    [string]$ModelAfter,

    [ValidateRange(1, 86400)]
    [int]$TimeoutSeconds,

    [ValidateRange(1, 512)]
    [int]$MaxOutputMiB = 64,

    [ValidateRange(1, 256)]
    [int]$MaxInputMiB = 32,

    [switch]$IncludeReceipt,

    [string]$BatchCompletionWindow,

    [ValidatePattern('\A[A-Za-z0-9][A-Za-z0-9_.-]{0,127}\z')]
    [string]$ClientRequestId,

    [string]$CheckpointPath,

    [ValidatePattern('\Aproj_[A-Za-z0-9_-]{1,128}\z')]
    [string]$CheckpointProject,

    [switch]$IncludeNativeDiagnostics,

    [switch]$CheckReadiness
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'OpenAiChildEnvironment.ps1')
. (Join-Path $PSScriptRoot 'OpenAiFailureClassification.ps1')
. (Join-Path $PSScriptRoot 'OpenAiLocalJson.ps1')
. (Join-Path $PSScriptRoot 'OpenAiPlatform.ps1')
$checkpointFile = $null
$batchInputEvidence = $null

function Write-LocalApiCheckpoint {
    param([string]$State, [System.Collections.IDictionary]$Details)
    if (!$checkpointFile) { return }
    $entry = [ordered]@{ version = 2; state = $State; utc = [DateTimeOffset]::UtcNow.ToString('o');
        operation = $Operation; transport = $Transport; attemptId = $attemptId }
    if ($Operation -eq 'Batch') { $entry.batchAction = $BatchAction }
    if ($Operation -eq 'Batch' -and $BatchAction -eq 'Cancel') { $entry.batchId = $BatchTarget }
    if ($Operation -eq 'Responses' -and $storeRequested -is [bool]) { $entry.storeRequested = $storeRequested }
    if ($Details) {
        if ($Details['storeObserved'] -is [bool]) { $entry.storeObserved = $Details['storeObserved'] }
        foreach ($name in 'requestedModel','reportedModel') {
            if ($Details[$name] -is [string] -and $Details[$name] -cmatch '\A[A-Za-z0-9_][A-Za-z0-9_.:-]{0,255}\z') {
                $entry[$name] = $Details[$name]
            }
        }
    }
    if ($CheckpointProject) { $entry.projectHint = $CheckpointProject }
    if ($effectiveClientRequestId) { $entry.clientRequestId = $effectiveClientRequestId }
    if ($batchInputEvidence) {
        $entry.sourceBytes = $batchInputEvidence.bytes
        $entry.sourceSha256 = $batchInputEvidence.sha256
    }
    foreach ($name in 'kind', 'requestId', 'responseId', 'responseStatus', 'batchId', 'batchStatus',
        'observedBatchStatus', 'observedResponseStatus', 'resourceStatusClassification', 'responseOutputIssue', 'responseUsageIssue',
        'cacheBinding','cacheExpected','cacheReported','cacheIssue','cacheType','cacheReason',
        'storeVerification','modelVerification','historyIssue','historyVerification','previousResponseRequested',
        'previousResponseObserved','conversationRequested','conversationObserved',
        'responseCompletion', 'requestedServiceTier', 'reportedServiceTier', 'tierVerification', 'requestedWindow',
        'inputFileId', 'batchCreateState', 'scanId', 'scanStatus') {
        if ($Details -and $Details[$name] -is [string] -and $Details[$name] -cmatch '\A[A-Za-z0-9_-]{1,240}\z') {
            $entry[$name] = $Details[$name]
        }
    }
    if ($Details -and $Details['responseOutputKinds'] -is [array] -and
        $Details['responseOutputKinds'].Count -in (1..9) -and
        !@($Details['responseOutputKinds'] | Where-Object { $_ -isnot [string] -or
            $_ -cnotin 'text','structured','tool-call','refusal','empty','tool-unverified','tool-pending','tool-failed','approval-required' }).Count) {
        $entry.responseOutputKinds = @($Details['responseOutputKinds'] | Select-Object -Unique)
    }
    if ($Details -and $Details['actionEffect']) { $entry.actionEffect = $Details['actionEffect'] }
    foreach ($name in 'outcomeUnconfirmed', 'checkNativeState', 'localExitConfirmed', 'localIoSettled') {
        if ($Details -and $Details[$name] -is [bool]) { $entry[$name] = $Details[$name] }
    }
    foreach ($name in 'headers', 'headerMethod', 'headerObservedAt', 'headerScope') {
        if ($Details -and $Details[$name]) { $entry[$name] = $Details[$name] }
    }
    foreach ($name in 'status', 'errorCode', 'errorType', 'retryAfterSeconds') {
        if ($Details -and $null -ne $Details[$name]) { $entry[$name] = $Details[$name] }
    }
    foreach ($name in 'recoveryConflictFields','recoveryEvidence') {
        if ($Details -and $Details[$name]) { $entry[$name] = $Details[$name] }
    }
    $bytes = [Text.Encoding]::UTF8.GetBytes(($entry | ConvertTo-Json -Compress -Depth 5) + "`n")
    try {
        $checkpointFile.Write($bytes, 0, $bytes.Length)
        $checkpointFile.Flush($true)
    } catch {
        if ($State -eq 'dispatch_pending') { throw }
        if ($Details) { $Details.checkpointWriteFailed = $true }
        Write-Warning 'Could not persist the post-dispatch checkpoint. Reconcile using the returned receipt before replaying.'
    }
}

function Start-LocalApiCheckpoint {
    if (!$CheckpointPath) { return }
    try {
        $path = [IO.Path]::GetFullPath($CheckpointPath, $PWD.ProviderPath)
        $script:checkpointFile = [IO.FileStream]::new($path, [IO.FileMode]::CreateNew,
            [IO.FileAccess]::Write, [IO.FileShare]::Read)
        Write-LocalApiCheckpoint 'dispatch_pending' $null
    } catch {
        Close-LocalApiCheckpoint
        Stop-LocalApiSetup 'Could not create and flush a new local checkpoint. Request was not dispatched.' 'checkpoint'
    }
}

function Close-LocalApiCheckpoint {
    if (!$checkpointFile) { return }
    try { $checkpointFile.Dispose() }
    catch { Write-Warning 'The local checkpoint could not be closed cleanly.' }
    finally { $script:checkpointFile = $null }
}

function Stop-LocalApiCall {
    param(
        [string]$Message,
        [System.Collections.IDictionary]$Details,
        [string]$Result
    )
    Write-LocalApiCheckpoint 'error' $Details
    $errorDetails = [InvalidOperationException]::new($Message)
    $errorDetails.Data['OpenAiLocalApi'] = $Details
    if ($Result) { $errorDetails.Data['OpenAiLocalApiResult'] = $Result }
    throw $errorDetails
}

function Stop-LocalApiSetup {
    param([string]$Message, [string]$Kind = 'validation')
    Stop-LocalApiCall $Message ([ordered]@{
        kind = $Kind
        operation = $Operation
        transport = $Transport
        outcomeUnconfirmed = $false
    })
}

function Read-LocalApiResult {
    param(
        [System.Threading.Tasks.Task]$Task,
        [System.Threading.CancellationToken]$Token
    )
    while (!$Task.IsCompleted) {
        $Token.ThrowIfCancellationRequested()
        Start-Sleep -Milliseconds 40
    }
    return $Task.GetAwaiter().GetResult()
}

function New-LocalApiBatchSnapshot {
    param([string]$Path, [long]$Limit)
    $directory = Join-Path ([IO.Path]::GetTempPath()) ('openai-batch-' + [Guid]::NewGuid().ToString('N'))
    $snapshotPath = Join-Path $directory ([IO.Path]::GetFileName($Path))
    $ownsDirectory = $false
    try {
        $source = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
        try {
            if ($source.Length -le 0 -or $source.Length -gt $Limit) {
                Stop-LocalApiSetup 'Batch input is empty or exceeds the selected byte limit.' 'input_limit'
            }
            if ($IsWindows) {
                $null = New-Item -ItemType Directory -Path $directory
            } else {
                $directory = [IO.Directory]::CreateTempSubdirectory('openai-batch-').FullName
                $snapshotPath = Join-Path $directory ([IO.Path]::GetFileName($Path))
            }
            $ownsDirectory = $true
            $target = [IO.File]::Open($snapshotPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            $hash = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
            try {
                $buffer = [byte[]]::new(64KB)
                while (($count = $source.Read($buffer, 0, $buffer.Length)) -gt 0) {
                    if ($target.Position + $count -gt $Limit) {
                        Stop-LocalApiSetup 'Batch input exceeds the selected byte limit.' 'input_limit'
                    }
                    $target.Write($buffer, 0, $count)
                    $hash.AppendData($buffer, 0, $count)
                }
                if (!$target.Length) { Stop-LocalApiSetup 'Batch input is empty.' 'input_limit' }
                $evidence = @{bytes = $target.Length; sha256 = [Convert]::ToHexString($hash.GetHashAndReset()).ToLowerInvariant()}
                $target.Flush($true)
            } finally { $target.Dispose(); $hash.Dispose() }
            return @{ handle = [IO.File]::OpenRead($snapshotPath); evidence = $evidence }
        } finally { $source.Dispose() }
    } catch {
        if ($ownsDirectory) { Remove-LocalApiBatchSnapshot $snapshotPath }
        if ($_.Exception.Data.Contains('OpenAiLocalApi')) { throw }
        Stop-LocalApiSetup 'Could not prepare a bounded Batch input snapshot.' 'input_read'
    }
}

function Remove-LocalApiBatchSnapshot {
    param([string]$Path)
    try {
        [IO.File]::Delete($Path)
        [IO.Directory]::Delete([IO.Path]::GetDirectoryName($Path))
    } catch { Write-Warning 'The temporary Batch input snapshot could not be removed.' }
}

function Invoke-LocalApiReadinessProbe {
    param([string]$Executable, [string[]]$Arguments, [string]$Expected, [switch]$Tokenizer, [switch]$LocalCount)
    if (!$Executable -or !(Test-Path -LiteralPath $Executable -PathType Leaf)) { return [pscustomobject]@{ status = 'missing' } }
    $start = [Diagnostics.ProcessStartInfo]::new($Executable)
    $start.WorkingDirectory = if ($nativeHome) { $nativeHome } else { $PSScriptRoot }
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    Clear-OpenAiChildEnvironment $start -Offline
    $start.Environment['OPENAI_CLI_NO_AUTO_UPDATE'] = '1'
    $start.Environment['OPENAI_CLI_NO_UPDATE_CHECK'] = '1'
    $budget = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(8))
    $process = $null
    try {
        $process = [Diagnostics.Process]::Start($start)
        $capture = [OpenAiLocalTransportV7+NativeCapture]::new()
        $pending = [OpenAiLocalTransportV7]::ReadNativeAsync($process, $null, 16KB, $budget.Token, $capture)
        $result = Read-LocalApiResult $pending $budget.Token
        $match = [regex]::Match($result.Output.Trim(), $Expected)
        if ($result.ExitCode -eq 0 -and $match.Success) {
            if ($LocalCount) {
                return [pscustomobject]@{
                    status = 'passed'
                    source = $match.Groups['source'].Value
                    version = $match.Groups['version'].Value
                    selection = $match.Groups['selection'].Value
                    installation = $match.Groups['installation'].Value
                    fallbackReason = $match.Groups['reason'].Value
                }
            }
            return [pscustomobject]@{ status = 'passed'; version = $match.Groups['version'].Value }
        }
        if ($Tokenizer) {
            $reason = $capture.Snapshot($true).Item1
            if ($reason -and $reason.Trim() -cin 'tokenizer-cache-corrupt','tokenizer-cache-missing','tokenizer-wrong-answer','tokenizer-import-unavailable') {
                return [pscustomobject]@{ status = 'failed'; exitCode = $result.ExitCode; reason = $reason.Trim() }
            }
        }
        return [pscustomobject]@{ status = 'failed'; exitCode = $result.ExitCode }
    } catch {
        return [pscustomobject]@{ status = if ($budget.IsCancellationRequested) { 'timeout' } else { 'failed' } }
    } finally {
        $budget.Cancel()
        if ($process) {
            try {
                if (!$process.HasExited) { $process.Kill($true); [void]$process.WaitForExit(1500) }
            } catch {} finally { $process.Dispose() }
        }
        $budget.Dispose()
    }
}

function Test-LocalApiReadiness {
    $lock = [string]::Intern('OpenAiLocalApi.TypeLoad.V4')
    [Threading.Monitor]::Enter($lock)
    try {
        if (!('OpenAiLocalTransportV7' -as [type])) {
            Add-Type -LiteralPath (Join-Path $PSScriptRoot 'OpenAiLocalTransport.cs')
        }
    } finally { [Threading.Monitor]::Exit($lock) }
    $selectedNode = try { Get-LegatusNode } catch { $null }
    $countPattern = '\A(?<source>tiktoken|gpt-tokenizer) (?<version>[\w.+-]+) (?<selection>explicit|user-venv|PATH) (?<installation>primary|(?:direct|legacy|versioned)-locked) (?<reason>none|tokenizer-[a-z-]+)\z'
    $localCount = Invoke-LocalApiReadinessProbe $selectedNode @((Join-Path $PSScriptRoot 'openai-tokens.mjs'), '--probe') $countPattern -LocalCount
    if (!$IsWindows) {
        return [pscustomobject]@{
            scope = 'offline executable checks and the selected local o200k_base route'
            tokenizerLocal = $localCount
            tokenizerEnvironment = 'tokenizerLocal uses tokens.local selection. tokenizerO200kBase only checks the Windows private venv.'
            cli = Invoke-LocalApiReadinessProbe $openAiCli @('--version') '\Aopenai version (?<version>[A-Za-z0-9.+-]+)\z'
            node = Invoke-LocalApiReadinessProbe (Find-LegatusProgram 'node') @('--version') '\Av(?<version>\d+\.\d+\.\d+)\z'
            tokenizerO200kBase = [pscustomobject]@{ status = 'not-applicable' }
            codexSecurityWindowsBuild = $false
        }
    }
    $python = if ($programs) { Join-Path $programs 'OpenAI-Tiktoken/.venv/Scripts/python.exe' }
    $cache = if ($programs) { Join-Path $programs 'OpenAI-Tiktoken/encodings' }
    $tokenProbe = if ($programs) {
        Invoke-LocalApiReadinessProbe $python @('-I', '-B', '-X', 'utf8', (Join-Path $PSScriptRoot 'offline_tokens.py'), $cache, '--probe') '\Atiktoken (?<version>[A-Za-z0-9.+-]+)\z' -Tokenizer
    } else { [pscustomobject]@{ status = 'unavailable'; reason = 'LocalApplicationData unavailable' } }
    $nodeProbe = Invoke-LocalApiReadinessProbe $node @('--version') '\Av(?<version>\d+\.\d+\.\d+)\z'
    [pscustomobject]@{
        scope = 'offline executable checks, build entrypoints and o200k_base known answers'
        tokenizerLocal = $localCount
        tokenizerEnvironment = 'tokenizerLocal uses tokens.local selection. tokenizerO200kBase checks the separate OpenAI-Tiktoken private venv.'
        cli = Invoke-LocalApiReadinessProbe $openAiCli @('--version') '\Aopenai version (?<version>[A-Za-z0-9.+-]+)\z'
        node = $nodeProbe
        tokenizerO200kBase = $tokenProbe
        codexSecurityWindowsBuild = $nodeProbe.status -eq 'passed' -and $securityEntry -and
            (Test-Path -LiteralPath $securityEntry -PathType Leaf) -and
            (Test-Path -LiteralPath (Join-Path $securityRoot 'dist/cli.js') -PathType Leaf)

    }
}

function ConvertFrom-LocalApiJson {
    param([string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return }
    try {
        ConvertFrom-OpenAiJsonObject $Text 64
    } catch {
        # Unusable diagnostics must not replace the original failure.
    }
}

function Get-LocalApiScanEvidence {
    param([string]$Body)
    $parsed = ConvertFrom-LocalApiJson $Body
    if ($parsed -isnot [System.Collections.IDictionary]) { return }
    $envelopeAccepted = $true
    if ($parsed.Contains('ok')) {
        $envelopeAccepted = $parsed['ok'] -is [bool] -and $parsed['ok']
        if ($parsed['data'] -is [System.Collections.IDictionary]) { $parsed = $parsed['data'] }
    }
    $manifest = $parsed['manifest']
    if ($manifest -isnot [System.Collections.IDictionary]) { return }
    $scan = $manifest['scan']
    if ($scan -isnot [System.Collections.IDictionary] -or
        $scan['status'] -isnot [string] -or $scan['status'] -cnotmatch '\A[a-z][a-z0-9_-]{0,79}\z') { return }
    [pscustomobject]@{
        status = $scan['status']
        id = if ($scan['id'] -is [string] -and $scan['id'] -cmatch '\A[A-Za-z0-9_-]{1,200}\z') { $scan['id'] }
        completed = $envelopeAccepted -and $scan['status'] -ceq 'completed'
    }
}

function Add-LocalApiErrorFields {
    param([System.Collections.IDictionary]$Details, $Parsed)
    if ($Parsed -isnot [System.Collections.IDictionary]) { return }
    $statusCode = $Parsed['status_code']
    if (!$Details['status'] -and $statusCode -is [long] -and $statusCode -ge 400 -and $statusCode -le 599) {
        $Details.status = $statusCode
    }
    $apiError = $Parsed['error']
    if ($apiError -is [System.Collections.IDictionary] -and $apiError['error'] -is [System.Collections.IDictionary]) {
        $apiError = $apiError['error']
    }
    if ($apiError -is [System.Collections.IDictionary]) {
        if ($apiError['code'] -is [string] -and $apiError['code'] -cmatch '\A[a-z][a-z0-9_]{0,79}\z') {
            $Details.errorCode = $apiError['code']
        }
        if ($apiError['type'] -is [string] -and $apiError['type'] -cmatch '\A[a-z][a-z0-9_]{0,79}\z') {
            $Details.errorType = $apiError['type']
        }
    } elseif ($Parsed['message'] -is [string] -and $Parsed['message'].StartsWith('Could not connect to the API.', [StringComparison]::Ordinal)) {
        $Details.kind = 'connection'
    }
    $quotaCategory = Get-OpenAiQuotaCategory $Details['errorCode'] $Details['errorType'] $Details['status']
    if ($quotaCategory -eq 'billing') {
        $Details.kind = 'quota'
        $Details.billing = Get-OpenAiBillingFailure $Details['errorCode'] $Details['errorType']
    } elseif ($quotaCategory -cin 'traffic_ramp','provider_overloaded') {
        $Details.kind = $quotaCategory
    } elseif ($quotaCategory) {
        $Details.kind = 'rate_limit'
    } elseif ($Details['status'] -eq 401 -or $Details['errorCode'] -ceq 'invalid_api_key') {
        $Details.kind = 'authentication'
    } elseif ($Details['status'] -eq 403) {
        $Details.kind = 'access_denied'
    } elseif ($Details['status'] -eq 404) {
        $Details.kind = 'not_found'
    } elseif ($Details['status'] -in 400, 422 -or $Details['errorType'] -ceq 'invalid_request_error') {
        $Details.kind = 'api_validation'
    }
}

function Add-LocalApiHttpFields {
    param([System.Collections.IDictionary]$Details, $Response)
    if ($Response.Status) { $Details.status = $Response.Status }
    if ($Response.Headers.Count) {
        $Details.headers = $Response.Headers
        $Details.headerMethod = $Response.Method
        $Details.headerObservedAt = $Response.ObservedAt
        $Details.headerScope = 'request-only'
    }
    if ($Response.RequestId -cmatch '\Areq_[A-Za-z0-9_-]{1,120}\z') { $Details.requestId = $Response.RequestId }
    if ($null -ne $Response.RetryAfterSeconds -and $Response.RetryAfterSeconds -le [int]::MaxValue) {
        $Details.retryAfterSeconds = [int]$Response.RetryAfterSeconds
    }
}

function Add-LocalApiRecoveryEvidence {
    param([System.Collections.IDictionary]$Details, [System.Collections.IDictionary]$Sources)
    $isResponse = $Operation -eq 'Responses'
    if (!$isResponse -and !($Operation -eq 'Batch' -and $BatchAction -eq 'Submit')) { return }

    $fields = if ($isResponse) {
        [ordered]@{ responseId = '\Aresp_[A-Za-z0-9_-]{1,200}\z'; responseStatus = '\A[a-z][a-z0-9_]{0,79}\z' }
    } else {
        [ordered]@{ stage = '\A(?:preparation|upload|create|receipt|wait)\z'; input_file_id = '\Afile[-_][A-Za-z0-9_-]{1,200}\z'; batch_id = '\Abatch_[A-Za-z0-9_-]{1,200}\z' }
    }
    $recovery = [ordered]@{}
    $evidence = [ordered]@{}
    $conflicts = [Collections.Generic.HashSet[string]]::new()
    foreach ($name in $Sources.Keys) {
        $source = $Sources[$name]
        if (!$source -or $source.Length -gt 256KB -or [Text.Encoding]::UTF8.GetByteCount($source) -gt 256KB) { continue }
        $parsed = ConvertFrom-LocalApiJson $source
        if ($parsed -isnot [System.Collections.IDictionary]) { continue }
        $receipts = if ($isResponse) {
            if ((!$parsed.Contains('object') -or $parsed['object'] -ceq 'response') -and
                $parsed['id'] -is [string] -and $parsed['id'] -cmatch $fields['responseId']) {
                @{ responseId = $parsed['id']; responseStatus = $parsed['status'] }
            }
        } else {
            if ($parsed['batch_submission'] -is [System.Collections.IDictionary]) { $parsed['batch_submission'] }
            if ($parsed['object'] -is [string] -and $parsed['object'] -ceq 'batch') {
                @{ stage = 'receipt'; batch_id = $parsed['id']; input_file_id = $parsed['input_file_id'] }
            }
        }
        foreach ($receipt in $receipts) {
            foreach ($field in $fields.Keys) {
                $value = $receipt[$field]
                if ($value -isnot [string] -or $value -cnotmatch $fields[$field]) { continue }
                if (!$evidence.Contains($field)) { $evidence[$field] = @() }
                if ($name -notin $evidence[$field]) { $evidence[$field] += $name }
                if ($conflicts.Contains($field)) { continue }
                if ($recovery.Contains($field) -and $recovery[$field] -cne $value) {
                    $recovery.Remove($field)
                    [void]$conflicts.Add($field)
                } else { $recovery[$field] = $value }
            }
        }
    }
    if ($isResponse -and $recovery['responseId']) {
        $Details.responseId = $recovery['responseId']
        if ($recovery['responseStatus']) { $Details.responseStatus = $recovery['responseStatus'] }
    } elseif (!$isResponse -and $recovery.Count) {
        $Details.recovery = $recovery
        if ($recovery['input_file_id']) { $Details.inputFileId = $recovery['input_file_id'] }
        if ($recovery['batch_id']) { $Details.batchId = $recovery['batch_id'] }
        if ($conflicts.Count -eq 0 -and !$recovery['batch_id'] -and $recovery['stage'] -in 'preparation', 'upload') {
            $Details.batchCreateState = 'not-dispatched'
            $Details.outcomeUnconfirmed = $recovery['stage'] -eq 'upload'
        } else {
            $Details.batchCreateState = if ($recovery['batch_id']) { 'id-observed' } else { 'unknown' }
        }
    }
    if ($evidence.Count) { $Details.recoveryEvidence = $evidence }
    if ($conflicts.Count) { $Details.recoveryConflictFields = @($conflicts) }
}

function Get-LocalApiCapturedSources {
    param([System.Collections.IDictionary]$Details, $Capture, [switch]$Http)
    $stdout = $Capture.Snapshot($false)
    if ($stdout.Item2) { $Details.stdoutTruncated = $true }
    if ($Http) { return [ordered]@{ http = $stdout.Item1 } }
    $stderr = $Capture.Snapshot($true)
    if ($stderr.Item2) { $Details.diagnosticTruncated = $true }
    return [ordered]@{ stdout = $stdout.Item1; stderr = $stderr.Item1 }
}

function Test-LocalCompactionContent([System.Text.Json.JsonElement]$Item) {
    $content = [System.Text.Json.JsonElement]::new()
    return ($Item.TryGetProperty('encrypted_content', [ref]$content) -and $content.ValueKind -eq 'String' -and
        ![string]::IsNullOrWhiteSpace($content.GetString()))
}

function Get-LocalResponseOutputIssue([System.Text.Json.JsonElement]$Root, [string]$Status, [ref]$Kinds, $Review = $null) {
    $output = [System.Text.Json.JsonElement]::new()
    if ($Status -ceq 'completed') {
        if ($Root.TryGetProperty('error', [ref]$output) -and $output.ValueKind -ne 'Null') { return 'output-error-conflict' }
        if ($Root.TryGetProperty('incomplete_details', [ref]$output) -and $output.ValueKind -ne 'Null') { return 'output-incomplete-conflict' }
    }
    if (!$Root.TryGetProperty('output', [ref]$output)) {
        if ($Status -ceq 'completed') { return 'output-array' }
        return
    }
    if ($output.ValueKind -ne 'Array') { return 'output-array' }
    function Test-EncodedData([string]$Value, [switch]$Bare) {
        $raw = $Value -replace '^data:[a-z0-9_.+-]+/[a-z0-9_.+-]+;base64,',''
        if (!$Bare -and $raw -ceq $Value) { return $false }
        if ($raw -cnotmatch '^[A-Za-z0-9+/]+={0,2}\z') { return $false }
        if ($raw.EndsWith('=')) { return ($raw.Length % 4) -eq 0 }
        return ($raw.Length % 4) -ne 1
    }
    function Test-ResultUrl([string]$Url, [switch]$Media) {
        if ($Media -and (Test-EncodedData $Url)) { return $true }
        return $Url -match '^https?://[^/\\?#]' -and $Url -notmatch '[\s\p{Cc}\\]|%(?![\da-f]{2})' -and [uri]::IsWellFormedUriString($Url,'Absolute')
    }
    function Test-SchemaShape($Schema, [ref]$Budget, [int]$Depth=0) {
        $Budget.Value--
        if ($Depth -gt 32 -or $Budget.Value -lt 0) { return $false }
        if ($Schema.ValueKind -ne 'Object') { return $Depth -gt 0 -and $Schema.ValueKind -in 'True','False' }
        foreach ($member in $Schema.EnumerateObject()) {
            $v = $member.Value
            if ($member.Name -ceq 'type') {
                if ($Depth -eq 0 -and $v.GetString() -cne 'object') { return $false }
                $types = if ($v.ValueKind -eq 'Array') { $v.EnumerateArray() } else { $v }
                if (!$types) { return $false }
                $unique = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
                foreach ($t in $types) { if (!$unique.Add($t.GetString()) -or $t.GetString() -cnotin 'object','array','number','integer','string','boolean','null') { return $false } }
            } elseif ($member.Name -ceq '$schema') {
                if ($v.GetString() -cnotmatch '^https?://json-schema\.org/(?:draft-07|draft/(?:2019-09|2020-12))/schema#?$') { return $false }
            } elseif ($member.Name -ceq 'required') {
                $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
                foreach ($field in $v.EnumerateArray()) { if ($field.ValueKind -ne 'String' -or !$seen.Add($field.GetString())) { return $false } }
            } elseif ($member.Name -cin 'properties','patternProperties','$defs','definitions','dependentSchemas') {
                foreach ($field in $v.EnumerateObject()) { if (!(Test-SchemaShape $field.Value $Budget ($Depth+1))) { return $false } }
            } elseif ($member.Name -cin 'allOf','oneOf','anyOf','prefixItems') {
                if (!$v.GetArrayLength()) { return $false }
                foreach ($part in $v.EnumerateArray()) { if (!(Test-SchemaShape $part $Budget ($Depth+1))) { return $false } }
            } elseif ($member.Name -cin 'items','additionalProperties','not','if','then','else','contains','propertyNames') {
                if (!(Test-SchemaShape $v $Budget ($Depth+1))) { return $false }
            }
        }
        return $true
    }
    function Test-ReplayTools($Tools) {
        foreach ($t in $Tools.EnumerateArray()) {
            $key = $t.GetProperty('type').GetString()
            if ($key -cin 'function','custom','namespace') {
                if ($t.GetProperty('name').GetString() -notmatch $visible) { return $false }
                $v = [System.Text.Json.JsonElement]::new()
                $budget = 4096
                if ($key -ceq 'function' -and $t.TryGetProperty('parameters',[ref]$v) -and $v.ValueKind -ne 'Null' -and
                    !(Test-SchemaShape $v ([ref]$budget))) { return $false }
                if ($t.TryGetProperty('strict',[ref]$v) -and $v.ValueKind -notin 'True','False','Null') { return $false }
                if ($key -ceq 'namespace' -and !(Test-ReplayTools $t.GetProperty('tools'))) { return $false }
            } elseif ($key -ceq 'file_search') {
                $ids = $t.GetProperty('vector_store_ids')
                if (!$ids.GetArrayLength()) { return $false }
                foreach ($value in $ids.EnumerateArray()) { if ($value.GetString() -notmatch $visible) { return $false } }
            } elseif ($key -ceq 'mcp') {
                $v = [System.Text.Json.JsonElement]::new()
                if ($t.GetProperty('server_label').GetString() -notmatch $visible -or
                    !(($t.TryGetProperty('server_url',[ref]$v) -and (Test-ResultUrl $v.GetString())) -or
                      ($t.TryGetProperty('connector_id',[ref]$v) -and $v.GetString() -match $visible))) { return $false }
            } elseif ($key -ceq 'code_interpreter') {
                $container = $t.GetProperty('container')
                if ($container.ValueKind -eq 'Object') { if ($container.GetProperty('type').GetString() -cne 'auto') { return $false } }
                elseif ($container.GetString() -notmatch $visible) { return $false }
            } elseif ($key -cnotin 'web_search','web_search_preview','web_search_preview_2025_03_11','web_search_2025_08_26',
                'computer','computer_use_preview','programmatic_tool_calling','image_generation','local_shell','shell','tool_search','apply_patch') { return $false }
        }
        return $true
    }
    $approvals = [Collections.Generic.Dictionary[string,bool]]::new([StringComparer]::Ordinal)
    $calls = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $itemIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $outputKinds = [Collections.Generic.List[string]]::new()
    $returns = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $visible = '[^\s\p{Cf}\p{Cc}\p{M}\u115F\u1160\u2800\u3164\uFFA0]'
    $time = @{}
    foreach ($key in 'created_at','completed_at') {
        $raw = [System.Text.Json.JsonElement]::new()
        if ($Root.TryGetProperty($key,[ref]$raw) -and $raw.ValueKind -ne 'Null') {
            if ($raw.ValueKind -ne 'Number' -or ![double]::IsFinite($raw.GetDouble()) -or $raw.GetDouble() -lt 0) { return 'output-time' }
            $time[$key] = $raw.GetDouble()
        }
    }
    if ($time.Count -eq 2 -and $time.completed_at -lt $time.created_at) { return 'output-time-order' }
    $hosted = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    $agentPath = '\A/root(?:/[^/\s\p{Cc}]+)*\z'
    $token = '\A[A-Za-z0-9._:-]{1,256}\z'
    $previousType = ''
    $position = -1
    foreach ($item in $output.EnumerateArray()) {
        $position++
        $type = [System.Text.Json.JsonElement]::new()
        if ($item.ValueKind -ne 'Object' -or !$item.TryGetProperty('type', [ref]$type) -or
            $type.ValueKind -ne 'String' -or [string]::IsNullOrWhiteSpace($type.GetString())) { return 'output-item' }
        $itemType = $type.GetString()
        $agentName=$null
        $node=[System.Text.Json.JsonElement]::new()
        try {
            if ($item.TryGetProperty('agent',[ref]$node) -and $node.ValueKind -ne 'Null') {
                $agentName=$node.GetProperty('agent_name').GetString()
                if ($agentName -cnotmatch $agentPath -or $agentName.Length -gt 1024 -or $agentName -cmatch '/\.\.?(?:/|$)') { return 'output-agent-tag' }
            }
            if ($itemType -ceq 'configuration_update') {
                if ($previousType -cne 'compaction' -or $item.GetProperty('id').GetString() -cnotmatch $token) { return 'output-configuration-update' }
                $updated=$false
                foreach ($setting in $item.EnumerateObject()) {
                    if ($setting.Name -cin 'type','id','agent') { continue }
                    $value=$setting.Value
                    if ($value.ValueKind -ne 'Object') { return 'output-configuration-update' }
                    if ($setting.Name -ceq 'reasoning') {
                        if ($value.TryGetProperty('effort',[ref]$node)) {
                            if (($node.ValueKind -ne 'Null' -and $node.GetString() -cnotin 'none','minimal','low','medium','high','xhigh','max') -or
                               $value.TryGetProperty('experimental',[ref]$node)) { return 'output-configuration-update' }
                        } elseif ($value.GetProperty('experimental').GetProperty('persistent').GetProperty('deadline').GetString() -cne '24h') { return 'output-configuration-update' }
                    } elseif ($setting.Name -ceq 'text') {
                        $format=$value.GetProperty('format')
                        $fmt=$format.GetProperty('type').GetString()
                        if ($fmt -cnotin 'text','json_schema' -or ($fmt -ceq 'json_schema' -and
                            ($format.GetProperty('name').GetString() -notmatch $visible -or $format.GetProperty('schema').ValueKind -ne 'Object'))) { return 'output-configuration-update' }
                    } elseif ($setting.Name -ceq 'tools') {
                        $changes=@($value.EnumerateObject())
                        if (!$changes.Count -or ($changes.Count -gt 1 -and $value.TryGetProperty('replace',[ref]$node))) { return 'output-configuration-update' }
                        foreach ($c in $changes) {
                            if ($c.Name -cnotin 'add','remove','replace' -or $c.Value.ValueKind -ne 'Array') { return 'output-configuration-update' }
                            foreach ($v in $c.Value.EnumerateArray()) {
                                if ($c.Name -ceq 'remove') { $node=$v }
                                elseif ($v.TryGetProperty('definition',[ref]$node) -eq $v.TryGetProperty('reference',[ref]$node)) { return 'output-configuration-update' }
                                elseif (!$v.TryGetProperty('definition',[ref]$node)) { $node=$v.GetProperty('reference') }
                                if ($node.GetProperty('type').GetString() -notmatch $visible) { return 'output-configuration-update' }
                            }
                        }
                    } else { return 'output-configuration-update' }
                    $updated=$true
                }
                if (!$updated) { return 'output-configuration-update' }
            }
            if ($itemType -cin 'multi_agent_call','multi_agent_call_output','agent_message') {
                if (!$agentName -or $item.GetProperty('id').GetString() -cnotmatch $token) { return 'output-agent-identity' }
                if ($itemType -ceq 'agent_message') {
                    if ($item.GetProperty('author').GetString() -cnotmatch $agentPath -or
                        $item.GetProperty('recipient').GetString() -cne $agentName) { return 'output-agent-message' }
                    $parts=$item.GetProperty('content')
                } else {
                    $link=$item.GetProperty('call_id').GetString()
                    $action=$item.GetProperty('action').GetString()
                    if ($link -cnotmatch $token -or $action -cnotin 'spawn_agent','interrupt_agent','list_agents','send_message','followup_task','wait_agent') { return 'output-agent-action' }
                    if ($itemType -ceq 'multi_agent_call') {
                        $decoded=[System.Text.Json.JsonDocument]::Parse($item.GetProperty('arguments').GetString())
                        try { if ($decoded.RootElement.ValueKind -ne 'Object') { return 'output-agent-arguments' } }
                        finally { $decoded.Dispose() }
                        $hosted.Add($link, $action+' '+$agentName)
                    } else {
                        if (!$hosted.ContainsKey($link) -or $hosted[$link] -cne $action+' '+$agentName -or !$returns.Add($link)) { return 'output-agent-call-binding' }
                        $null=$hosted.Remove($link)
                        $parts=$item.GetProperty('output')
                    }
                }
                if ($itemType -cne 'multi_agent_call') {
                    if (!$parts.GetArrayLength()) { return 'output-agent-message' }
                    foreach ($piece in $parts.EnumerateArray()) {
                        $pt=$piece.GetProperty('type').GetString()
                        if ($itemType -ceq 'multi_agent_call_output' -and $pt -cne 'output_text') { return 'output-agent-result' }
                        if ($pt -ceq 'output_text') {
                            if ($piece.GetProperty('annotations').ValueKind -ne 'Array' -or $piece.GetProperty('logprobs').ValueKind -ne 'Array' -or $piece.GetProperty('text').ValueKind -ne 'String') { return 'output-agent-result' }
                        } elseif ($pt -ceq 'encrypted_content') {
                            if ($piece.GetProperty('encrypted_content').GetString() -notmatch $visible) { return 'output-agent-message' }
                        } elseif ($pt -cin 'text','input_text','reasoning_text','summary_text','refusal') {
                            $k=if ($pt -ceq 'refusal') {'refusal'} else {'text'}
                            if ($piece.GetProperty($k).GetString() -notmatch $visible) { return 'output-agent-message' }
                        } else { return 'output-agent-content-unassessed' }
                    }
                }
            }
        } catch { if ($itemType -ceq 'configuration_update') { return 'output-configuration-update' }; return 'output-agent-shape' }
        $previousType=$itemType
        if ($Status -ceq 'completed' -and $itemType -cnotin @(
            'current_time_reminder','reasoning_deadline','clock_call','clock_call_output',
            'video_metadata_call','video_metadata_call_output','video_read_call','video_read_call_output',
            'configuration_update','multi_agent_call','multi_agent_call_output','agent_message','message', 'file_search_call', 'function_call', 'function_call_output',
            'web_search_call', 'computer_call', 'computer_call_output', 'reasoning',
            'program', 'program_output', 'tool_search_call', 'tool_search_output',
            'additional_tools', 'compaction', 'image_generation_call', 'code_interpreter_call',
            'local_shell_call', 'local_shell_call_output', 'shell_call', 'shell_call_output',
            'apply_patch_call', 'apply_patch_call_output', 'mcp_call', 'mcp_list_tools',
            'mcp_approval_request', 'mcp_approval_response', 'custom_tool_call', 'custom_tool_call_output'
        )) { return 'output-item-unassessed' }
        if ($itemType -ceq 'compaction') {
            if (!(Test-LocalCompactionContent $item)) { return 'output-compaction-content' }
            $id = [System.Text.Json.JsonElement]::new()
            if (!$item.TryGetProperty('id', [ref]$id) -or $id.ValueKind -ne 'String' -or
                [string]::IsNullOrWhiteSpace($id.GetString())) { return 'output-compaction-id' }
        }
        $identity = [System.Text.Json.JsonElement]::new()
        if ($item.TryGetProperty('id', [ref]$identity)) {
            if ($identity.ValueKind -ne 'String' -or $identity.GetString() -notmatch $visible) { return 'output-item-id' }
            if (!$itemIds.Add($identity.GetString())) { return 'output-duplicate-item-id' }
        } elseif ($Status -ceq 'completed' -and $itemType -ceq 'message') { return 'output-item-id' }
        if ($Status -ceq 'completed' -and $itemType -cin 'message','function_call','custom_tool_call') {
            $presentStatus = [System.Text.Json.JsonElement]::new()
            if ($itemType -ceq 'message' -and (!$item.TryGetProperty('status', [ref]$presentStatus) -or
                ($item.TryGetProperty('error',[ref]$presentStatus) -and $presentStatus.ValueKind -ne 'Null'))) { return 'output-item-status' }
            if ($item.TryGetProperty('status', [ref]$presentStatus) -and
                ($presentStatus.ValueKind -ne 'String' -or $presentStatus.GetString() -cne 'completed')) { return 'output-item-status' }
        }
        $fieldValue = [System.Text.Json.JsonElement]::new()
        if ($itemType -ceq 'mcp_approval_response' -and $item.TryGetProperty('approval_request_id',[ref]$fieldValue) -and $fieldValue.ValueKind -eq 'String') {
            $request = $fieldValue.GetString()
            if ($item.TryGetProperty('approve',[ref]$fieldValue) -and $fieldValue.ValueKind -in 'True','False') {
                if ($approvals.ContainsKey($request)) {
                    if ($approvals[$request] -ne $fieldValue.GetBoolean()) { return 'output-conflicting-approval' }
                    return 'output-duplicate-approval'
                }
                $approvals.Add($request,$fieldValue.GetBoolean())
            }
        }
        if (($itemType.EndsWith('_call') -or $itemType -ceq 'program') -and $item.TryGetProperty('call_id',[ref]$fieldValue) -and
            $fieldValue.ValueKind -eq 'String' -and !$calls.Add($fieldValue.GetString())) { return 'output-duplicate-call-id' }
        if ($itemType -cin 'function_call','custom_tool_call') {
            $custom = $itemType -ceq 'custom_tool_call'
            $inputField = if ($custom) { 'input' } else { 'arguments' }
            $callId = [System.Text.Json.JsonElement]::new()
            $name = [System.Text.Json.JsonElement]::new()
            $argsValue = [System.Text.Json.JsonElement]::new()
            if (!$item.TryGetProperty('call_id', [ref]$callId) -or $callId.ValueKind -ne 'String' -or
                $callId.GetString() -notmatch $visible -or
                !$item.TryGetProperty('name', [ref]$name) -or $name.ValueKind -ne 'String' -or
                $name.GetString() -notmatch $visible -or
                !$item.TryGetProperty($inputField, [ref]$argsValue) -or $argsValue.ValueKind -ne 'String') {
                if ($custom) { return 'output-custom-tool-call-fields' }
                return 'output-function-call-fields'
            }
            $errValue = [System.Text.Json.JsonElement]::new()
            $callKind = if ($item.TryGetProperty('error',[ref]$errValue) -and $errValue.ValueKind -ne 'Null') { 'tool-failed' } else { 'tool-call' }
            if (!$outputKinds.Contains($callKind)) { $outputKinds.Add($callKind) }
            if ($custom) { continue }
            $itemStatus = [System.Text.Json.JsonElement]::new()
            if ($Status -ceq 'completed' -or ($item.TryGetProperty('status', [ref]$itemStatus) -and
                $itemStatus.ValueKind -eq 'String' -and $itemStatus.GetString() -ceq 'completed')) {
                $argumentsDocument = $null
                try {
                    $argumentsDocument = [System.Text.Json.JsonDocument]::Parse($argsValue.GetString())
                    if ($argumentsDocument.RootElement.ValueKind -ne 'Object') { return 'output-function-call-arguments' }
                    Assert-OpenAiJsonMembers $argumentsDocument.RootElement -Recursive
                } catch { return 'output-function-call-arguments' }
                finally { if ($argumentsDocument) { $argumentsDocument.Dispose() } }
            }
        }
        if ($itemType -ceq 'message') {
            $phase = if ($item.TryGetProperty('phase',[ref]$fieldValue) -and $fieldValue.ValueKind -ne 'Null') {
                if ($fieldValue.ValueKind -ne 'String' -or $fieldValue.GetString() -cnotin 'commentary','final_answer') { return 'output-message-phase' }
                $fieldValue.GetString()
            }
            $role = [System.Text.Json.JsonElement]::new()
            $hasRole = $item.TryGetProperty('role', [ref]$role)
            if (($hasRole -or $Status -ceq 'completed') -and
                ($role.ValueKind -ne 'String' -or $role.GetString() -cne 'assistant')) { return 'output-message-role' }
            $content = [System.Text.Json.JsonElement]::new()
            if (!$item.TryGetProperty('content', [ref]$content) -or $content.ValueKind -ne 'Array') { return 'output-message-content' }
            foreach ($part in $content.EnumerateArray()) {
                if ($part.ValueKind -ne 'Object' -or !$part.TryGetProperty('type', [ref]$type) -or
                    $type.ValueKind -ne 'String' -or [string]::IsNullOrWhiteSpace($type.GetString())) { return 'output-message-content' }
                $field = switch -CaseSensitive ($type.GetString()) { 'output_text' { 'text' } 'refusal' { 'refusal' } }
                if (!$field -and $Status -ceq 'completed') { return 'output-message-content' }
                if ($field -and (!$part.TryGetProperty($field, [ref]$type) -or $type.ValueKind -ne 'String')) {
                    return 'output-message-content'
                }
                if ($field -ceq 'refusal') {
                    try { if ($type.GetString() -notmatch $visible) { return 'output-message-content' } } catch { return 'output-message-content' }
                }
                if ($field -ceq 'text') {
                    try { $messageText = $type.GetString() } catch { return 'output-message-content' }
                    $annotations = [System.Text.Json.JsonElement]::new()
                    if ($Status -ceq 'completed' -and $part.TryGetProperty('annotations',[ref]$annotations)) {
                        if ($annotations.ValueKind -ne 'Array') { return 'output-message-content' }
                        $pointCount = $null
                        foreach ($a in $annotations.EnumerateArray()) {
                            try {
                                $target = $a.GetProperty('type').GetString()
                                if ($target -cin 'url_citation','container_file_citation') {
                                    $left = $a.GetProperty('start_index').GetInt32()
                                    $right = $a.GetProperty('end_index').GetInt32()
                                    if ($left -lt 0 -or $right -le $left) { return 'output-message-content' }
                                    if ($target -ceq 'url_citation') {
                                        if ($null -eq $pointCount) {
                                            # UTF-32 counts Unicode scalars, including separate combining marks.
                                            $pointCount = [Text.Encoding]::UTF32.GetByteCount($messageText) / 4
                                        }
                                        if ($right -gt $pointCount) { return 'output-message-content' }
                                        if ($a.GetProperty('title').GetString() -notmatch $visible) { return 'output-message-content' }
                                        $url = $a.GetProperty('url').GetString()
                                        if (!(Test-ResultUrl $url)) { return 'output-message-content' }
                                    } elseif ($right -gt $messageText.Length -or [char]::IsLowSurrogate($messageText[$left]) -or
                                        ($right -lt $messageText.Length -and [char]::IsLowSurrogate($messageText[$right])) -or
                                        $a.GetProperty('filename').GetString() -notmatch $visible -or !$a.GetProperty('file_id').GetString().Trim() -or !$a.GetProperty('container_id').GetString().Trim()) { return 'output-message-content' }
                                } elseif ($target -cin 'file_citation','file_path') {
                                    $position = $a.GetProperty('index').GetInt32()
                                    if (($target -ceq 'file_citation' -and $a.GetProperty('filename').GetString() -notmatch $visible) -or
                                        $position -lt 0 -or $position -gt $messageText.Length -or
                                        ($position -lt $messageText.Length -and [char]::IsLowSurrogate($messageText[$position])) -or !$a.GetProperty('file_id').GetString().Trim()) { return 'output-message-content' }
                                } else { return 'output-message-content' }
                            } catch { return 'output-message-content' }
                        }
                    }
                }
                $kind = if ($agentName -and ($agentName -cne '/root' -or $phase -cne 'final_answer')) { 'internal' }
                    elseif ($field -ceq 'refusal') { 'refusal' }
                    elseif (!$field) { 'structured' }
                    elseif ($phase -cne 'commentary' -and $messageText -match $visible) { 'text' }
                if ($kind -and !$outputKinds.Contains($kind)) { $outputKinds.Add($kind) }
            }
        } elseif ($itemType -cnotin 'function_call','custom_tool_call') {
            $element = [System.Text.Json.JsonElement]::new()
            $hasState = $item.TryGetProperty('status',[ref]$element)
            $toolState = if ($item.TryGetProperty('status', [ref]$element) -and $element.ValueKind -eq 'String') { $element.GetString() }
            $kind = if (($item.TryGetProperty('error', [ref]$element) -and $element.ValueKind -ne 'Null') -or
                    $toolState -cin 'failed','cancelled','incomplete') { 'tool-failed' }
                elseif ($itemType -cin 'multi_agent_call','multi_agent_call_output','agent_message','configuration_update') { 'structured' }
                elseif ($itemType -ceq 'mcp_approval_request') { 'approval-required' }
                elseif ($toolState -cin 'queued','in_progress','searching','interpreting','generating','calling') { 'tool-pending' }
                elseif ($itemType -cin 'current_time_reminder','reasoning_deadline','reasoning') {
                    try {
                        $valid = $item.GetProperty('id').GetString().Trim()
                        if ($itemType -ceq 'reasoning') {
                            $valid = $valid -and (!$hasState -or $toolState -ceq 'completed')
                            foreach ($p in $item.GetProperty('summary').EnumerateArray()) {
                                if ($p.GetProperty('type').GetString() -cne 'summary_text' -or $p.GetProperty('text').ValueKind -ne 'String') { $valid = $false }
                            }
                        } elseif ($itemType -ceq 'current_time_reminder') {
                            $valid = $valid -and $item.GetProperty('current_time').GetString() -match $visible
                        } else {
                            $valid = $valid -and $item.GetProperty('deadline').GetString() -match $visible -and $item.GetProperty('reason').GetString() -cin 'turn_start','activated','updated'
                        }
                    } catch { $valid = $false }
                    if ($valid) { continue }
                    'tool-unverified'
                }
                elseif ($itemType -cin 'clock_call','video_metadata_call','video_read_call') {
                    if ($identity.ValueKind -eq 'String' -and $item.TryGetProperty('call_id',[ref]$element) -and $element.ValueKind -eq 'String' -and $element.GetString().Trim()) { 'tool-call' } else { 'tool-unverified' }
                }
                elseif ($itemType -cin 'computer_call','shell_call','local_shell_call','apply_patch_call') { 'tool-call' }
                elseif ($itemType.EndsWith('_call') -or $itemType -cin 'mcp_list_tools','reasoning') {
                    # The native path has no raster decoder. Keep images for review by the Node validator.
                    $valid = $false
                    try {
                        $hasID = $item.GetProperty('id').GetString().Trim()
                        if ($hasID -and $itemType -ceq 'mcp_list_tools' -and (!$hasState -or $toolState -ceq 'completed')) {
                            $tools = $item.GetProperty('tools')
                            $valid = ($item.GetProperty('server_label').GetString() -match $visible) -and $tools.ValueKind -eq 'Array'
                            $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
                            foreach ($tool in $tools.EnumerateArray()) {
                                if (!$names.Add($tool.GetProperty('name').GetString())) { $valid = $false }
                                $schema = $tool.GetProperty('input_schema')
                                $budget = 4096
                                if (!(Test-SchemaShape $schema ([ref]$budget))) { $valid = $false }
                                if (($schema.TryGetProperty('type',[ref]$element) -and $element.GetString() -cne 'object') -or
                                    ($schema.TryGetProperty('properties',[ref]$element) -and $element.ValueKind -ne 'Object')) { $valid = $false }
                                if (!$tool.GetProperty('name').GetString().Trim() -or $tool.GetProperty('input_schema').ValueKind -ne 'Object') { $valid = $false }
                            }
                        } elseif ($hasID -and $toolState -ceq 'completed') {
                            if ($itemType -ceq 'web_search_call') {
                                $action = $item.GetProperty('action')
                                $actionType = $action.GetProperty('type').GetString()
                                $valid = $actionType -cin 'open_page','search','find_in_page'
                                if ($actionType -cin 'find_in_page','open_page') {
                                    $url = $action.GetProperty('url').GetString()
                                    $valid = (Test-ResultUrl $url) -and
                                        ($actionType -cne 'find_in_page' -or $action.GetProperty('pattern').GetString().Trim())
                                } elseif ($actionType -ceq 'search') {
                                    if (!$action.TryGetProperty('query',[ref]$element) -and !($action.TryGetProperty('queries',[ref]$element) -and $element.GetArrayLength())) { $valid = $false }
                                    if ($action.TryGetProperty('query',[ref]$element) -and $element.GetString() -notmatch $visible) { $valid = $false }
                                    if ($action.TryGetProperty('queries',[ref]$element)) {
                                        foreach ($q in $element.EnumerateArray()) { if ($q.GetString() -notmatch $visible) { $valid = $false } }
                                    }
                                    if ($action.TryGetProperty('sources',[ref]$element)) {
                                        foreach ($source in $element.EnumerateArray()) {
                                            $url = $source.GetProperty('url').GetString()
                                            if ($source.GetProperty('type').GetString() -cne 'url' -or !(Test-ResultUrl $url)) { $valid = $false }
                                        }
                                    }
                                }
                            } elseif ($itemType -ceq 'file_search_call') {
                                $valid = $item.GetProperty('queries').GetArrayLength() -gt 0
                                foreach ($query in $item.GetProperty('queries').EnumerateArray()) { if ($query.GetString() -notmatch $visible) { $valid = $false } }
                                if ($item.TryGetProperty('results',[ref]$element) -and $element.ValueKind -ne 'Null') {
                                    foreach ($hit in $element.EnumerateArray()) {
                                        $prop = [System.Text.Json.JsonElement]::new()
                                        $found = $false
                                        foreach ($key in 'text','file_id','filename') {
                                            if ($hit.TryGetProperty($key,[ref]$prop)) {
                                                $found = $true
                                                if ($prop.GetString() -notmatch $visible) { $valid = $false }
                                            }
                                        }
                                        if ($hit.TryGetProperty('attributes',[ref]$prop) -and $prop.ValueKind -eq 'Object') {
                                            foreach ($attr in $prop.EnumerateObject()) { if ($attr.Value.ValueKind -notin 'String','Number','True','False') { $valid=$false } }
                                        }
                                        if (!$found -or ($hit.TryGetProperty('score',[ref]$prop) -and ($prop.GetDouble() -lt 0 -or $prop.GetDouble() -gt 1)) -or
                                            ($hit.TryGetProperty('attributes',[ref]$prop) -and $prop.ValueKind -notin 'Object','Null')) { $valid = $false }
                                    }
                                }
                            } elseif ($itemType -ceq 'mcp_call') {
                                $valid = $item.GetProperty('output').GetString() -match $visible -and $item.GetProperty('name').GetString() -match $visible -and
                                    $item.GetProperty('server_label').GetString() -match $visible -and $item.TryGetProperty('arguments',[ref]$element)
                                if ($valid) {
                                    $argumentsDocument = [System.Text.Json.JsonDocument]::Parse($element.GetString())
                                    try {
                                        Assert-OpenAiJsonMembers $argumentsDocument.RootElement -Recursive
                                        $valid = $valid -and $argumentsDocument.RootElement.ValueKind -eq 'Object'
                                    } finally { $argumentsDocument.Dispose() }
                                }
                            } elseif ($itemType -ceq 'code_interpreter_call') {
                                $valid = $item.GetProperty('outputs').ValueKind -eq 'Array' -and
                                    ($item.GetProperty('container_id').GetString() -match $visible) -and ($item.GetProperty('code').GetString() -match $visible -or
                                    ($item.GetProperty('code').ValueKind -eq 'Null' -and $item.GetProperty('outputs').GetArrayLength()))
                                foreach ($p in $item.GetProperty('outputs').EnumerateArray()) {
                                    $kindName = $p.GetProperty('type').GetString()
                                    if ($kindName -ceq 'logs') { if ($p.GetProperty('logs').ValueKind -ne 'String') { $valid = $false } }
                                    elseif ($kindName -ceq 'image') {
                                        $url = $p.GetProperty('url').GetString()
                                        if (!(Test-ResultUrl $url)) { $valid = $false }
                                    } else { $valid = $false }
                                }
                            }
                        }
                    } catch { $valid = $false }
                    if ($valid) { 'structured' } else { 'tool-unverified' }
                }
                elseif ($itemType -cin 'program','additional_tools') {
                    try {
                        $valid = $identity.ValueKind -eq 'String'
                        if ($itemType -ceq 'program') {
                            foreach ($key in 'call_id','code','fingerprint') { if ($item.GetProperty($key).GetString() -notmatch $visible) { $valid=$false } }
                        } else { $valid = $valid -and $item.GetProperty('role').GetString() -match $visible -and (Test-ReplayTools $item.GetProperty('tools')) }
                    } catch { $valid = $false }
                    if ($valid) { 'structured' } else { 'tool-unverified' }
                }
                elseif ($itemType.EndsWith('_output') -or $itemType -ceq 'mcp_approval_response') {
                    $failed = $false
                    try {
                        $valid = $identity.ValueKind -eq 'String'
                        if ($itemType -ceq 'mcp_approval_response') {
                            $valid = $valid -and ($item.GetProperty('approval_request_id').GetString() -match $visible) -and $item.GetProperty('approve').ValueKind -in 'True','False'
                        } elseif ($itemType -ceq 'local_shell_call_output') {
                            $doc = [System.Text.Json.JsonDocument]::Parse($item.GetProperty('output').GetString())
                            try { Assert-OpenAiJsonMembers $doc.RootElement -Recursive } finally { $doc.Dispose() }
                        } else {
                            $link = $item.GetProperty('call_id').GetString()
                            if ($itemType -ceq 'tool_search_output' -and $item.GetProperty('call_id').ValueKind -eq 'Null' -and $item.GetProperty('execution').GetString() -ceq 'server') { }
                            elseif ($link -notmatch $visible) { $valid = $false }
                            elseif (!$returns.Add($link)) { return 'output-duplicate-return' }
                            if ($itemType -cnotin 'clock_call_output','video_metadata_call_output' -and $toolState -cne 'completed') { $valid = $false }
                            $hasOutput = $item.TryGetProperty('output',[ref]$element)
                            switch -CaseSensitive ($itemType) {
                                'apply_patch_call_output' { $valid = $valid -and (!$hasOutput -or $element.ValueKind -in 'Null','String') }
                                'computer_call_output' {
                                    $part = [System.Text.Json.JsonElement]::new()
                                    $valid = $valid -and $element.GetProperty('type').GetString() -ceq 'computer_screenshot' -and
                                        (($element.TryGetProperty('file_id',[ref]$part) -and $part.GetString().Trim()) -or
                                        ($element.TryGetProperty('image_url',[ref]$part) -and (Test-ResultUrl $part.GetString() -Media)))
                                    if ($element.TryGetProperty('image_url',[ref]$part) -and $part.ValueKind -ne 'Null' -and !(Test-ResultUrl $part.GetString() -Media)) { $valid=$false }
                                }
                                'shell_call_output' {
                                    if ($item.TryGetProperty('max_output_length',[ref]$fieldValue) -and $fieldValue.ValueKind -ne 'Null' -and
                                        ($fieldValue.GetInt64() -lt 0 -or $fieldValue.GetInt64() -gt 9007199254740991)) { $valid=$false }
                                    if (!$element.GetArrayLength()) { $valid = $false }
                                    foreach ($p in $element.EnumerateArray()) {
                                        $outcome = $p.GetProperty('outcome')
                                        if ($p.GetProperty('stdout').ValueKind -ne 'String' -or $p.GetProperty('stderr').ValueKind -ne 'String') { $valid = $false }
                                        if ($outcome.GetProperty('type').GetString() -ceq 'timeout') { $failed = $true }
                                        elseif ($outcome.GetProperty('type').GetString() -cne 'exit') { $valid = $false }
                                        elseif ($outcome.GetProperty('exit_code').GetInt64() -ne 0) { $failed = $true }
                                    }
                                }
                                'tool_search_output' {
                                    $valid = $valid -and $item.GetProperty('execution').GetString() -cin 'server','client'
                                    $valid = $valid -and (Test-ReplayTools $item.GetProperty('tools'))
                                }
                                'program_output' { $valid = $valid -and $item.GetProperty('result').GetString() -match $visible }
                                'video_read_call_output' {
                                    $valid = $valid -and $item.GetProperty('execution').GetString() -cin 'client','server'
                                    if ($element.ValueKind -eq 'String') { $valid = $valid -and $element.GetString() -match $visible }
                                    else {
                                        $media = [System.Text.Json.JsonElement]::new()
                                        $linkField = [System.Text.Json.JsonElement]::new()
                                        $previous = -1
                                        if ($element.TryGetProperty('frames',[ref]$media)) {
                                            foreach ($f in $media.EnumerateArray()) {
                                                $stamp = $f.GetProperty('timestamp_seconds').GetDouble()
                                                if (![double]::IsFinite($stamp) -or $stamp -lt 0 -or $stamp -le $previous -or
                                                    ($f.TryGetProperty('image_url',[ref]$linkField) -and !(Test-ResultUrl $linkField.GetString() -Media))) { $valid = $false }
                                                $previous = $stamp
                                            }
                                        }
                                        if ($element.TryGetProperty('audio',[ref]$media)) {
                                            $stamp = $media.GetProperty('start_seconds').GetDouble()
                                            if (![double]::IsFinite($stamp) -or $stamp -lt 0 -or
                                                ($media.TryGetProperty('audio_url',[ref]$linkField) -and !(Test-ResultUrl $linkField.GetString() -Media))) { $valid = $false }
                                        } elseif ($previous -lt 0) { $valid = $false }
                                    }
                                }
                                'video_metadata_call_output' {
                                    $valid = $valid -and $item.GetProperty('execution').GetString() -cin 'server','client'
                                    if ($element.ValueKind -eq 'Object') {
                                        $duration = $element.GetProperty('duration_seconds').GetDouble()
                                        $valid = $valid -and [double]::IsFinite($duration) -and $duration -ge 0 -and
                                            $element.GetProperty('has_audio').ValueKind -in 'True','False' -and
                                            $element.GetProperty('height').GetInt64() -gt 0 -and $element.GetProperty('width').GetInt64() -gt 0
                                        if ($element.TryGetProperty('source_fps',[ref]$fieldValue) -and
                                            (![double]::IsFinite($fieldValue.GetDouble()) -or $fieldValue.GetDouble() -le 0)) { $valid=$false }
                                    } else { $valid = $valid -and $element.GetString() -match $visible }
                                }
                                default {
                                    if ($element.ValueKind -eq 'Array' -and $itemType -cne 'clock_call_output') {
                                        if (!$element.GetArrayLength()) { $valid = $false }
                                        foreach ($p in $element.EnumerateArray()) {
                                            $part = [System.Text.Json.JsonElement]::new()
                                            $keys = switch ($p.GetProperty('type').GetString()) {
                                                'input_text' { 'text' } 'input_image' { 'file_id','image_url' } 'input_file' { 'file_id','file_data','file_url' }
                                            }
                                            $found = $false
                                            if ($p.TryGetProperty('detail',[ref]$part) -and $part.GetString() -cnotin 'auto','low','high','original') { $valid=$false }
                                            if ($p.TryGetProperty('image_url',[ref]$part) -and $part.ValueKind -ne 'Null' -and !(Test-ResultUrl $part.GetString() -Media)) { $valid=$false }
                                            if ($p.TryGetProperty('file_data',[ref]$part) -and $part.ValueKind -ne 'Null' -and !(Test-EncodedData $part.GetString() -Bare)) { $valid=$false }
                                            if ($p.TryGetProperty('file_url',[ref]$part) -and $part.ValueKind -ne 'Null' -and !(Test-ResultUrl $part.GetString())) { $valid=$false }
                                            foreach ($key in $keys) {
                                                if ($p.TryGetProperty($key,[ref]$part) -and $part.ValueKind -eq 'String' -and $part.GetString() -match $visible) { $found = $true }
                                            }
                                            if (!$found) { $valid = $false }
                                        }
                                    } else { $valid = $valid -and $element.GetString() -match $visible }
                                }
                            }
                        }
                    } catch { $valid = $false }
                    if (!$valid) { 'tool-unverified' } elseif ($failed) { 'tool-failed' } else { 'structured' }
                }
                else { 'structured' }
            if ($kind -ceq 'tool-unverified' -and $null -ne $Review -and $Review.Count -lt 12) {
                $field = if ($itemType.EndsWith('_output') -and $itemType -cnotin 'local_shell_call_output','tool_search_output' -and
                    (!$item.TryGetProperty('call_id',[ref]$element) -or $element.ValueKind -ne 'String')) { 'call_id' }
                    elseif ($itemType -ceq 'image_generation_call') { 'result' }
                    elseif ($itemType -ceq 'mcp_call' -and !$item.TryGetProperty('status',[ref]$element)) { 'status' }
                    else { 'payload' }
                $verifier = if ($field -ceq 'result') { 'node-image-decoder' } else { 'local-contract' }
                $Review.Add(@{ index=$position; type=$itemType; field=$field; verifier=$verifier })
            }
            if (!$outputKinds.Contains($kind)) { $outputKinds.Add($kind) }
        }
    }
    if ($hosted.Count -and $Status -ceq 'completed') { return 'output-agent-result-missing' }
    if ($Kinds) { $Kinds.Value = if ($outputKinds.Count) { $outputKinds.ToArray() } else { @('empty') } }
}

function Get-LocalResponseUsageIssue([System.Text.Json.JsonElement]$Root) {
    $usage = [System.Text.Json.JsonElement]::new()
    if (!$Root.TryGetProperty('usage', [ref]$usage) -or $usage.ValueKind -eq 'Null') { return }
    if ($usage.ValueKind -ne 'Object') { return 'usage-shape' }
    try { Assert-OpenAiJsonMembers $usage -Recursive }
    catch { return 'usage-duplicate-fields' }

    $counts = @{}
    $number = [System.Text.Json.JsonElement]::new()
    foreach ($field in 'input_tokens', 'output_tokens', 'total_tokens') {
        $value = 0L
        if (!$usage.TryGetProperty($field, [ref]$number) -or !(Test-OpenAiExactCount $number ([ref]$value))) { return 'token-count' }
        $counts[$field] = $value
    }
    if ($counts.total_tokens -ne ($counts.input_tokens + $counts.output_tokens)) { return 'token-total' }
    $inputDetails = [System.Text.Json.JsonElement]::new()
    $outputDetails = [System.Text.Json.JsonElement]::new()
    foreach ($detail in @(
        @{ Parent = 'input_tokens'; Fields = 'cached_tokens','cache_write_tokens','audio_tokens'; Value = $inputDetails },
        @{ Parent = 'output_tokens'; Fields = 'reasoning_tokens','audio_tokens','accepted_prediction_tokens','rejected_prediction_tokens'; Value = $outputDetails }
    )) {
        $element = $detail.Value
        if (!$usage.TryGetProperty(($detail.Parent + '_details'), [ref]$element)) { continue }
        if ($element.ValueKind -ne 'Object') { return 'usage-detail-shape' }
        foreach ($field in $detail.Fields) {
            if (!$element.TryGetProperty($field, [ref]$number)) { continue }
            $value = 0L
            if (!(Test-OpenAiExactCount $number ([ref]$value)) -or $value -gt $counts[$detail.Parent]) { return 'token-detail-count' }
            $counts[$field] = $value
        }
        if ($detail.Parent -eq 'input_tokens') { $inputDetails = $element }
    }
    if ($counts.ContainsKey('cached_tokens') -and $counts.ContainsKey('cache_write_tokens') -and
        ($counts.cached_tokens + $counts.cache_write_tokens -gt $counts.input_tokens)) { return 'cache-read-write-total' }
    $split = [System.Text.Json.JsonElement]::new()
    if ($inputDetails.ValueKind -eq 'Object' -and $inputDetails.TryGetProperty('cache_write_tokens_details', [ref]$split)) {
        if ($split.ValueKind -ne 'Object' -or !$counts.ContainsKey('cache_write_tokens')) { return 'cache-write-split' }
        $sum = 0L
        foreach ($field in 'ttl_30m_tokens','ttl_12h_tokens') {
            $value = 0L
            if (!$split.TryGetProperty($field, [ref]$number) -or !(Test-OpenAiExactCount $number ([ref]$value)) -or
                $value -gt $counts.cache_write_tokens) { return 'cache-write-split' }
            $sum += $value
        }
        if ($sum -ne $counts.cache_write_tokens) { return 'cache-write-split' }
    }
}

function Test-LocalApiList([System.Text.Json.JsonElement]$Root, [string]$ItemType, $PageReceipt = $null) {
    $value = [System.Text.Json.JsonElement]::new()
    if ($Root.TryGetProperty('object', [ref]$value)) {
        if ($value.ValueKind -ne 'String' -or $value.GetString() -cne 'list') { return $false }
    } elseif ($ItemType -ceq 'model') { return $false }
    if ($Root.TryGetProperty('has_more', [ref]$value) -and $value.ValueKind -notin 'True','False') { return $false }
    if (!$Root.TryGetProperty('data', [ref]$value) -or $value.ValueKind -ne 'Array') { return $false }
    $modelIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    if ($ItemType -ceq 'model') {
        $size = $value.GetArrayLength()
        if ($size -gt $(if ($ModelLimit) { $ModelLimit } else { 10000 })) { return $false }
        $prop = [Text.Json.JsonElement]::new()
        $hasMore = if ($Root.TryGetProperty('has_more',[ref]$prop)) { $prop.GetBoolean() } else { $null }
        $legacy = !$hasMore -and !$Root.TryGetProperty('first_id',[ref]$prop) -and !$Root.TryGetProperty('last_id',[ref]$prop)
        if (!$legacy -and ($null -eq $hasMore -or ($hasMore -and !$size))) { return $false }
        $order = if ($ModelOrder) { $ModelOrder } else { 'desc' }
        $priorId = $first = $null
        if ($ModelAfter) { $null = $modelIds.Add($ModelAfter) }
    }
    foreach ($item in $value.EnumerateArray()) {
        if ($item.ValueKind -ne 'Object') { return $false }
        Assert-OpenAiJsonMembers $item
        $field = [System.Text.Json.JsonElement]::new()
        if ($ItemType -ceq 'model') {
            $created = 0L
            if ($item.TryGetProperty('created',[ref]$field) -and ($field.ValueKind -ne 'Number' -or
                !$field.TryGetInt64([ref]$created) -or $created -lt 0 -or $created -gt 9007199254740991L)) { return $false }
            if ($item.TryGetProperty('owned_by',[ref]$field) -and ($field.ValueKind -ne 'String' -or
                [string]::IsNullOrWhiteSpace($field.GetString()))) { return $false }
        }
        if (!$item.TryGetProperty('object', [ref]$field) -or $field.ValueKind -ne 'String' -or
            $field.GetString() -cne $ItemType -or !$item.TryGetProperty('id', [ref]$field) -or
            $field.ValueKind -ne 'String' -or !$field.GetString().Length -or
            ($ItemType -ceq 'model' -and ($field.GetString() -cnotmatch '\A[A-Za-z0-9_][A-Za-z0-9_.:-]{0,255}\z' -or
                !$modelIds.Add($field.GetString()))) -or
            ($ItemType -ceq 'batch' -and $field.GetString() -cnotmatch '\A[A-Za-z0-9_-]{1,256}\z')) { return $false }
        if ($ItemType -ceq 'model') {
            $id = $field.GetString()
            if (!$legacy) {
                if (!$item.TryGetProperty('created',[ref]$field) -or !$item.TryGetProperty('owned_by',[ref]$field)) { return $false }
                if ($priorId) {
                    $delta = $created.CompareTo([long]$priorCreated)
                    if ($delta -eq 0) { $delta = [string]::CompareOrdinal($id,$priorId) }
                    if (($order -eq 'asc' -and $delta -lt 0) -or ($order -eq 'desc' -and $delta -gt 0)) { return $false }
                }
            }
            $first ??= $id
            $priorId = $id
            $priorCreated = $created
        }
    }
    if ($ItemType -ceq 'model') {
        if (!$legacy) {
            foreach ($key in 'first_id','last_id') {
                $expected = if ($key -eq 'first_id') { $first } else { $priorId }
                if (!$Root.TryGetProperty($key,[ref]$field) -or
                    ($size -and ($field.ValueKind -ne 'String' -or ![string]::Equals($field.GetString(),$expected,[StringComparison]::Ordinal))) -or
                    (!$size -and $field.ValueKind -ne 'Null')) { return $false }
            }
        }
        if ($null -ne $PageReceipt) {
            $state = if ($legacy) { 'legacy-unverified' } elseif ($hasMore) { 'partial' } elseif ($ModelAfter) { 'suffix' } else { 'complete' }
            $PageReceipt.pagination = [ordered]@{
                state=$state; complete=($state -eq 'complete'); order=$order; hasMore=$hasMore; count=$size
                firstId=$first; lastId=$priorId; nextPage=$(if ($hasMore) { $priorId }); availabilityVerified=$false
            }
        }
    }
    return $true
}

function Write-LocalApiResult {
    param([string]$Body, [System.Collections.IDictionary]$Receipt, [string]$ContentType, $Capture)
    $expectsJson = $Operation -in 'Models', 'Responses', 'RetrieveResponse', 'InputTokens' -or
        ($Operation -eq 'Batch' -and $BatchAction -ne 'File')
    if ($expectsJson) {
        $document = $null
        try {
            if ($Transport -eq 'Http' -and ($ContentType -notmatch '^application/(json|[a-z0-9.+-]+\+json)$')) {
                throw 'Unexpected media type.'
            }
            $document = [System.Text.Json.JsonDocument]::Parse($Body)
            $root = $document.RootElement
            $value = [System.Text.Json.JsonElement]::new()
            if ($root.ValueKind -ne 'Object') { throw 'Expected a JSON object.' }
            $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            foreach ($property in $root.EnumerateObject()) {
                if ($property.Name -iin 'object', 'id', 'status', 'data', 'has_more', 'input_tokens', 'output', 'completion_window',
                    'input_file_id', 'usage', 'error', 'incomplete_details', 'store', 'model', 'service_tier',
                    'previous_response_id','conversation' -and !$seen.Add($property.Name)) {
                    throw 'Ambiguous response fields.'
                }
            }
            $valid = switch ($Operation) {
                'Models' { Assert-OpenAiJsonMembers $root; Test-LocalApiList $root 'model' $Receipt }
                'InputTokens' {
                    $count = 0L
                    $root.TryGetProperty('object', [ref]$value) -and $value.ValueKind -eq 'String' -and
                        $value.GetString() -ceq 'response.input_tokens' -and
                        $root.TryGetProperty('input_tokens', [ref]$value) -and (Test-OpenAiExactCount $value ([ref]$count))
                }
                'Batch' {
                    if ($BatchAction -eq 'List') { Test-LocalApiList $root 'batch' }
                    else {
                        $root.TryGetProperty('object', [ref]$value) -and $value.ValueKind -eq 'String' -and $value.GetString() -ceq 'batch' -and
                            $root.TryGetProperty('id', [ref]$value) -and $value.ValueKind -eq 'String' -and $value.GetString() -cmatch '\Abatch_[A-Za-z0-9_-]{1,200}\z' -and
                            $root.TryGetProperty('status', [ref]$value) -and $value.ValueKind -eq 'String' -and $value.GetString() -cmatch '\A[a-z][a-z0-9_]{0,79}\z'
                    }
                }
                default {
                    $root.TryGetProperty('object', [ref]$value) -and
                        $value.ValueKind -eq 'String' -and $value.GetString() -ceq 'response' -and
                        $root.TryGetProperty('id', [ref]$value) -and $value.ValueKind -eq 'String' -and
                        $value.GetString() -cmatch '\Aresp_[A-Za-z0-9_-]{1,200}\z' -and
                        $root.TryGetProperty('status', [ref]$value) -and $value.ValueKind -eq 'String' -and
                        $value.GetString() -cmatch '\A[a-z][a-z0-9_]{0,79}\z'
                }
            }
            if ($Operation -notin 'Responses','RetrieveResponse' -and $root.TryGetProperty('error', [ref]$value) -and
                $value.ValueKind -ne 'Null') { throw 'Conflicting error in success envelope.' }
            if (!$valid) { throw 'Unexpected JSON shape.' }
            if ($Operation -eq 'RetrieveResponse' -and $root.GetProperty('id').GetString() -cne $ResponseId) {
                $Receipt.identityMismatch = $true
                throw 'The returned response ID does not match the requested response ID.'
            }
            if ($Operation -eq 'Batch' -and $BatchAction -in 'Get', 'Cancel' -and $root.GetProperty('id').GetString() -cne $BatchTarget) {
                $Receipt.identityMismatch = $true
                throw 'The returned batch ID does not match the requested batch ID.'
            }
            if ($Operation -in 'Responses', 'RetrieveResponse') {
                $Receipt.responseId = $root.GetProperty('id').GetString()
                if ($Operation -eq 'Responses') {
                    $actual = if ($root.TryGetProperty('service_tier', [ref]$value) -and $value.ValueKind -eq 'String' -and
                        $value.GetString() -cmatch '\A[A-Za-z0-9_-]{1,120}\z') { $value.GetString() }
                    if ($tier -or $actual -or $requestedWindow) {
                        if ($tier -cmatch '\A[A-Za-z0-9_-]{1,120}\z') { $Receipt.requestedServiceTier = $tier }
                        if ($actual) { $Receipt.reportedServiceTier = $actual }
                        if ($requestedWindow) { $Receipt.requestedWindow = $requestedWindow }
                        $equivalent = ($modelName -creplace '-\d{4}-\d\d-\d\d\z','') -cin
                            'gpt-4.1','gpt-4.1-mini','gpt-4o','gpt-4o-mini','gpt-5.1','gpt-5.2','gpt-5.4','gpt-5.4-mini',
                            'gpt-5.5','gpt-5.6-sol','gpt-5.6-terra','gpt-5.6-luna','gpt-6-astra','gpt-6-sol','gpt-6-luna',
                            'gpt-6.1-sol','gpt-6.1-terra','gpt-6.2-sol','gpt-6.2-astra','gpt-6.3-astra' -and
                            $tier -cin 'fast','priority' -and $actual -cin 'fast','priority'
                        $Receipt.tierVerification = if (!$actual) { 'not-reported' }
                            elseif ($requestedWindow -cin '2h','8h' -and $actual -cne 'default') { 'mismatch' }
                            elseif (!$tier -or $tier -ceq 'auto') { 'project-selected' }
                            elseif ($equivalent -or $tier -ceq $actual) { 'matched' } else { 'mismatch' }
                    }
                }
                Set-OpenAiResponseScope $Receipt $root $requestHistory $storeRequested $modelName ($Operation -eq 'Responses')
                if ($Receipt['historyIssue'] -or $Receipt['storeVerification'] -eq 'conflicting' -or
                    $Receipt['modelVerification'] -in 'different-identifier','invalid-report','not-reported') {
                    $Receipt.nextStep = 'review'
                }
                $responseStatus = $root.GetProperty('status').GetString()
                if ($responseStatus -cin 'completed','failed','in_progress','cancelled','queued','incomplete') {
                    $Receipt.responseStatus = $responseStatus
                } else {
                    $Receipt.responseStatusClassification = 'unknown'
                    $Receipt.resourceStatusClassification = 'unknown'
                    if ($responseStatus -cmatch '\A[A-Za-z0-9_.-]{1,120}\z') {
                        $Receipt.observedResponseStatus = $responseStatus
                    }
                }
                $kinds = $null
                $review = [Collections.Generic.List[object]]::new()
                $issue = Get-LocalResponseOutputIssue $root $responseStatus ([ref]$kinds) $review
                if ($issue) {
                    $Receipt.responseCompletion = 'review-required'
                    $Receipt.responseOutputIssue = $issue
                    throw 'The Response output is unverified.'
                }
                Set-OpenAiCacheEvidence $Receipt $root $requestHistory['cacheBaseline']
                $issue = Get-LocalResponseUsageIssue $root
                if ($issue) {
                    $Receipt.responseCompletion = 'review-required'
                    $Receipt.responseUsageIssue = $issue
                    throw 'The Response usage is unverified.'
                }
                if ($Receipt['historyIssue'] -or $Receipt['storeVerification'] -eq 'conflicting' -or
                    $Receipt['modelVerification'] -eq 'invalid-report') {
                    $Receipt.responseCompletion = 'review-required'
                    throw 'Conflicting Response settings or history.'
                }
                if ($Receipt['cacheIssue'] -and $responseStatus -ceq 'completed') {
                    $Receipt.nextStep = 'review'
                    $Receipt.responseCompletion = 'review-required'
                    throw 'Review cache evidence separately from response text.'
                }
                $Receipt.responseCompletion = $Receipt['responseStatus'] ?? 'unconfirmed'
                if ($responseStatus -ceq 'completed') {
                    $Receipt.responseOutputKinds = @($kinds)
                    if ($kinds -ccontains 'tool-unverified') {
                        $Receipt.outputReview = $review.ToArray()
                    }
                }
            } elseif ($Operation -eq 'Batch' -and $BatchAction -eq 'List') {
                foreach ($batch in $root.GetProperty('data').EnumerateArray()) {
                    $issue = Get-OpenAiBatchCountIssue $batch
                    if ($issue) { $Receipt.batchCountIssue = $issue; throw 'The Batch counts are unverified.' }
                }
            } elseif ($Operation -eq 'Batch') {
                $Receipt.batchId = $root.GetProperty('id').GetString()
                $batchStatus = $root.GetProperty('status').GetString()
                if ($BatchAction -eq 'Submit') { $Receipt.batchCreateState = 'id-observed' }
                if ($batchStatus -cnotin 'validating','failed','in_progress','finalizing','completed','expired','cancelling','cancelled') {
                    $Receipt.observedBatchStatus = $batchStatus
                    $Receipt.resourceStatusClassification = 'unknown'
                    throw 'The Batch status is unrecognized.'
                }
                $Receipt.batchStatus = $batchStatus
                $issue = Get-OpenAiBatchCountIssue $root
                if ($issue) { $Receipt.batchCountIssue = $issue; throw 'The Batch counts are unverified.' }
                if ($BatchAction -eq 'Cancel') {
                    $effect = switch -CaseSensitive ($batchStatus) {
                        'cancelled' { 'confirmed' }
                        'cancelling' { 'pending' }
                        { $_ -cin 'completed','failed','expired' } { 'ended-without-confirmed-effect' }
                        default { 'unconfirmed' }
                    }
                    $Receipt.actionEffect = @{ state = $effect }
                    if ($effect -cin 'ended-without-confirmed-effect','unconfirmed') {
                        throw 'The returned Batch status does not confirm that cancellation was accepted.'
                    }
                }
                if ($BatchAction -eq 'Submit' -and $BatchCompletionWindow -and
                    (!$root.TryGetProperty('completion_window', [ref]$value) -or $value.ValueKind -ne 'String' -or
                        $value.GetString() -cne $BatchCompletionWindow)) {
                    throw 'The returned Batch completion window differs from the requested value.'
                }
                if ($root.TryGetProperty('input_file_id', [ref]$value) -and $value.ValueKind -eq 'String' -and
                    $value.GetString() -cmatch '\Afile[-_][A-Za-z0-9_-]{1,200}\z') { $Receipt.inputFileId = $value.GetString() }
            }
        } catch {
            $Receipt.kind = 'protocol'
            if (($_.Exception.InnerException ?? $_.Exception) -is [System.Text.Json.JsonException]) { $Receipt.jsonMaxDepth = 64 }
            $Receipt.outcomeUnconfirmed = $uncertainOnFailure
            if ($Capture -and ($Transport -ne 'Http' -or $ContentType -match '^application/(json|[a-z0-9.+-]+\+json)$')) {
                Add-LocalApiRecoveryEvidence $Receipt (Get-LocalApiCapturedSources $Receipt $Capture -Http:($Transport -eq 'Http'))
            }
            $retainedBody = if ($Receipt['responseOutputIssue'] -or $Receipt['responseUsageIssue'] -or
                $Receipt['batchCountIssue'] -or $Receipt['actionEffect'] -or $Receipt['responseCompletion'] -eq 'review-required') { $Body }
            Stop-LocalApiCall "$Operation returned an invalid response body. Inspect the receipt before repeating a paid or state-changing request." $Receipt $retainedBody
        } finally {
            if ($null -ne $document) { $document.Dispose() }
        }
    }
    Write-LocalApiCheckpoint 'result' $Receipt
    if ($IncludeReceipt) {
        return [pscustomobject]@{ body = $Body; receipt = [pscustomobject]$Receipt }
    }
    return $Body
}

function Get-LocalApiFailureKind {
    param([Exception]$Exception)
    while ($null -ne $Exception) {
        if ($Exception.GetType().Name -eq 'OpenAiLocalOutputLimitException') { return 'output_limit' }
        if ($Exception -is [Text.DecoderFallbackException]) { return 'protocol' }
        if ($Exception -is [OperationCanceledException] -or $Exception -is [TimeoutException]) { return 'timeout' }
        if ($Exception -is [System.Security.Authentication.AuthenticationException]) { return 'tls' }
        if ($Exception -is [System.Net.Sockets.SocketException]) {
            if ($Exception.SocketErrorCode -in 'HostNotFound', 'TryAgain', 'NoData', 'NoRecovery') { return 'dns' }
            return 'connection'
        }
        $Exception = $Exception.InnerException
    }
    return 'transport'
}

$modelQuery = @()
if ($PSBoundParameters.ContainsKey('ModelAfter') -or $PSBoundParameters.ContainsKey('ModelOrder') -or $PSBoundParameters.ContainsKey('ModelLimit')) {
    if ($Operation -ne 'Models' -or $Transport -ne 'Http') {
        Stop-LocalApiSetup 'Model paging requires -Operation Models -Transport Http. CLI sorting is not cursor continuation.'
    }
    if ($ModelLimit) { $modelQuery += "limit=$ModelLimit" }
    if ($ModelOrder) { $modelQuery += "order=$ModelOrder" }
    if ($ModelAfter) { $modelQuery += 'after=' + [uri]::EscapeDataString($ModelAfter) }
}
$usesJson = $Operation -in 'Responses', 'InputTokens'
$background = $false
$storeRequested = $null
$tier = $null
$requestedWindow = $null
$modelName = $null
$requestHistory = @{}
if ($PSBoundParameters.ContainsKey('ExpectedCacheBaseline')) {
    if ($Operation -ne 'RetrieveResponse' -or $ExpectedCacheBaseline -cnotmatch '\Aresp_[A-Za-z0-9_-]{1,251}\z' -or
        $ExpectedCacheBaseline -ceq $ResponseId) { Stop-LocalApiSetup 'Pin a distinct baseline Response ID on retrieval.' }
    $requestHistory.cacheBaseline = $ExpectedCacheBaseline
}
if ($usesJson) {
    if ([string]::IsNullOrWhiteSpace($Json)) {
        Stop-LocalApiSetup "$Operation requires a JSON request object in -Json."
    }
    if ([Text.Encoding]::UTF8.GetByteCount($Json) -gt $MaxInputMiB * 1MB) {
        Stop-LocalApiSetup "$Operation input exceeds -MaxInputMiB ($MaxInputMiB)." 'input_limit'
    }
    try {
        $document = [System.Text.Json.JsonDocument]::Parse($Json)
    } catch {
        Stop-LocalApiSetup "$Operation request must be valid JSON within the parser maximum nesting depth of 64."
    }
    try {
        if ($document.RootElement.ValueKind -ne [System.Text.Json.JsonValueKind]::Object) {
            Stop-LocalApiSetup "$Operation request must be a JSON object."
        }
        $fields = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        $storeNull = $false
        foreach ($property in $document.RootElement.EnumerateObject()) {
            if ($property.Name -ceq 'stream_id') { Stop-LocalApiSetup 'stream_id is available only on a WebSocket response.create frame.' }
            if ($property.Name -in 'freeOnly','free_only') { Stop-LocalApiSetup 'Use funding offline. This transport cannot guarantee free-only execution.' }
            if (!$fields.Add($property.Name)) { Stop-LocalApiSetup "$Operation request contains a duplicate top-level JSON field." }
            if ($property.Name -ceq 'input' -and $property.Value.ValueKind -eq 'Array') {
                $type = [System.Text.Json.JsonElement]::new()
                foreach ($item in $property.Value.EnumerateArray()) {
                    if ($item.ValueKind -eq 'Object' -and $item.TryGetProperty('type', [ref]$type) -and
                        $type.ValueKind -eq 'String' -and $type.GetString() -ceq 'compaction') {
                        try { Assert-OpenAiJsonMembers $item }
                        catch { Stop-LocalApiSetup 'Ambiguous compaction input item.' }
                        if (!(Test-LocalCompactionContent $item)) {
                            Stop-LocalApiSetup 'A compaction input item requires nonempty encrypted_content.'
                        }
                    }
                }
            }
            if ($Operation -ne 'Responses') { continue }
            if ($property.Name -cin 'stream', 'background', 'store' -and $property.Value.ValueKind -notin 'True', 'False', 'Null') {
                Stop-LocalApiSetup "Responses field '$($property.Name)' must be a boolean or null."
            }
            if ($property.Name -ceq 'stream' -and $property.Value.ValueKind -eq 'True') {
                Stop-LocalApiSetup 'Responses streaming requires a streaming client. This helper returns buffered results.'
            }
            if ($property.Name -ceq 'background' -and $property.Value.ValueKind -eq 'True') { $background = $true }
            if ($property.Name -ceq 'store' -and $property.Value.ValueKind -eq 'Null') { $storeNull = $true }
            if ($property.Name -ceq 'store' -and $property.Value.ValueKind -in 'True','False') {
                $storeRequested = $property.Value.GetBoolean()
            }
        }
        $argsObject = $document.RootElement
        $nodeValue = [System.Text.Json.JsonElement]::new()
        if ($argsObject.TryGetProperty('prompt',[ref]$nodeValue) -and $nodeValue.ValueKind -ne 'Null') {
            Stop-LocalApiSetup 'Hosted prompt objects retired. Supply model, instructions and input.'
        }
        if ($argsObject.TryGetProperty('conversation',[ref]$nodeValue) -and $nodeValue.ValueKind -ne 'Null' -and
            $argsObject.TryGetProperty('previous_response_id',[ref]$nodeValue) -and $nodeValue.ValueKind -ne 'Null') {
            Stop-LocalApiSetup 'Use conversation or previous_response_id, not both.'
        }
        if ($Operation -eq 'Responses') {
            if ($argsObject.TryGetProperty('multi_agent',[ref]$nodeValue)) { Stop-LocalApiSetup 'Use responses.multiagent.create in the SDK launcher.' }
            if ($argsObject.TryGetProperty('input',[ref]$nodeValue) -and $nodeValue.ValueKind -eq 'Array') {
                $remaining=$nodeValue.GetArrayLength()
                foreach ($change in $nodeValue.EnumerateArray()) {
                    $remaining--
                    $kindValue=[System.Text.Json.JsonElement]::new()
                    if ($change.ValueKind -ne 'Object' -or !$change.TryGetProperty('type',[ref]$kindValue)) { continue }
                    if ($kindValue.ToString() -ceq 'compaction_trigger' -and $remaining) { Stop-LocalApiSetup 'Use a single final compaction_trigger.' }
                    if ($kindValue.ToString() -ceq 'additional_tools' -and
                        (!$change.TryGetProperty('role',[ref]$kindValue) -or $kindValue.ToString() -cne 'developer' -or
                         !$change.TryGetProperty('tools',[ref]$kindValue) -or $kindValue.ValueKind -ne 'Array' -or !$kindValue.GetArrayLength())) {
                        Stop-LocalApiSetup 'Use additional_tools with developer role and a nonempty tool list.'
                    }
                }
            }
            try {
                $requestHistory = Get-OpenAiResponseHistory $argsObject
                $requestHistory.cacheBaseline = Get-OpenAiCacheBaseline $argsObject
            }
            catch { Stop-LocalApiSetup 'Invalid or ambiguous response history.' }
            $modelName = if ($argsObject.TryGetProperty('model',[ref]$nodeValue)) { $nodeValue.ToString() }
            $astra63 = $modelName -cmatch '^gpt-6\.3-astra(?:-\d{4}-\d\d-\d\d)?$'
            $tier = if ($argsObject.TryGetProperty('service_tier',[ref]$nodeValue)) { $nodeValue.ToString() }
            if (($astra63 -and $tier -ceq 'ultrafast') -or ($modelName -cmatch '^gpt-6\.[23]-' -and $tier -ceq 'flex')) {
                Stop-LocalApiSetup 'Unsupported service tier for this model.'
            }
            $part = [System.Text.Json.JsonElement]::new()
            if ($argsObject.TryGetProperty('background_options',[ref]$part) -and $part.ValueKind -ne 'Null') {
                if (!$background -or $part.ValueKind -ne 'Object' -or
                    !$part.TryGetProperty('completion_window',[ref]$nodeValue) -or $nodeValue.ToString() -cnotin 'soonest','2h','8h' -or
                    ($nodeValue.ToString() -cne 'soonest' -and $tier -and $tier -cnotin 'auto','default')) {
                    Stop-LocalApiSetup 'A completion window requires compatible background processing with soonest, 2h or 8h.'
                }
                $requestedWindow = $nodeValue.ToString()
            }
            if ($argsObject.TryGetProperty('reasoning',[ref]$part) -and $part.ValueKind -ne 'Null') {
                if ($part.ValueKind -ne 'Object') { Stop-LocalApiSetup 'reasoning must be an object.' }
                $hasEffort = $part.TryGetProperty('effort',[ref]$nodeValue)
                if ($hasEffort -and $nodeValue.ValueKind -ne 'Null' -and $nodeValue.ToString() -cnotin 'low','medium','high','xhigh','max' -and
                    ($astra63 -or $nodeValue.ToString() -cnotin 'none','minimal')) { Stop-LocalApiSetup 'Unsupported reasoning effort.' }
                if ($astra63 -and $part.TryGetProperty('mode',[ref]$nodeValue) -and $nodeValue.ToString() -ceq 'pro') {
                    Stop-LocalApiSetup 'Unsupported Astra 6.3 reasoning mode.'
                }
                $exp = [System.Text.Json.JsonElement]::new()
                $persist = [System.Text.Json.JsonElement]::new()
                if ($part.TryGetProperty('experimental',[ref]$exp) -and $exp.ValueKind -eq 'Object' -and
                    $exp.TryGetProperty('persistent',[ref]$persist) -and $persist.ValueKind -ne 'Null') {
                    $clock = $false
                    if ($argsObject.TryGetProperty('tools',[ref]$part) -and $part.ValueKind -eq 'Array') {
                        foreach ($tool in $part.EnumerateArray()) {
                            if ($tool.ValueKind -eq 'Object' -and $tool.TryGetProperty('type',[ref]$nodeValue) -and $nodeValue.ToString() -ceq 'clock') { $clock=$true }
                        }
                    }
                    if (!$astra63 -or $hasEffort -or !$clock -or $persist.ValueKind -ne 'Object' -or
                        !$persist.TryGetProperty('deadline',[ref]$nodeValue) -or $nodeValue.ToString() -cne '24h') {
                        Stop-LocalApiSetup 'Persistent reasoning requires Astra 6.3, a clock, a 24h deadline and no effort.'
                    }
                }
            }
        }
        if ($Operation -eq 'Responses' -and !$background -and ($storeNull -or !$fields.Contains('store'))) {
            $storeRequested = $false
            if ($storeNull) {
                $objectNode = [System.Text.Json.Nodes.JsonNode]::Parse($Json)
                $objectNode['store'] = [System.Text.Json.Nodes.JsonNode]::Parse('false')
                $Json = $objectNode.ToJsonString()
            } else {
                $objectText = $document.RootElement.GetRawText()
                $separator = if ($fields.Count -gt 0) { ',' } else { '' }
                $Json = '{"store":false' + $separator + $objectText.Substring(1)
            }
            if ([Text.Encoding]::UTF8.GetByteCount($Json) -gt $MaxInputMiB * 1MB) {
                Stop-LocalApiSetup "$Operation normalized input exceeds -MaxInputMiB ($MaxInputMiB)." 'input_limit'
            }
        }
    } finally {
        $document.Dispose()
    }
} elseif ($PSBoundParameters.ContainsKey('Json')) {
    Stop-LocalApiSetup 'Only Responses and InputTokens accept -Json.'
}
if ($Operation -eq 'RetrieveResponse') {
    if ($ResponseId -cnotmatch '\Aresp_[A-Za-z0-9_-]{1,200}\z') {
        Stop-LocalApiSetup 'RetrieveResponse requires -ResponseId with a response ID.'
    }
} elseif ($PSBoundParameters.ContainsKey('ResponseId')) {
    Stop-LocalApiSetup '-ResponseId requires RetrieveResponse.'
}

if ($Operation -eq 'Security' -and !$SecurityArgs) {
    Stop-LocalApiSetup 'Security requires -SecurityArgs with a Codex Security command.'
}
if ($Operation -ne 'Security' -and $PSBoundParameters.ContainsKey('SecurityArgs')) {
    Stop-LocalApiSetup 'Only Security accepts -SecurityArgs.'
}
if ($PSBoundParameters.ContainsKey('Transport')) {
    if ($Transport -eq 'Wsl' -and $Operation -notin 'Security', 'SecurityLogin') {
        Stop-LocalApiSetup 'The WSL route is available for Codex Security.'
    }
    if ($Operation -eq 'Doctor' -or ($Transport -eq 'Http' -and $Operation -in 'Batch', 'Security', 'SecurityLogin')) {
        Stop-LocalApiSetup "$Operation does not support that transport. Omit -Transport or select a supported route."
    }
} elseif ($Operation -in 'Batch', 'Security', 'SecurityLogin') {
    $Transport = 'Cli'
}
if ($AllowCliManagedRetries -and ($Operation -notin 'Responses', 'InputTokens' -or $Transport -ne 'Cli')) {
    Stop-LocalApiSetup '-AllowCliManagedRetries applies only to Responses or InputTokens with -Transport Cli.'
}
if ($Operation -eq 'Responses' -and $Transport -eq 'Cli' -and !$AllowCliManagedRetries) {
    Stop-LocalApiSetup 'The native CLI can repeat a Responses POST after a transport failure. Use -Transport Http for a single attempt, or explicitly select -AllowCliManagedRetries if duplicate work is acceptable.'
}
$nativeInputCount = $Operation -eq 'InputTokens' -and $Transport -eq 'Cli'
if ($nativeInputCount -and !$AllowCliManagedRetries) {
    Stop-LocalApiSetup 'The native CLI may retry an input count. Use Http for a single attempt or explicitly select -AllowCliManagedRetries.'
}
if ($Operation -ne 'Batch' -and ($PSBoundParameters.ContainsKey('BatchAction') -or
    $PSBoundParameters.ContainsKey('BatchTarget') -or $PSBoundParameters.ContainsKey('BatchAfter'))) {
    Stop-LocalApiSetup 'Batch parameters require -Operation Batch.'
}
if ($PSBoundParameters.ContainsKey('BatchAfter') -and ($BatchAction -ne 'List' -or $BatchAfter -cnotmatch '\Abatch_[A-Za-z0-9_-]{1,200}\z')) {
    Stop-LocalApiSetup '-BatchAfter requires Batch List and a Batch ID cursor.'
}
if ($PSBoundParameters.ContainsKey('BatchCompletionWindow') -and
    ($Operation -ne 'Batch' -or $BatchAction -ne 'Submit' -or [string]::IsNullOrWhiteSpace($BatchCompletionWindow))) {
    Stop-LocalApiSetup '-BatchCompletionWindow requires Batch Submit and a nonempty completion window.'
}
if (!$PSBoundParameters.ContainsKey('TimeoutSeconds')) {
    $TimeoutSeconds = if ($Operation -eq 'Security') { 3600 } else { 600 }
}
if ($PSBoundParameters.ContainsKey('MaxInputMiB') -and !$usesJson -and !($Operation -eq 'Batch' -and $BatchAction -eq 'Submit')) {
    Stop-LocalApiSetup '-MaxInputMiB applies to Responses, InputTokens or Batch Submit.'
}

$canCheckpoint = $Operation -eq 'Responses' -or
    ($Operation -eq 'Batch' -and $BatchAction -in 'Submit', 'Cancel') -or
    ($Operation -eq 'Security' -and $SecurityArgs.Count -ge 1 -and $SecurityArgs[0] -ceq 'scan' -and
        ($SecurityArgs.Count -eq 1 -or $SecurityArgs[1] -cne 'import') -and
        '--dry-run' -cnotin $SecurityArgs -and '--help' -cnotin $SecurityArgs -and '-h' -cnotin $SecurityArgs)
if (($PSBoundParameters.ContainsKey('CheckpointPath') -and
    (!$canCheckpoint -or [string]::IsNullOrWhiteSpace($CheckpointPath) -or $PWD.Provider.Name -ne 'FileSystem')) -or
    ($CheckpointProject -and !$CheckpointPath)) {
    Stop-LocalApiSetup 'A new filesystem checkpoint path is supported for Responses, Batch Submit/Cancel or a native Security scan.'
}
if ($ClientRequestId -and $Operation -notin 'Models', 'Responses', 'RetrieveResponse', 'InputTokens', 'Batch') {
    Stop-LocalApiSetup 'This route cannot forward -ClientRequestId to OpenAI.'
}
if ($IncludeNativeDiagnostics -and (!$IncludeReceipt -or $Operation -ne 'Security')) {
    Stop-LocalApiSetup '-IncludeNativeDiagnostics requires native Security and -IncludeReceipt.'
}
if ($CheckReadiness -and $Operation -ne 'Doctor') {
    Stop-LocalApiSetup '-CheckReadiness requires Doctor.'
}
if (!$IsWindows) {
    if (!$IsLinux -and !$IsMacOS) { Stop-LocalApiSetup 'This helper supports Windows, Linux and macOS.' 'dependency' }
    if ($Transport -eq 'Wsl') {
        Stop-LocalApiSetup 'The local WSL transport requires Windows.' 'dependency'
    }
    if ($PSVersionTable.PSVersion -lt [version]'7.4') {
        Stop-LocalApiSetup 'This helper requires PowerShell 7.4 or later on Linux and macOS.' 'dependency'
    }
}

$apiBaseUrl = 'https://api.openai.com/v1'
$cli = $null
$usesCredential = $Operation -ne 'Security'
$needsWindowsCredential = $IsWindows -and $usesCredential
$usesOpenAiCli = $Operation -eq 'Batch' -or $nativeInputCount -or
    ($Transport -eq 'Cli' -and $Operation -in 'Models', 'Responses', 'RetrieveResponse')
$securityCommand = if ($Operation -eq 'Security') { $SecurityArgs[0] }
$attemptId = [Guid]::NewGuid().ToString('N')
$effectiveClientRequestId = if ($Operation -in 'Models', 'Responses', 'RetrieveResponse', 'InputTokens', 'Batch') {
    if ($ClientRequestId) { $ClientRequestId } else { $attemptId }
}
$openAiCli = $null
$nativeSecurity = $null
if ($IsWindows) {
    $nativeHome = $programs = $node = $securityRoot = $securityEntry = $wsl = $null
    if ($Operation -eq 'Doctor' -or $usesOpenAiCli -or ($Operation -in 'Security','SecurityLogin' -and $Transport -ne 'Wsl')) {
        $nativeHome = [Environment]::GetFolderPath('LocalApplicationData')
        if ([IO.Path]::IsPathFullyQualified($nativeHome)) {
            $programs = Join-Path $nativeHome 'Programs'
            $openAiCli = Join-Path $programs 'OpenAI-CLI/bin/openai.exe'
            $securityRoot = Join-Path $programs 'Codex-Security/node_modules/@openai/codex-security'
            $securityEntry = Join-Path $securityRoot 'bin/codex-security.mjs'
        } elseif ($Operation -ne 'Doctor') {
            Stop-LocalApiSetup 'LocalApplicationData is unavailable. Use a complete Windows profile for this CLI.' 'dependency'
        }
        $installedPrograms = [Environment]::GetFolderPath('ProgramFiles')
        if ([IO.Path]::IsPathFullyQualified($installedPrograms)) { $node = Join-Path $installedPrograms 'nodejs/node.exe' }
    }
    if ($Operation -eq 'Doctor' -or $Transport -eq 'Wsl') {
        $system = [Environment]::GetFolderPath('System')
        if ([IO.Path]::IsPathFullyQualified($system)) { $wsl = Join-Path $system 'wsl.exe' }
    }
} else {
    $nativeHome = $HOME
    if ($usesOpenAiCli -or $Operation -eq 'Doctor') { $openAiCli = Find-LegatusProgram 'openai' }
    if ($Operation -in 'Doctor', 'Security', 'SecurityLogin') { $nativeSecurity = Find-LegatusProgram 'codex-security' }
}
if ($Operation -eq 'Doctor') {
    $inventory = [ordered]@{
        powershell = $PSVersionTable.PSVersion.ToString()
        transportSource = Test-Path -LiteralPath (Join-Path $PSScriptRoot 'OpenAiLocalTransport.cs') -PathType Leaf
        agentsEntry = Test-Path -LiteralPath (Join-Path $PSScriptRoot 'openai-agents.ps1') -PathType Leaf
        cli = $openAiCli -and (Test-Path -LiteralPath $openAiCli -PathType Leaf)
        codexSecurity = if ($IsWindows) {
            $node -and $securityEntry -and (Test-Path -LiteralPath $node -PathType Leaf) -and (Test-Path -LiteralPath $securityEntry -PathType Leaf)
        } else { [bool]$nativeSecurity }
        wslExecutable = $IsWindows -and $wsl -and (Test-Path -LiteralPath $wsl -PathType Leaf)
        tokenizer = $IsWindows -and $programs -and (Test-Path -LiteralPath (Join-Path $programs 'OpenAI-Tiktoken/.venv/Scripts/python.exe') -PathType Leaf)
    }
    if ($IsWindows -and !$programs) { $inventory.profileWarning = 'LocalApplicationData unavailable. User-scoped CLI, security and tokenizer presence are unknown.' }
    if ($CheckReadiness) { $inventory.readiness = Test-LocalApiReadiness }
    return [pscustomobject]$inventory
}
if ($Operation -eq 'SecurityLogin') {
    $SecurityArgs = @('login', '--with-api-key')
}
if ($Operation -eq 'Batch') {
    $cli = $openAiCli
    switch ($BatchAction) {
        'Submit' {
            if ([string]::IsNullOrWhiteSpace($BatchTarget)) { Stop-LocalApiSetup 'Submit requires a local JSONL file in -BatchTarget.' }
            $file = Get-Item -LiteralPath $BatchTarget -ErrorAction SilentlyContinue
            if ($file -isnot [IO.FileInfo]) { Stop-LocalApiSetup 'Submit requires a local JSONL file.' }
            if ($file.Length -eq 0) { Stop-LocalApiSetup 'Batch Submit requires a nonempty JSONL file.' }
            $arguments = @('batches', 'submit', '--file', $file.FullName)
            if ($PSBoundParameters.ContainsKey('BatchCompletionWindow')) {
                $arguments += "--completion-window=$BatchCompletionWindow"
            }
        }
        'List' {
            if ($PSBoundParameters.ContainsKey('BatchTarget')) { Stop-LocalApiSetup 'List takes no batch target.' }
            $arguments = @('batches', 'list', '--limit', '20', '--max-items', '20')
            if ($BatchAfter) { $arguments += @('--after', $BatchAfter) }
        }
        { $_ -in 'Get', 'Cancel' } {
            if ($BatchTarget -cnotmatch '\Abatch_[A-Za-z0-9_-]{1,200}\z') { Stop-LocalApiSetup "$BatchAction requires a Batch ID in -BatchTarget." }
            $verb = if ($_ -eq 'Get') { 'retrieve' } else { 'cancel' }
            $arguments = @('batches', $verb, '--batch-id', $BatchTarget)
        }
        'File' {
            if ($BatchTarget -cnotmatch '\Afile[-_][A-Za-z0-9_-]{1,200}\z') { Stop-LocalApiSetup 'File requires a Batch output or error file ID in -BatchTarget.' }
            $arguments = @('files', 'content', '--file-id', $BatchTarget)
        }
        default { Stop-LocalApiSetup 'Batch requires -BatchAction Submit, List, Get, Cancel or File.' }
    }
} elseif ($Operation -in 'Security', 'SecurityLogin' -and $Transport -eq 'Wsl') {
    if (!$wsl) { Stop-LocalApiSetup 'Cannot resolve the Windows System directory for WSL.' 'dependency' }
    $cli = $wsl
    $cleanEnvironment = @('/usr/bin/env', '-u', 'OPENAI_API_KEY', '-u', 'OPENAI_ADMIN_KEY',
        '-u', 'OPENAI_WORKSPACE_AGENT_ACCESS_TOKEN', '-u', 'CODEX_API_KEY', '-u', 'NODE_OPTIONS', '-u', 'NODE_PATH')
    if ($Operation -eq 'SecurityLogin') {
        $cleanEnvironment += @('-u', 'CODEX_CLI_PATH', '-u', 'OPENAI_BASE_URL', '-u', 'CODEX_SECURITY_PROJECT_CONFIG')
    }
    $arguments = @('--distribution', 'Inquisitor-DevAiAye-Debian', '--user', 'node', '--cd', '/home/node', '--exec',
        '/usr/bin/timeout', '--kill-after=5s', "${TimeoutSeconds}s") + $cleanEnvironment +
        @('/home/node/.local/opt/codex-security/run-codex-security') + $SecurityArgs
} elseif ($Operation -in 'Security', 'SecurityLogin') {
    if ($IsWindows) {
        if (!$node) { Stop-LocalApiSetup 'Cannot resolve the Windows ProgramFiles directory for Node.' 'dependency' }
        $cli = $node
        if (!(Test-Path -LiteralPath $securityEntry -PathType Leaf)) {
            Stop-LocalApiSetup 'The user-scoped Codex Security installation is missing.' 'dependency'
        }
        $arguments = @($securityEntry) + $SecurityArgs
    } else {
        if (!$nativeSecurity) { Stop-LocalApiSetup 'The Codex Security executable was not found on PATH.' 'dependency' }
        $cli = $nativeSecurity
        $arguments = $SecurityArgs
    }
} elseif ($Transport -eq 'Cli') {
    $cli = $openAiCli
    $arguments = switch ($Operation) {
        'Models' { @('models', 'list') }
        'Responses' { @('responses', 'create', '--request-file', '-') }
        'RetrieveResponse' { @('responses', 'retrieve', '--response-id', $ResponseId) }
        'InputTokens' { @('responses', 'input-tokens', 'count', '--request-file', '-') }
    }
}
if ($usesOpenAiCli) {
    if (!$openAiCli) { Stop-LocalApiSetup 'The OpenAI CLI executable was not found on PATH.' 'dependency' }
    $arguments += @('--base-url', $apiBaseUrl, '--format', 'raw', '--format-error', 'json',
        '--header', "X-Client-Request-Id: $effectiveClientRequestId")
}
if ($cli -and !(Test-Path -LiteralPath $cli -PathType Leaf)) {
    Stop-LocalApiSetup 'The requested CLI runtime is missing.' 'dependency'
}

if (($needsWindowsCredential -and -not ('OpenAiWindowsCredentialV2' -as [type])) -or
    (-not ('OpenAiLocalTransportV7' -as [type]))) {
    $loadLock = [string]::Intern('OpenAiLocalApi.TypeLoad.V4')
    [Threading.Monitor]::Enter($loadLock)
    try {
        if ($needsWindowsCredential -and -not ('OpenAiWindowsCredentialV2' -as [type])) {
            Add-Type -LiteralPath (Join-Path $PSScriptRoot 'OpenAiLocalCredential.cs')
        }
        if (-not ('OpenAiLocalTransportV7' -as [type])) {
            Add-Type -LiteralPath (Join-Path $PSScriptRoot 'OpenAiLocalTransport.cs')
        }
    } catch {
        Stop-LocalApiSetup 'The local API runtime could not be loaded. Check PowerShell and the installed helper files.' 'dependency'
    } finally {
        [Threading.Monitor]::Exit($loadLock)
    }
}

if ($nativeInputCount) {
    $capability = Invoke-LocalApiReadinessProbe $cli @('help', '--all', 'responses', 'input-tokens', 'count') '(?m)^[ \t]*--request-file(?:=|[ \t]|\r?$)'
    if ($capability.status -ne 'passed') {
        Stop-LocalApiSetup "The native CLI input count could not verify --request-file support ($($capability.status)). Use Http or SDK counting." 'dependency'
    }
}

$key = $null
if ($needsWindowsCredential) {
    try {
        $key = [OpenAiWindowsCredentialV2]::Load()
    } catch {
        Stop-LocalApiSetup 'Windows Credential Manager could not read the saved OpenAI credential.' 'credential'
    }
    if (!$key -or ![regex]::IsMatch($key, '\Ask-[A-Za-z0-9_-]{16,}\z')) {
        Stop-LocalApiSetup 'A usable OpenAI API pro Codex generic text credential was not found in Windows Credential Manager.' 'credential'
    }
} elseif ($usesCredential) {
    $key = $env:OPENAI_API_KEY
    if (!$key -or ![regex]::IsMatch($key, '\Ask-[A-Za-z0-9_-]{16,}\z')) {
        Stop-LocalApiSetup 'Set a usable OPENAI_API_KEY in the launching process environment.' 'credential'
    }
}

[byte[]]$payload = $null
if ($usesJson) { $payload = [Text.Encoding]::UTF8.GetBytes($Json) }
if ($Operation -eq 'SecurityLogin') { $payload = [Text.Encoding]::UTF8.GetBytes($key + "`n") }
$outputLimit = $MaxOutputMiB * 1MB
$uncertainOnFailure = $canCheckpoint -or $Operation -in 'Security','SecurityLogin'

if ($cli) {
    $start = [Diagnostics.ProcessStartInfo]::new($cli)
    if ($PWD.Provider.Name -ne 'FileSystem') {
        Stop-LocalApiSetup 'Native commands require a filesystem working directory.'
    }
    $start.WorkingDirectory = $PWD.ProviderPath
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    $start.StandardErrorEncoding = [Text.Encoding]::UTF8
    foreach ($argument in $arguments) {
        $start.ArgumentList.Add($argument)
    }
    Clear-OpenAiChildEnvironment $start -CredentialProcess:$usesCredential
    if ($usesOpenAiCli -and $usesJson) { $start.Environment['OPENAI_UNTRUSTED_STDIN'] = 'true' }
    if ($usesOpenAiCli) {
        $start.Environment['OPENAI_CLI_NO_AUTO_UPDATE'] = '1'
        $start.Environment['OPENAI_CLI_NO_UPDATE_CHECK'] = '1'
        [void]$start.Environment.Remove('OPENAI_CLI_INPUT_MODE')
    }
    if ($Operation -in 'Security', 'SecurityLogin') {
        foreach ($variable in 'NODE_OPTIONS', 'NODE_PATH', 'PYTHONPATH', 'PYTHONHOME', 'PYTHONSTARTUP', 'PYTHONUSERBASE') {
            [void]$start.Environment.Remove($variable)
        }
    }
    if ($usesCredential -and $Operation -ne 'SecurityLogin') { $start.Environment['OPENAI_API_KEY'] = $key }
    if ($Operation -in 'Security', 'SecurityLogin') {
        if ($Transport -eq 'Wsl') {
            $start.Environment['WSLENV'] = ''
        } elseif (!$start.Environment['CODEX_SECURITY_STATE_DIR']) {
            $start.Environment['CODEX_SECURITY_STATE_DIR'] = if ($IsWindows) {
                Join-Path $nativeHome 'OpenAI/Codex-Security-API'
            } else {
                Join-Path (Get-LegatusStateRoot) 'Codex-Security-API'
            }
        }
        if ($Operation -eq 'SecurityLogin') {
            foreach ($variable in 'CODEX_CLI_PATH', 'OPENAI_BASE_URL', 'CODEX_SECURITY_PROJECT_CONFIG') {
                [void]$start.Environment.Remove($variable)
            }
            if ($Transport -eq 'Cli') { $start.WorkingDirectory = $nativeHome }
        }
    }
    $process = $null
    $budget = $null
    $capture = [OpenAiLocalTransportV7+NativeCapture]::new()
    $batchSnapshot = $null
    $details = [ordered]@{ operation = $Operation; transport = $Transport }
    if ($Operation -eq 'Batch' -and $BatchAction -eq 'Submit') { $details.batchCreateState = 'unknown' }
    if ($usesOpenAiCli) { $details.clientRequestId = $effectiveClientRequestId }
    if ($Operation -eq 'Responses' -or $nativeInputCount) { $details.retryPolicy = 'cli_managed' }
    if ($nativeInputCount) { $details.requestInput = 'explicit_request_file_stdin' }
    try {
        if ($Operation -eq 'Batch' -and $BatchAction -eq 'Submit') {
            $limit = if ($PSBoundParameters.ContainsKey('MaxInputMiB')) { $MaxInputMiB * 1MB } else { [long]::MaxValue }
            $snapshot = New-LocalApiBatchSnapshot $file.FullName $limit
            $batchSnapshot = $snapshot.handle
            $reader = [IO.StreamReader]::new($batchSnapshot, [Text.UTF8Encoding]::new($false,$true), $false, 65536, $true)
            try {
                while ($null -ne ($line = $reader.ReadLine())) {
                    if ([string]::IsNullOrWhiteSpace($line)) { continue }
                    $doc = [System.Text.Json.JsonDocument]::Parse($line)
                    try {
                        foreach ($field in $doc.RootElement.EnumerateObject()) {
                            if ($field.Name -cne 'body') { continue }
                            foreach ($option in $field.Value.EnumerateObject()) {
                                if ($option.Name -cin 'stream_id','freeOnly','free_only') {
                                    Stop-LocalApiSetup 'Unsupported Batch body. Stream IDs are WebSocket-only and free-only is a local assessment.'
                                }
                            }
                        }
                    } finally { $doc.Dispose() }
                }
            } catch {
                if ($_.Exception.Data.Contains('OpenAiLocalApi')) { throw }
                Stop-LocalApiSetup 'Invalid UTF-8 or JSON object in Batch input.' 'input_read'
            } finally { $reader.Dispose(); $batchSnapshot.Position = 0 }
            $batchInputEvidence = $snapshot.evidence
            $details.sourceBytes = $batchInputEvidence.bytes
            $details.sourceSha256 = $batchInputEvidence.sha256
            $start.ArgumentList[3] = $batchSnapshot.Name
        }
        Start-LocalApiCheckpoint
        try { $process = [Diagnostics.Process]::Start($start) } catch {
            Stop-LocalApiSetup 'The requested local process could not start.' 'start'
        }
        [void]$start.Environment.Remove('OPENAI_API_KEY')
        Remove-Variable key
        $grace = if ($Transport -eq 'Wsl') { 8 } else { 0 }
        $budget = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds($TimeoutSeconds + $grace))
        try {
            $pending = [OpenAiLocalTransportV7]::ReadNativeAsync($process, $payload, $outputLimit, $budget.Token, $capture)
            $result = Read-LocalApiResult $pending $budget.Token
        } catch {
            $kind = Get-LocalApiFailureKind $_.Exception
            $details.kind = $kind
            $details.outcomeUnconfirmed = $uncertainOnFailure
            if ($Operation -in 'Security', 'SecurityLogin') { $details.checkNativeState = $true }
            $budget.Cancel()
            try { if (!$process.HasExited) { $process.Kill($true); [void]$process.WaitForExit(1500) } } catch {}
            $io = $capture.IoCompletion
            if ($io -and !$io.IsCompleted) {
                try { [void]$io.Wait(750) } catch [AggregateException] {}
            }
            Add-LocalApiRecoveryEvidence $details (Get-LocalApiCapturedSources $details $capture)
            $message = "$Operation failed while waiting for the local CLI ($kind)."
            if ($details['outcomeUnconfirmed']) { $message += ' Reconcile the remote outcome before repeating the request.' }
            Stop-LocalApiCall $message $details
        }
        if ($result.ExitCode -ne 0) {
            $toolName = if ($Operation -in 'Security', 'SecurityLogin') { 'Codex Security' } else { 'OpenAI CLI' }
            $details.kind = 'cli_exit'
            $details.exitCode = $result.ExitCode
            $details.outcomeUnconfirmed = $uncertainOnFailure
            if ($Operation -in 'Security', 'SecurityLogin') { $details.checkNativeState = $true }
            $sources = Get-LocalApiCapturedSources $details $capture
            if ($Transport -eq 'Wsl' -and $result.ExitCode -in 124, 137) {
                $details.checkNativeState = $true
                $details.kind = 'wsl_termination'
            }
            $message = "$toolName failed (exit $($result.ExitCode))."
            if ($usesOpenAiCli) {
                foreach ($source in $sources.Values) { Add-LocalApiErrorFields $details (ConvertFrom-LocalApiJson $source) }
                if ($details['kind'] -ne 'cli_exit') { $message += " Category: $($details['kind'])." }
            }
            if ($Operation -eq 'Security' -and $result.ExitCode -eq 1) {
                if ($securityCommand -ceq 'login' -and $SecurityArgs.Count -ge 2 -and $SecurityArgs[1] -ceq 'status') {
                    $loginStatus = ConvertFrom-LocalApiJson $sources['stdout']
                    if ($loginStatus -and $loginStatus['authenticated'] -is [bool] -and !$loginStatus['authenticated']) {
                        $details.kind = 'native_signed_out'
                        $details.checkNativeState = $false
                        Stop-LocalApiCall 'Codex Security reported that this native context is signed out.' $details $result.Output
                    }
                }
                $scan = if ($securityCommand -ceq 'scan') { Get-LocalApiScanEvidence $result.Output }
                if ($scan) { $details.scanId = $scan.id; $details.scanStatus = $scan.status }
                if ($scan.completed) {
                    $details.kind = 'completed_nonzero'
                    $details.checkNativeState = $false
                    $details.outcomeUnconfirmed = $false
                    Stop-LocalApiCall 'Codex Security returned a completed scan with exit 1. The JSON result is available on the exception.' $details $result.Output
                }
            }
            Add-LocalApiRecoveryEvidence $details $sources
            if ($details['outcomeUnconfirmed']) {
                $message += ' Reconcile the remote outcome before repeating the request.'
            }
            Stop-LocalApiCall $message $details
        }
        $details.exitCode = $result.ExitCode
        if ($Operation -eq 'Security' -and $securityCommand -ceq 'scan' -and ($IncludeReceipt -or $checkpointFile)) {
            $scan = Get-LocalApiScanEvidence $result.Output
            if ($scan) { $details.scanId = $scan.id; $details.scanStatus = $scan.status }
        }
        if ($IncludeNativeDiagnostics) {
            $snapshot = $capture.Snapshot($true)
            $details.nativeDiagnostic = $snapshot.Item1
            $details.diagnosticTruncated = $snapshot.Item2
        }
        if ($Operation -eq 'SecurityLogin') { return [pscustomobject]@{ status = 'native_login_completed'; transport = $Transport; exitCode = 0 } }
        return Write-LocalApiResult $result.Output $details -Capture $capture
    } finally {
        if ($null -ne $budget) {
            $budget.Cancel()
            $budget.Dispose()
        }
        [void]$start.Environment.Remove('OPENAI_API_KEY')
        Remove-Variable key -ErrorAction SilentlyContinue
        if ($null -ne $process) {
            try {
                if (!$process.HasExited) {
                    $process.Kill($true)
                    if (!$process.WaitForExit(1500)) { Write-Warning 'The local CLI exit is still unconfirmed.' }
                }
            } catch {
                if (!$process.HasExited) { Write-Warning 'The local CLI could not be stopped. Check its process state before retrying.' }
            } finally {
                if ($details.Contains('kind')) {
                    $details.localExitConfirmed = $process.HasExited
                    $details.nativeTreeExitConfirmed = $null
                    $io = if ($capture) { $capture.IoCompletion }
                    if ($io) {
                        try { [void]$io.Wait(750) } catch [AggregateException] {}
                        $details.localIoSettled = $io.IsCompleted
                    }
                    Write-LocalApiCheckpoint 'local_cleanup' $details
                }
                $process.Dispose()
            }
        }
        if ($batchSnapshot) {
            $batchSnapshot.Dispose()
            Remove-LocalApiBatchSnapshot $batchSnapshot.Name
        }
        Close-LocalApiCheckpoint
        if ($Operation -eq 'SecurityLogin' -and $null -ne $payload) { [Array]::Clear($payload, 0, $payload.Length) }
    }
}

$resource = switch ($Operation) {
    'Models' { if ($modelQuery.Count) { 'models?' + ($modelQuery -join '&') } else { 'models' } }
    'InputTokens' { 'responses/input_tokens' }
    'Responses' { 'responses' }
    'RetrieveResponse' { "responses/$ResponseId" }
}

$response = [OpenAiLocalTransportV7+HttpResult]::new()
$response.ClientRequestId = $effectiveClientRequestId
$details = [ordered]@{ operation = $Operation; transport = 'Http'; clientRequestId = $effectiveClientRequestId }
$pending = $null
try {
    Start-LocalApiCheckpoint
    $budget = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds($TimeoutSeconds))
    try {
        $pending = [OpenAiLocalTransportV7]::RequestAsync("$apiBaseUrl/$resource", $key, $payload, $outputLimit, $budget.Token, $response)
        Remove-Variable key
        $null = Read-LocalApiResult $pending $budget.Token
    } catch {
        $kind = Get-LocalApiFailureKind $_.Exception
        $budget.Cancel()
        if ($pending -and !$pending.IsCompleted) {
            try { [void]$pending.Wait(500) } catch [AggregateException] {}
        }
        $details.kind = $kind
        Add-LocalApiHttpFields $details $response
        $details.outcomeUnconfirmed = $uncertainOnFailure -and (!$details['status'] -or $details['status'] -in 408,409,425 -or
            $details['status'] -lt 400 -or $details['status'] -ge 500)
        if ($response.Status -ge 200 -and $response.Status -lt 300 -and $response.ContentType -match '^application/(json|[a-z0-9.+-]+\+json)$') {
            Add-LocalApiRecoveryEvidence $details (Get-LocalApiCapturedSources $details $response.BodyCapture -Http)
        }
        $message = "$Operation failed while calling api.openai.com ($kind)."
        if ($details['outcomeUnconfirmed']) { $message += ' Reconcile the outcome before repeating the request.' }
        Stop-LocalApiCall $message $details
    } finally {
        $budget.Cancel()
        if ($pending -and !$pending.IsCompleted) {
            try { [void]$pending.Wait(500) } catch [AggregateException] {}
        }
        $budget.Dispose()
        Remove-Variable key -ErrorAction SilentlyContinue
    }

    $status = $response.Status
    Add-LocalApiHttpFields $details $response
    if ($status -lt 200 -or $status -ge 300) {
        $details.kind = 'http_status'
        Add-LocalApiErrorFields $details (ConvertFrom-LocalApiJson $response.Output)
        $details.outcomeUnconfirmed = $uncertainOnFailure -and ($status -in 408,409,425 -or $status -ge 500)
        $message = "OpenAI API returned HTTP $status."
        if ($details['requestId']) {
            $message = "OpenAI API returned HTTP $status (request $($details['requestId']))."
        }
        if ($details.outcomeUnconfirmed) { $message += ' Reconcile the outcome before repeating the request.' }
        Stop-LocalApiCall $message $details
    }
    if ($response.HasContentRange -or $status -in 202,206 -or ($status -ne 200 -and (
        $Operation -in 'Models','RetrieveResponse','InputTokens' -or
        ($Operation -eq 'Batch' -and $BatchAction -in 'List','Get','File')))) {
        $details.kind = 'unexpected_http_representation'
        $details.outcomeUnconfirmed = $uncertainOnFailure
        Stop-LocalApiCall "Expected a complete HTTP 200 representation for this read. Received HTTP $status." $details
    }
    Write-LocalApiResult $response.Output $details $response.ContentType -Capture $response.BodyCapture
} finally {
    Close-LocalApiCheckpoint
}
