[CmdletBinding()]
param(
    [Parameter(Mandatory, Position=0)]
    [string]$Directory,
    [ValidateRange(1, 1000)]
    [int]$Limit = 100,
    [ValidateRange(1, 64)]
    [int]$MaxCheckpointMiB = 2,
    [switch]$Page,
    [ValidateRange(1, 1000)]
    [int]$ScanCandidates = 128,
    [string]$Cursor,
    [switch]$WithNext
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'OpenAiLocalJson.ps1')
. (Join-Path $PSScriptRoot 'OpenAiQueueEvidence.ps1')
$fileIdPattern = '\Afile[-_][A-Za-z0-9_-]{1,251}\z'

function Get-ReceiptField([System.Collections.IDictionary]$Row, [string[]]$Fields) {
    foreach ($field in $Fields) {
        $value = $Row[$field]
        if ($value -is [string] -and $value -cmatch '\A[A-Za-z0-9._-]{1,262}\z') { return $value }
    }
}

$journalBudget = 32MB
function Get-ObservationInstant($Value) {
    if ($Value -isnot [string] -or $Value -cnotmatch '\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.([0-9]{1,9}))?(?:Z|[+-][0-9]{2}:[0-9]{2})\z') { return }
    $remainder = [int]([string]$Matches[1]).PadRight(9,'0').Substring(7)
    $parsed = [datetimeoffset]::MinValue
    if ([datetimeoffset]::TryParse(($Value -replace '(\.\d{7})\d+', '$1'), [cultureinfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$parsed)) {
        return [decimal]$parsed.UtcTicks * 100 + $remainder
    }
}

function Test-EventJournalPrefix([IO.FileInfo]$Checkpoint, $Journal, $Claim, $Snapshot) {
    if ($Journal -isnot [System.Collections.IDictionary]) { return 'journal-unreported' }
    $name = $Journal['basename']
    $size = $Journal['prefixBytes']
    $digest = $Journal['sha256']
    if ($name -isnot [string] -or $name -in '.', '..' -or
        $name -match '[\\/:<>|"*?\x00-\x1f]' -or $digest -cnotmatch '\A[a-f0-9]{64}\z' -or
        ($size -isnot [int] -and $size -isnot [long]) -or $size -le 0) { return 'invalid-journal-reference' }
    if ($size -gt 8MB -or $size -gt $script:journalBudget) { return 'journal-verification-budget' }
    $script:journalBudget -= $size
    $journalPath = Join-Path $Checkpoint.DirectoryName $name
    try {
        $entry = Get-Item -LiteralPath $journalPath -Force -ErrorAction Stop
        if ($entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            return 'journal-unavailable'
        }
        $stream = [IO.File]::Open($journalPath, 'Open', 'Read', [IO.FileShare]::ReadWrite)
        try {
            if ($stream.Length -lt $size) { return 'journal-prefix-missing' }
            $bytes = [byte[]]::new($size)
            $read = 0
            while ($read -lt $size) {
                $n = $stream.Read($bytes, $read, ($size - $read))
                if (!$n) { return 'journal-prefix-missing' }
                $read += $n
            }
            $actual = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
            if ($actual -cne $digest) { return 'journal-prefix-changed' }
            if ($bytes[-1] -ne 10) { return 'journal-line-incomplete' }
            $id = $Snapshot['responseId']
            if (!$id) { $id=$Snapshot['requestedId'] }
            if ($id -cnotmatch '\Aresp_[A-Za-z0-9_-]+\z' -or $Snapshot['state'] -ne 'recorded') { return 'journal-identity-unconfirmed' }
            $after = $Claim['startingAfter']
            $resumed = $Claim['origin'] -ceq 'requested-cursor'
            if ($resumed) {
                if (($after -isnot [int] -and $after -isnot [long]) -or $after -lt 0 -or $after -ge 9007199254740991) { return 'journal-origin-conflict' }
            } elseif ($null -ne $after) { return 'journal-origin-conflict' }
            $next = if ($resumed) { $after+1 } else { 0 }
            $first = $next
            $bound = $false
            $gap = $false
            $highest = -1
            $seenLines = @{}
            $lines = [Text.UTF8Encoding]::new($false,$true).GetString($bytes).Split([char]10)
            if ($lines.Count -gt 32769) { return 'journal-verification-budget' }
            for ($i=0; $i -lt $lines.Count-1; $i++) {
                $record=ConvertFrom-OpenAiJsonObject $lines[$i] 64
                $e=$record['event']
                $number=$e['sequence_number']
                if ($record['kind'] -cnotin 'event','stream-observation' -or $e['type'] -isnot [string] -or
                    ($number -isnot [int] -and $number -isnot [long]) -or $number -lt 0) { return 'journal-sequence-invalid' }
                if (!$i -and ($number -ne $first -or (!$resumed -and $e['type'] -cne 'response.created'))) { return 'journal-origin-conflict' }
                $resource=$e['response']
                $eventId=if ($resource -is [Collections.IDictionary]) { $resource['id'] }
                foreach ($claimId in $eventId,$e['response_id'],$record['responseId']) {
                    if ($null -ne $claimId) {
                        if ($claimId -isnot [string] -or $claimId -cne $id) { return 'journal-id-conflict' }
                        $bound=$true
                    }
                }
                if (!$i -and !$resumed -and !$eventId) { return 'journal-origin-conflict' }
                if ($resumed -and $null -ne $record['startingAfter'] -and $record['startingAfter'] -ne $after) { return 'journal-origin-conflict' }
                $key=[string]$number
                if ($seenLines.ContainsKey($key)) {
                    if ($seenLines[$key] -cne (ConvertTo-Json $e -Compress -Depth 75)) { return 'journal-duplicate-conflict' }
                    continue
                }
                $seenLines[$key]=ConvertTo-Json $e -Compress -Depth 75
                if ($number -gt $highest) { $highest=$number }
                if ($number -ne $next -or $record['kind'] -cne 'event') { $gap=$true }
                if (!$gap) { $next++ }
            }
            if (!$bound) { return 'journal-identity-unconfirmed' }
            if ($next-1 -ne $Claim['lastDurableContiguousSequence'] -or $highest -ne $Claim['lastObservedSequence'] -or
                $first -ne $Claim['firstObservedSequence'] -or $next-1 -ne $Claim['lastDeliveredContiguousSequence']) { return 'journal-sequence-conflict' }
            return 'verified-prefix'
        } finally { $stream.Dispose() }
    } catch { return 'journal-unavailable' }
}

function Read-Checkpoint([IO.FileInfo]$File) {
    $previousInstant=$null
    $pendingJournal = $null
    $snapshot = [ordered]@{ checkpoint = $File.FullName; lastWriteUtc = $File.LastWriteTimeUtc.ToString('o') }
    try {
        $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
        $stream = [IO.File]::Open($File.FullName, 'Open', 'Read', $share)
        try {
            $length = $stream.Length
            if ($length -gt ($MaxCheckpointMiB * 1MB)) {
                $snapshot.state = 'checkpoint_too_large'
                $snapshot.bytes = $length
                return [pscustomobject]$snapshot
            }
            $bytes = [byte[]]::new([int]$length)
            $offset = 0
            while ($offset -lt $bytes.Length) {
                $read = $stream.Read($bytes, $offset, $bytes.Length - $offset)
                if (!$read) { break }
                $offset += $read
            }
        } finally { $stream.Dispose() }
        $lastLf = if ($offset) { [Array]::LastIndexOf($bytes, [byte]10, $offset - 1) } else { -1 }
        $encoding = [Text.UTF8Encoding]::new($false, $true)
        $invalid = 0
        try {
            $text = $encoding.GetString($bytes, 0, $lastLf + 1).TrimStart([char]0xfeff)
            # A foreign log seldom uses these keys. Preserve JSON escape spellings
            # by taking the normal parser path if it could contain an escaped key.
            if ($File.Extension -ine '.jsonl' -and !$text.Contains('"action"') -and !$text.Contains('"operation"') -and
                !$text.Contains('\u')) { return [pscustomobject]@{ state = 'no_checkpoint_records' } }
            $lines = $text.Split([char]10)
        } catch [Text.DecoderFallbackException] {
            $lines = @(for ($start = 0; $start -lt $lastLf; $start = $lf + 1) {
                $lf = [Array]::IndexOf($bytes, [byte]10, $start, $lastLf - $start + 1)
                try { $encoding.GetString($bytes, $start, $lf - $start).TrimStart([char]0xfeff) }
                catch [Text.DecoderFallbackException] { $invalid++ }
            })
        }
        $seen = $false
        $unrecognized = 0
        $attempts = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        $operations = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        $storeClaims = [Collections.Generic.HashSet[bool]]::new()
        $identityClaims = @{}
        $inconsistent = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($field in 'responseId','batchId','sessionId','fileId','observedFileId','scanId','inputFileId','containerId',
            'uploadId','workspaceTriggerId','workspaceRunId','workspaceAgentId','workspaceCreatedAt','workspaceConversationSha256','liveSessionId','originalResponseId','continuationResponseId','steerId',
            'automationId','outputFileId','errorFileId','projectHint','requestedModel','requestedEffort','reportedModel','reportedEffort','idempotencyKey','storeObserved') {
            $identityClaims[$field] = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        }
        foreach ($line in $lines) {
            if ([string]::IsNullOrWhiteSpace($line)) { continue }
            try { $row = ConvertFrom-OpenAiJsonObject $line -PreserveStrings @('at','utc') }
            catch { $invalid++; continue }
            if ($row -isnot [System.Collections.IDictionary]) { continue }
            $operation = Get-ReceiptField $row @('action', 'operation')
            $phase = Get-ReceiptField $row @('phase', 'state')
            $attempt = Get-ReceiptField $row @('attemptId', 'clientRequestId')
            if (!$operation -or !$phase -or !$attempt -or $operation -notmatch '^(?:(?:Responses|RetrieveResponse|Batch|Security)$|(?:responses|batches|sessions|files|audio|images|vectorstores|decisions|conversations|skills|agents|environments|automations|vaults|embeddings|moderations|containers|uploads|provenance|live|realtime|workspace|models|admin)\.)') {
                $unrecognized++
                continue
            }
            $operation = switch ($operation) {
                'Responses' { 'Responses' }
                'RetrieveResponse' { 'RetrieveResponse' }
                'Batch' { 'Batch' }
                'Security' { 'Security' }
                default { $operation.ToLowerInvariant() }
            }
            foreach ($pair in @(@('operation','action'),@('phase','state'))) {
                if ($row[$pair[0]] -and $row[$pair[1]] -and $row[$pair[0]] -ine $row[$pair[1]]) {
                    [void]$inconsistent.Add($pair[0])
                }
            }
            if ($row['storeObserved'] -is [bool]) {
                [void]$identityClaims.storeObserved.Add($row['storeObserved'].ToString())
                $snapshot.storeObserved=$row['storeObserved']
            }
            if ($row['storeRequested'] -is [bool] -and $row['storeObserved'] -is [bool]) {
                $computed = if ($row['storeRequested'] -eq $row['storeObserved']) { 'matching' } else { 'conflicting' }
                foreach ($claim in 'storageVerification','storeVerification') {
                    if ($row[$claim] -and $row[$claim] -cne $computed) { [void]$inconsistent.Add('storageVerification') }
                }
            }
            $states = @('resourceStatus','responseStatus','batchStatus','scanStatus' |
                ForEach-Object { if ($row[$_]) { $row[$_] } } | Sort-Object -Unique -CaseSensitive)
            foreach ($observed in $row['outcome'],$row['observedResponseOutcome']) {
                if ($observed -is [string] -and $observed -cmatch '^response\.(completed|cancelled|incomplete|failed)$') {
                    if (($states.Count -and $states[0] -cne $Matches[1]) -or ($row['responseCompletion'] -and $row['responseCompletion'] -cne $Matches[1])) {
                        [void]$inconsistent.Add('remoteStatus')
                    }
                }
            }
            if ($states.Count) {
                if ($snapshot['remoteStatus'] -cin 'completed','failed','cancelled','expired','incomplete' -and
                    $states[0] -cne $snapshot['remoteStatus']) { [void]$inconsistent.Add('remoteStatus') }
                foreach ($old in 'responseCompletion','responseOutputKinds','responseOutputVerification','responseUsageVerification') {
                    if ($snapshot['remoteStatus'] -cne $states[0]) { $snapshot.Remove($old) }
                }
            }
            if ($states.Count -gt 1) { [void]$inconsistent.Add('remoteStatus') }
            $terminal = @('completed','failed','cancelled','incomplete','expired')
            $completion = $row['responseCompletion']
            $currentState = if ($states.Count) { $states[0] } else { $snapshot['remoteStatus'] }
            if ($completion -and $currentState -and $currentState -cne $completion -and
                ($completion -cin $terminal -or ($currentState -cin $terminal -and $completion -cin 'in_progress','queued','pending','running'))) {
                [void]$inconsistent.Add('responseCompletion')
            }
            if ($currentState -cin $terminal -and $completion -and $snapshot['responseCompletion'] -and
                $snapshot['responseCompletion'] -cne $completion) { [void]$inconsistent.Add('responseCompletion') }
            $seen = $true
            $snapshot.operation = $operation
            [void]$attempts.Add($attempt)
            [void]$operations.Add($operation)
            if ($phase -eq 'local_cleanup' -and $row['version'] -eq 2 -and $row['operation']) {
                foreach ($field in 'localExitConfirmed','localIoSettled') {
                    if ($row[$field] -is [bool]) { $snapshot[$field] = $row[$field] }
                }
                continue
            }
            $snapshot.phase = $phase
            foreach ($set in @(
                @('responseId', 'responseId'), @('sessionId', 'sessionId'), @('batchId', 'batchId'),
                @('scanId', 'scanId'), @('inputFileId', 'inputFileId'), @('outputFileId', 'outputFileId'),
                @('errorFileId', 'errorFileId'),
                @('remoteStatus', 'resourceStatus', 'responseStatus', 'batchStatus', 'scanStatus'),
                @('observedResourceStatus', 'observedResourceStatus', 'observedBatchStatus', 'observedResponseStatus'),
                @('resourceStatusClassification', 'resourceStatusClassification'),
                @('projectHint', 'projectHint'), @('clientRequestId', 'clientRequestId'), @('requestId', 'requestId'),
                @('turnId', 'turnId'), @('outcome', 'outcome'), @('end', 'end'),
                @('observedResponseOutcome', 'observedResponseOutcome'), @('responseCompletion', 'responseCompletion'),
                @('artifactVerification', 'artifactVerification'),
                @('containerId', 'containerId'), @('containerFileId', 'containerFileId'),
                @('uploadId', 'uploadId'), @('partId', 'partId'), @('fileId', 'fileId'),
                @('fileStatus', 'fileStatus'), @('uploadClockWarning','uploadClockWarning'),
                @('fileClockWarning','fileClockWarning'), @('fileStatusNotice','fileStatusNotice'),
                @('localSourceSha256', 'sourceSha256'),
                @('workspaceTriggerId', 'workspaceTriggerId'), @('workspaceRunId', 'workspaceRunId'),
                @('workspaceStatusIssue', 'workspaceStatusIssue'), @('workspaceErrorCode', 'workspaceErrorCode'),
                @('conversationLinkVerification', 'conversationLinkVerification'),
                @('workspaceTimeVerification','workspaceTimeVerification'), @('workspaceAgentVerification','workspaceAgentVerification'),
                @('workspaceContextIssue','workspaceContextIssue'), @('workspaceAnswer','workspaceAnswer'),
                @('workspaceAgentId','workspaceAgentId'), @('workspaceCreatedAt','workspaceCreatedAt'),
                @('workspaceConversationSha256','workspaceConversationSha256'),
                @('modelVerification','modelVerification'), @('historyVerification','historyVerification'),
                @('historyIssue','historyIssue'), @('previousResponseRequested','previousResponseRequested'),
                @('previousResponseObserved','previousResponseObserved'), @('conversationRequested','conversationRequested'),
                @('conversationObserved','conversationObserved'),
                @('idempotencyKey', 'idempotencyKey'), @('liveSessionId', 'liveSessionId'),
                @('liveCloseReason', 'liveCloseReason', 'closeReason'),
                @('originalResponseId','originalResponseId'), @('continuationResponseId','continuationResponseId'),
                @('originalStatus','originalStatus'), @('continuationStatus','continuationStatus'),
                @('steerId','steerId'), @('steerDispatch','steerDispatch'), @('steerErrorCode','steerErrorCode'),
                @('providerErrorCode','providerErrorCode'), @('localCode','localCode'),
                @('pendingReason','pendingReason')
            )) {
                $value = Get-ReceiptField $row $set[1..($set.Length - 1)]
                if ($value) { $snapshot[$set[0]] = $value }
            }
            foreach ($facet in 'Output','Usage') {
                $verification = Get-OpenAiResponseVerification $row $facet
                if ($verification) {
                    $key = 'response' + $facet + 'Verification'
                    if ($currentState -cin $terminal -and $snapshot[$key] -and $snapshot[$key].state -cne $verification.state) {
                        [void]$inconsistent.Add($key)
                    }
                    $snapshot[$key] = $verification
                }
            }
            if ($row.Contains('responseOutputKinds')) {
                $known = @('text','structured','tool-call','refusal','empty','tool-unverified','tool-pending','tool-failed','approval-required')
                $kinds = $row['responseOutputKinds']
                $safeKinds = @($known | Where-Object { $kinds -ccontains $_ })
                if ($kinds -isnot [array] -or !$safeKinds.Count -or $safeKinds.Count -ne $kinds.Count) {
                    [void]$inconsistent.Add('responseOutputKinds')
                }
                $previous = $snapshot['responseOutputKinds']
                if ($currentState -cin $terminal -and $previous -and
                    (@($previous | Sort-Object) -join ',') -cne (@($safeKinds | Sort-Object) -join ',')) {
                    [void]$inconsistent.Add('responseOutputKinds')
                    $safeKinds = @($known | Where-Object { $previous -ccontains $_ -or $safeKinds -ccontains $_ })
                }
                if ($safeKinds.Count) { $snapshot.responseOutputKinds = $safeKinds }
            }
            if ($snapshot['responseOutputVerification'] -and $snapshot['responseOutputVerification'].state -ceq 'unverified') {
                $alerts = @($snapshot['responseOutputKinds'] | Where-Object { $_ -cin 'tool-failed','approval-required','tool-pending','tool-unverified' })
                if ($alerts.Count) { $snapshot.responseOutputKinds = $alerts } else { $snapshot.Remove('responseOutputKinds') }
            }
            foreach ($claim in 'storeVerification','storageVerification') {
                if ($row[$claim] -cin 'matching','conflicting','not-reported') {
                    if ($snapshot['storageVerification'] -cin 'matching','conflicting' -and $row[$claim] -cne 'not-reported' -and
                        $snapshot['storageVerification'] -cne $row[$claim]) { [void]$inconsistent.Add('storageVerification') }
                    if (!$snapshot['storageVerification'] -or $row[$claim] -cne 'not-reported') { $snapshot.storageVerification = $row[$claim] }
                }
            }
            $effect = $row['actionEffect']
            if ($effect -is [Collections.IDictionary]) { $effect = $effect['state'] }
            if ($effect -cin 'confirmed','pending','unconfirmed','ended-without-confirmed-effect') {
                $snapshot.actionEffect = @{ state = $effect }
            }
            if ($row['storeRequested'] -is [bool]) {
                [void]$storeClaims.Add($row['storeRequested'])
                $snapshot.storeRequested = $row['storeRequested']
            }
            $pendingCount = $row['pendingInputCount']
            if (($pendingCount -is [int] -or $pendingCount -is [long]) -and $pendingCount -ge 0) {
                $snapshot.pendingInputCount = $pendingCount
            }
            $daybreak = $row['daybreak']
            if ($daybreak -is [System.Collections.IDictionary]) {
                $evidence = [ordered]@{}
                foreach ($field in 'requestedProgram','observedProgram') {
                    if ($daybreak[$field] -cin 'standard','daybreak_blue','daybreak_red') { $evidence[$field] = $daybreak[$field] }
                }
                if ($daybreak['acceptanceState'] -cin 'not-attempted','unconfirmed','accepted','rejected') {
                    $evidence.acceptanceState = $daybreak['acceptanceState']
                }
                if ($daybreak['configurationState'] -cin 'unconfirmed','confirmed','mismatch','observed') {
                    $evidence.configurationState = $daybreak['configurationState']
                }
                foreach ($field in 'observationSource','jobRef','inputSha256','failureCategory') {
                    $value = Get-ReceiptField $daybreak @($field)
                    if ($value) { $evidence[$field] = $value }
                }
                $snapshot.daybreak = $evidence
            }
            if ($row['safetyOutcome'] -cin 'provider-cyber-policy','content-filter','content-refusal') {
                $snapshot.safetyOutcome = $row['safetyOutcome']
            }
            foreach ($field in 'requestedModel','requestedEffort','reportedModel','reportedEffort') {
                $value = if ($field.EndsWith('Model')) {
                    if ($row[$field] -is [string] -and $row[$field] -cmatch '\A[A-Za-z0-9_][A-Za-z0-9_.:-]{0,255}\z') { $row[$field] }
                } else { Get-ReceiptField $row @($field) }
                if ($value) { $snapshot[$field] = $value }
            }
            $observedId = Get-ReceiptField $row @('resourceId')
            $requestedId = Get-ReceiptField $row @('requestedId')
            if ($row['resourceStatusClassification'] -cin 'unknown','unverified') { $snapshot.Remove('remoteStatus') }
            elseif ($row['resourceStatus'] -or $row['batchStatus'] -or $row['responseStatus']) {
                $snapshot.Remove('observedResourceStatus')
                $snapshot.Remove('resourceStatusClassification')
            }
            if ($requestedId) { $snapshot.requestedId = $requestedId }
            $requestedIdentity = switch -CaseSensitive -Regex ($operation) {
                '^(?:RetrieveResponse|responses\.(?:multiagent\.)?(?:retrieve|cancel))$' { 'responseId' }
                '^batches\.(?:retrieve|wait|cancel)$' { 'batchId' }
                '^sessions\.(?:retrieve|update|delete|events\.(?:stream|create))$' { 'sessionId' }
                '^automations\.(?:retrieve|pause|resume)$' { 'automationId' }
                '^files\.(?:retrieve|content|delete)$' { 'fileId' }
            }
            if ($requestedId -and $requestedIdentity) { [void]$identityClaims[$requestedIdentity].Add($requestedId) }
            $mainRole = switch -CaseSensitive -Regex ($operation) {
                '^(?:Responses|RetrieveResponse|responses\.(?:multiagent\.)?(?:create|retrieve|cancel|pilot))$' { 'responseId' }
                '^(?:Batch|batches\.(?:create|retrieve|wait|cancel))$' { 'batchId' }
                '^sessions\.(?:create|retrieve|update|delete|events\.(?:stream|create))$' { 'sessionId' }
                '^files\.(?:create|retrieve|content|delete)$' { 'fileId' }
            }
            if ($mainRole) {
                foreach ($role in 'responseId','batchId','sessionId','automationId') {
                    if ($role -cne $mainRole -and $row[$role]) { [void]$inconsistent.Add($role) }
                }
                $prefix = @{ responseId='^resp_'; batchId='^batch_'; sessionId='^sess_'; fileId='^file[-_]' }[$mainRole]
                if (($observedId -and $observedId -cnotmatch $prefix) -or
                    ($requestedIdentity -and $requestedId -and $requestedId -cnotmatch $prefix)) {
                    [void]$inconsistent.Add($mainRole)
                }
            }
            if ($requestedIdentity -and $observedId) {
                [void]$identityClaims[$requestedIdentity].Add($observedId)
            }
            foreach ($claim in @(@('^resp_','responseId'),@('^batch_','batchId'),@('^sess_','sessionId'))) {
                if ($observedId -cmatch $claim[0]) {
                    [void]$identityClaims[$claim[1]].Add($observedId)
                    $snapshot[$claim[1]] = $observedId
                }
            }
            if ($requestedIdentity -ceq 'automationId' -and $observedId) { $snapshot.automationId = $observedId }
            if ($observedId -cmatch '^file[-_]') { $snapshot.fileId = $observedId }
            $isUploadCompletion = $operation -cin 'files.create','uploads.complete','uploads.transfer'
            if ($isUploadCompletion) {
                $observedFile = Get-ReceiptField $row @('observedFileId')
                if ($observedFile -cmatch $fileIdPattern) { $snapshot.observedFileId = $observedFile }
            }
            foreach ($field in $identityClaims.Keys) {
                if ($field -eq 'storeObserved') { continue }
                if ($field -eq 'fileId' -and $requestedIdentity -ne 'fileId' -and $operation -cne 'files.create' -and !$isUploadCompletion) { continue }
                if ($field -eq 'observedFileId' -and !$isUploadCompletion) { continue }
                if ($snapshot[$field]) { [void]$identityClaims[$field].Add($snapshot[$field]) }
                $explicit = Get-ReceiptField $row @($field)
                if ($explicit -and ($field -ne 'observedFileId' -or $explicit -cmatch $fileIdPattern)) {
                    [void]$identityClaims[$field].Add($explicit)
                }
            }
            $timestamp = if ($row['at']) { $row['at'] } else { $row['utc'] }
            if ($row['sourceBytes'] -is [long] -or $row['sourceBytes'] -is [int]) { $snapshot.localSourceBytes = $row['sourceBytes'] }
            if ($states.Count -or $phase -in 'response_received','accepted','response_observed','batch_observed','terminal_event','workspace_run_observed') {
                $instant=Get-ObservationInstant $timestamp
                if ($row.Contains('at') -and $row.Contains('utc') -and
                    ((Get-ObservationInstant $row['at']) -ne (Get-ObservationInstant $row['utc']))) {
                    [void]$inconsistent.Add('observationTime')
                }
                if ($null -ne $instant) {
                    if ($null -ne $previousInstant -and $instant -lt $previousInstant) { [void]$inconsistent.Add('observationTime') }
                    $previousInstant=$instant
                    $snapshot.lastObservation=$timestamp
                    if ($snapshot['observationTime'] -ne 'invalid') { $snapshot.observationTime='verified-format' }
                } else {
                    $snapshot.Remove('lastObservation')
                    $snapshot.observationTime='invalid'
                }
            }
            if ($row['headers'] -is [System.Collections.IDictionary]) {
                $requestId = Get-ReceiptField $row['headers'] @('x-request-id')
                if ($requestId) { $snapshot.requestId = $requestId }
            }
            $sequence = $row['sequenceNumber']
            if (($sequence -is [int] -or $sequence -is [long]) -and $sequence -ge 0) {
                $snapshot.sequenceNumber = $sequence
            }
            if ($row['reviewConfiguration'] -is [bool] -and $row['reviewConfiguration'] -and
                $row['agentConfiguration'] -is [Collections.IDictionary]) {
                $snapshot.configurationReview = $true
            }
            if ($row['sessionBudgetReview'] -is [Collections.IDictionary] -or
                ($row['sessionBudget'] -is [Collections.IDictionary] -and (
                    $row.sessionBudget['consumptionState'] -cin 'invalid','over-limit' -or
                    $row.sessionBudget['verification'] -cin 'mismatch','not-reported'))) {
                $snapshot.sessionBudgetReview = $true
            }
            foreach ($key in 'evaluation','schemaVerification','messageVerification','searchQueryVerification','toolEvidence') {
                if ($row[$key] -is [Collections.IDictionary]) {
                    $observation = Get-ReceiptField $row[$key] @('state')
                    if ($observation -cmatch '^[a-z][a-z_-]{0,48}$') { $snapshot[$key+'State'] = $observation }
                }
            }
            $integrity = $row['streamIntegrity']
            if ($integrity -is [System.Collections.IDictionary]) {
                $snapshot.streamIntegrity = Get-ReceiptField $integrity @('state')
                $snapshot.streamOrigin = Get-ReceiptField $integrity @('origin')
                $snapshot.Remove('lastDurableContiguousSequence')
                $snapshot.Remove('recordedDurableSequence')
                $snapshot.Remove('cursorVerification')
                $durable = $integrity['lastDurableContiguousSequence']
                if ($snapshot.streamOrigin -cin 'creation-observed','requested-cursor' -and
                    ($durable -is [int] -or $durable -is [long]) -and $durable -ge 0) {
                    $snapshot.recordedDurableSequence = $durable
                    $pendingJournal = $row['eventJournal']
                    $pendingClaim = $integrity
                }
            }
            foreach ($field in 'outcomeUnconfirmed','dispatch','apiCode','apiType','httpStatus','headers','errorObservedAt',
                'errorRecordedAt','headerMethod','headerScope','failureCategory','recoveryConflictFields','recoveryEvidence') {
                if ($snapshot.Contains($field)) { $snapshot.Remove($field) }
            }
            if ($row['outcomeUnconfirmed'] -is [bool]) { $snapshot.outcomeUnconfirmed = $row['outcomeUnconfirmed'] }
            if ($phase -eq 'error') {
                foreach ($aliases in @(@('dispatch'),@('apiCode','errorCode'),@('apiType','errorType'),
                    @('headerMethod','sourceMethod'),@('headerScope'),@('failureCategory'))) {
                    $value = Get-ReceiptField $row $aliases
                    if ($value) { $snapshot[$aliases[0]] = $value }
                }
                $status = $row['httpStatus'] ?? $row['status']
                if (($status -is [int] -or $status -is [long]) -and $status -ge 100 -and $status -le 599) { $snapshot.httpStatus = $status }
                if ($row['headers'] -is [System.Collections.IDictionary]) { $snapshot.headers = $row['headers'] }
                $errorTime = Get-OpenAiZonedTimestamp $row['headerObservedAt']
                if ($errorTime) { $snapshot.errorObservedAt = $errorTime }
                $snapshot.errorRecordedAt = Get-OpenAiZonedTimestamp $timestamp
                $knownFields = 'responseId','responseStatus','stage','input_file_id','batch_id'
                $conflictFields = @($row['recoveryConflictFields'] | Where-Object { $_ -cin $knownFields } | Select-Object -Unique)
                if ($conflictFields.Count) { $snapshot.recoveryConflictFields = $conflictFields }
                if ($row['recoveryEvidence'] -is [System.Collections.IDictionary]) {
                    $sources = @{}
                    foreach ($field in $knownFields) {
                        $values = @($row['recoveryEvidence'][$field] | Where-Object { $_ -cin 'http','stdout','stderr' } | Select-Object -Unique)
                        if ($values.Count) { $sources[$field] = $values }
                    }
                    if ($sources.Count) { $snapshot.recoveryEvidence = $sources }
                }
            }
        }
        if ($storeClaims.Count -eq 1 -and $identityClaims.storeObserved.Count -eq 1) {
            $matchesRequest = $storeClaims.Contains($snapshot.storeObserved)
            if (($matchesRequest -and $snapshot['storageVerification'] -eq 'conflicting') -or
                (!$matchesRequest -and $snapshot['storageVerification'] -eq 'matching')) { [void]$inconsistent.Add('storageVerification') }
            if (!$matchesRequest) { $snapshot.storageVerification='conflicting' }
        }
        $mixed = $attempts.Count -gt 1 -or $operations.Count -gt 1
        $conflicts = @($identityClaims.Keys | Where-Object { $identityClaims[$_].Count -gt 1 } | Sort-Object)
        if ($inconsistent.Count) { $conflicts = @($conflicts + @($inconsistent) | Sort-Object -Unique) }
        if ($identityClaims.fileId.Count -eq 1 -and $identityClaims.observedFileId.Count -eq 1 -and
            !$identityClaims.fileId.SetEquals($identityClaims.observedFileId)) {
            $conflicts = @($conflicts + @('fileId','observedFileId') | Sort-Object -Unique)
        }
        $storeConflict = !$mixed -and $storeClaims.Count -gt 1
        $conflict = $conflicts.Count -gt 0 -or $storeConflict
        if ($seen) { $invalid += $unrecognized }
        $snapshot.partialTail = $lastLf -ne ($offset - 1)
        $snapshot.recognizedCheckpoint = $seen
        $snapshot.state = if ($mixed) { 'mixed_attempts' }
            elseif ($conflict -and !@($conflicts | Where-Object { $_ -notin 'observationTime','remoteStatus','responseCompletion','responseOutputKinds','responseOutputVerification','responseUsageVerification','storageVerification','projectHint','requestedModel','requestedEffort','reportedModel','reportedEffort','idempotencyKey','storeObserved' }).Count) {
                'conflicting_recovery_evidence'
            }
            elseif ($conflict) { if ($conflicts.Count -eq 1 -and $conflicts[0] -eq 'responseId') {
                'conflicting_response_ids'
            } else { 'conflicting_resource_ids' } } elseif ($invalid) { 'invalid_checkpoint_lines' }
            elseif (!$seen) { if ($snapshot.partialTail) { 'partial_checkpoint' } else { 'no_checkpoint_records' } }
            else { 'recorded' }
        $snapshot.serverStateVerified = $false
        if ($invalid) { $snapshot.invalidLines = $invalid }
        $warnings = @($snapshot['responseOutputKinds'] | Where-Object { $_ -cin 'tool-failed','tool-pending','tool-unverified','approval-required' })
        if ($mixed -or $conflict -or $invalid) {
            foreach ($field in @($snapshot.Keys)) {
                if ($field -notin 'checkpoint', 'lastWriteUtc', 'state', 'serverStateVerified', 'partialTail', 'invalidLines', 'recognizedCheckpoint') {
                    $snapshot.Remove($field)
                }
            }
        }
        if (!$mixed -and $conflict -and $warnings.Count) { $snapshot.responseOutputKinds = $warnings }
        if ($storeConflict) {
            $conflicts = @($conflicts + 'storeRequested')
            $snapshot.observedStoreRequested = @($false, $true)
        }
        if ($conflict) { $snapshot.conflictFields = $conflicts }
        # Older final rows stored the provider event where the new format puts the client outcome.
        if ($snapshot['outcome'] -ceq 'response.completed') {
            $legacyVerdict = if ($snapshot['storageVerification'] -ceq 'conflicting') { 'response-storage-unverified' }
                elseif ($snapshot['responseOutputVerification'] -and $snapshot['responseOutputVerification'].state -ceq 'unverified') { 'response-output-unverified' }
                elseif ($snapshot['responseUsageVerification'] -and $snapshot['responseUsageVerification'].state -ceq 'unverified') { 'response-usage-unverified' }
            if ($legacyVerdict) {
                $snapshot.observedResponseOutcome = $snapshot.outcome
                $snapshot.outcome = $legacyVerdict
            }
        }
    } catch {
        return [pscustomobject]@{ checkpoint = $File.FullName; state = 'checkpoint_unreadable' }
    }
    if ($snapshot.Contains('recordedDurableSequence')) {
        $snapshot.cursorVerification = Test-EventJournalPrefix $File $pendingJournal $pendingClaim $snapshot
        if ($snapshot.cursorVerification -eq 'verified-prefix') {
            $snapshot.lastDurableContiguousSequence = $snapshot.recordedDurableSequence
        }
    }
    [pscustomobject]$snapshot
}

function Get-KnownJobId($Job, [string]$Field, [string]$Pattern, [string]$RequestedAction) {
    $observed = $Job.PSObject.Properties[$Field]
    if ($observed -and $observed.Value -cmatch $Pattern) { return $observed.Value }
    $requested = $Job.PSObject.Properties['requestedId']
    if ($RequestedAction -and $requested -and $Job.operation -cmatch $RequestedAction -and $requested.Value -cmatch $Pattern) {
        return $requested.Value
    }
}

$folder = Get-Item -LiteralPath $Directory
if (!$folder.PSIsContainer -or $folder.PSProvider.Name -ne 'FileSystem') { throw 'Select a local checkpoint directory.' }
# A page cursor belongs to one filesystem source and parsing contract.
# On Unix CreationTimeUtc can fall back to change time and advance on
# every insertion. Bind to the device and inode instead. Windows creation
# time stays stable when another entry is appended.
$scope = "jobs-v3`n$($folder.FullName)`n$MaxCheckpointMiB"
if ($IsWindows) {
    $scope += "`nwin:$($folder.CreationTimeUtc.Ticks)"
} elseif ($folder.PSObject.Properties['UnixStat'] -and $folder.UnixStat -and
          $folder.UnixStat.PSObject.Properties['DeviceId'] -and $folder.UnixStat.Inode) {
    $scope += "`nunix:$($folder.UnixStat.DeviceId):$($folder.UnixStat.Inode)"
} elseif ($Page) {
    throw 'Cannot identify the checkpoint directory for paging. Use a local filesystem with stable device and inode values.'
}
$binding = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($scope)))
function Stop-StaleJobPage([string]$Message) {
    $errorObject = [IO.InvalidDataException]::new($Message)
    $errorObject.Data['LegatusSourceChanged'] = $true
    throw $errorObject
}
$afterTicks = 0L
$afterName = ''
if ($Cursor) {
    if (!$Page -or $Cursor.Length -gt 2048) { throw 'Invalid job cursor.' }
    $decoded = [Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($Cursor))
    $cut = $decoded.IndexOf([char]10)
    if ($cut -le 0 -or ![long]::TryParse($decoded.Substring(0,$cut),[ref]$afterTicks)) { throw 'Invalid job cursor.' }
    $rest = $decoded.Substring($cut+1)
    if (!$rest.StartsWith("$binding`n",[StringComparison]::Ordinal)) { Stop-StaleJobPage 'Invalid job cursor. Restart pagination for this directory.' }
    $afterName = $rest.Substring($binding.Length+1)
    if (!$afterName -or $afterTicks -lt 0 -or $afterTicks -gt [datetime]::MaxValue.Ticks) { throw 'Invalid job cursor.' }
}
[IO.FileInfo[]]$files = @(Get-ChildItem -LiteralPath $folder.FullName -File -Force |
    Where-Object { !($_.Attributes -band [IO.FileAttributes]::ReparsePoint) })
if ($Cursor -and !($files | Where-Object { [string]::Equals($_.Name,$afterName,[StringComparison]::Ordinal) -and $_.LastWriteTimeUtc.Ticks -eq $afterTicks })) {
    Stop-StaleJobPage 'Invalid job cursor. The boundary changed. Restart pagination.'
}
[Array]::Sort($files,[Comparison[IO.FileInfo]]{
    param($left,$right)
    $order = $right.LastWriteTimeUtc.CompareTo($left.LastWriteTimeUtc)
    if ($order) { return $order }
    return [string]::CompareOrdinal($left.Name,$right.Name)
})
$returned = 0
$hasMore = $false
$scanLimited = $false
$scanned = 0
$scannedBytes = 0L
$clock = [Diagnostics.Stopwatch]::StartNew()
$jobs = @(foreach ($file in $files) {
    $ticks = $file.LastWriteTimeUtc.Ticks
    if ($Cursor -and ($ticks -gt $afterTicks -or ($ticks -eq $afterTicks -and [string]::CompareOrdinal($file.Name,$afterName) -le 0))) { continue }
    if ($Page -and $scanned -gt 0 -and
        ($scanned -ge $ScanCandidates -or $scannedBytes -ge 16MB -or $clock.ElapsedMilliseconds -ge 3500)) {
        $hasMore = $true
        $scanLimited = $true
        break
    }
    $scanned++
    $scannedBytes += [Math]::Min($file.Length, $MaxCheckpointMiB * 1MB)
    $job = Read-Checkpoint $file
    $recognized = $job.PSObject.Properties['recognizedCheckpoint']
    if ($job.state -eq 'no_checkpoint_records' -or ($file.Extension -ine '.jsonl' -and (!$recognized -or !$recognized.Value))) {
        $boundary = "$ticks`n$binding`n" + $file.Name
        continue
    }
    if ($returned -eq $Limit) { $hasMore = $true; break }
    if ($recognized) { $job.PSObject.Properties.Remove('recognizedCheckpoint') }
    $job
    $boundary = "$ticks`n$binding`n" + $file.Name
    if (++$returned -eq $Limit -and !$Page) { break }
})
if ($WithNext) {
    foreach ($job in $jobs) {
        $accepted = $null
        $remoteId = $null
        $operation = $null
        $parameters = $null
        $category = 'reconcile'
        $hint = 'Inspect the checkpoint and reconcile the server outcome before any resubmission.'
        if ($job.state -eq 'recorded' -and !($job.PSObject.Properties['recoveryConflictFields'] -and $job.recoveryConflictFields)) {
            $batch = Get-KnownJobId $job 'batchId' '\Abatch_[A-Za-z0-9_-]+\z' '\Abatches\.(?:retrieve|wait|cancel)\z'
            $response = Get-KnownJobId $job 'responseId' '\Aresp_[A-Za-z0-9_-]+\z' '\A(?:RetrieveResponse|responses\.(?:multiagent\.)?(?:retrieve|cancel))\z'
            $session = Get-KnownJobId $job 'sessionId' '\Asess_[A-Za-z0-9_-]+\z' '\Asessions\.(?:retrieve|events\.stream)\z'
            $file = Get-KnownJobId $job 'fileId' $fileIdPattern '\Afiles\.(?:retrieve|content)\z'
            $automation = Get-KnownJobId $job 'automationId' '\A[A-Za-z0-9_-]{1,262}\z' '\Aautomations\.(?:retrieve|pause|resume)\z'
            # IDs can be evidence for related objects. Only the original operation
            # determines which role is eligible as a recovery target.
            if ($job.operation -cnotmatch '^(?:Batch|batches\.(?:create|retrieve|wait|cancel))$') { $batch = $null }
            if ($job.operation -cnotmatch '^(?:Responses|RetrieveResponse|responses\.(?:multiagent\.)?(?:create|retrieve|cancel|steer|pilot))$') { $response = $null }
            if ($job.operation -cnotmatch '^sessions\.') { $session = $null }
            if ($job.operation -cnotmatch '^(?:files\.|uploads\.(?:complete|transfer)$)') { $file = $null }
            if ($job.operation -cnotmatch '^automations\.') { $automation = $null }
            if ($batch) {
                $remoteId = $batch
                $operation = 'batches.retrieve'
                $status = if ($job.PSObject.Properties['remoteStatus']) { $job.remoteStatus }
                $category = if ($status -in 'completed','failed','expired','cancelled') { 'collect_or_review' }
                    elseif ($status -in 'validating','in_progress','finalizing','cancelling') { 'check_pending' }
                    else { 'verify_remote' }
                $hint = 'Confirm current Batch status, then use batches.wait to collect output and error files.'
            } elseif ($response) {
                $accepted = $response
                $remoteId = $response
                if (($job.PSObject.Properties['storeRequested'] -and $job.storeRequested -eq $false) -or
                    ($job.PSObject.Properties['storeObserved'] -and $job.storeObserved -eq $false)) {
                    $category = 'review_response'
                    $hint = 'Storage was disabled according to the request or the server observation. Inspect the local result or event evidence and reconcile the outcome before any replay.'
                } else {
                    $operation = if ($job.operation -clike 'responses.multiagent.*') { 'responses.multiagent.retrieve' }
                        else { 'responses.retrieve' }
                    $hint = 'Try retrieval by response ID if the response was stored. A missing response alone does not establish non-execution.'
                }
            } elseif ($automation) {
                $remoteId = $automation
                $operation = 'automations.retrieve'
                $hint = 'Check the current status of the recorded automation.'
            } elseif ($job.operation -ceq 'responses.steer') {
                if ($job.PSObject.Properties['storeRequested'] -and $job.storeRequested) {
                    $remoteId = Get-KnownJobId $job 'continuationResponseId' '\Aresp_[A-Za-z0-9_-]+\z'
                    if (!$remoteId) { $remoteId = Get-KnownJobId $job 'originalResponseId' '\Aresp_[A-Za-z0-9_-]+\z' }
                }
                if ($remoteId) {
                    $operation = 'responses.retrieve'
                    $hint = 'Try retrieving the recorded stored response. Retrieval does not resend a steering update.'
                } else {
                    $hint = 'Inspect steering and response IDs. The original connection cannot be resumed. Do not automatically replay.'
                }
            } elseif ($session) {
                $accepted = $session
                $remoteId = $session
                $operation = 'sessions.retrieve'
                $hint = 'Verify the original session and check for required actions.'
                if ($job.PSObject.Properties['daybreak'] -and $job.PSObject.Properties['turnId']) {
                    $remoteId = $job.turnId
                    $operation = 'sessions.turns.retrieve'
                    $parameters = @{ session_id = $session }
                    $hint = 'Retrieve the recorded turn in the original session. Inspect the session separately for configuration evidence.'
                }
            } elseif ($job.operation -ceq 'sessions.create' -and $job.PSObject.Properties['daybreak'] -and $job.daybreak.jobRef) {
                $operation = 'sessions.list'
                $parameters = @{ metadata = @{ job_ref = $job.daybreak.jobRef } }
                $hint = 'Look for the original session in the same project using this job reference.'
            } elseif ($job.operation -cin 'workspace.trigger','workspace.status' -and
                $job.PSObject.Properties['workspaceTriggerId'] -and $job.PSObject.Properties['workspaceRunId'] -and
                $job.workspaceTriggerId -is [string] -and $job.workspaceTriggerId -cmatch '\Aagtch_[A-Za-z0-9_-]{1,240}\z' -and
                $job.workspaceRunId -is [string] -and $job.workspaceRunId -cmatch '\Aapirun_[A-Za-z0-9_-]{1,235}\z') {
                $accepted = $job.workspaceRunId
                $remoteId = $job.workspaceTriggerId
                $operation = 'workspace.status'
                $parameters = @{ run_id = $job.workspaceRunId }
                $pin = @{ trigger_id = $job.workspaceTriggerId; run_id = $job.workspaceRunId }
                if ($job.PSObject.Properties['workspaceAgentId'] -and $job.workspaceAgentId -cmatch '\Aagt_[\w-]{1,236}\z') {
                    $pin.agent_id = $job.workspaceAgentId
                }
                if ($job.PSObject.Properties['workspaceCreatedAt'] -and $job.workspaceCreatedAt -cmatch '\A[1-9]\d{0,11}\z') {
                    $pin.created_at = [long]$job.workspaceCreatedAt
                }
                if ($job.PSObject.Properties['workspaceConversationSha256'] -and $job.workspaceConversationSha256 -cmatch '\A[a-f0-9]{64}\z') {
                    $pin.conversation_sha256 = $job.workspaceConversationSha256
                }
                if ($pin.Count -gt 2) { $parameters.expected = $pin }
                $hint = 'Check the recorded run with its Workspace Agent identity. Status does not include the answer.'
            } elseif ($file) {
                $remoteId = $file
                $operation = 'files.retrieve'
                $hint = 'Verify File metadata and use files.content when this purpose allows download.'
            } elseif ($job.operation -cin 'files.create','uploads.complete','uploads.transfer') {
                $remoteId = Get-KnownJobId $job 'observedFileId' $fileIdPattern
                if ($remoteId) {
                    $operation = 'files.retrieve'
                    $hint = 'Check the observed File metadata against the original upload. Its identity and upload outcome are unconfirmed.'
                }
            }
        }
        $unverifiedResponse = @('responseOutputVerification','responseUsageVerification').Where({
            $field = $job.PSObject.Properties[$_]
            $field -and $field.Value.state -eq 'unverified'
        }).Count -gt 0
        $unverifiedResponse = $unverifiedResponse -or
            ($job.PSObject.Properties['responseOutputKinds'] -and @($job.responseOutputKinds | Where-Object { $_ -cin 'empty','refusal' }).Count -gt 0) -or
            ($job.PSObject.Properties['schemaVerificationState'] -and $job.schemaVerificationState -cne 'matches-checked-subset') -or
            ($job.PSObject.Properties['toolEvidenceState'] -and $job.toolEvidenceState -ceq 'review')
        $reviewTools = $job.PSObject.Properties['responseOutputKinds'] -and
            @($job.responseOutputKinds | Where-Object { $_ -cin 'approval-required','tool-failed','tool-pending','tool-unverified','tool-call' }).Count -gt 0
        $executionReview = $job.PSObject.Properties['operation'] -and $job.operation -cin 'Responses','responses.create','responses.multiagent.create','sessions.create' -and (
            ($job.PSObject.Properties['requestedModel'] -and
                (!$job.PSObject.Properties['reportedModel'] -or $job.reportedModel -cne $job.requestedModel)) -or
            ($job.PSObject.Properties['requestedEffort'] -and
                (!$job.PSObject.Properties['reportedEffort'] -or $job.reportedEffort -cne $job.requestedEffort)))
        if ($job.PSObject.Properties['storageVerification'] -and $job.storageVerification -eq 'conflicting') {
            $category = 'review_storage'
            $hint = 'Storage evidence conflicts with the original request. Inspect the same Response ID before considering any new work.'
        } elseif ($job.PSObject.Properties['historyIssue'] -or
            ($job.PSObject.Properties['historyVerification'] -and $job.historyVerification -eq 'conflicting')) {
            $category = 'review_history'
            $hint = 'Reconcile the parent or conversation of the original Response. Do not retry automatically.'
        } elseif ($reviewTools -and $job.state -ceq 'conflicting_recovery_evidence') {
            $category = 'reconcile'
            $hint = 'Conflicting checkpoint evidence includes unresolved tool observations. Reconcile the original attempt before any new request.'
        } elseif ($reviewTools) {
            $category = 'review_tools'
            $hint = 'Review approvals and tool outcomes on this response. Do not retry automatically.'
        } elseif ($operation -and $unverifiedResponse) {
            $category = 'review_response'
            $hint = 'Review the recorded output and usage checks. Retrieve the same stored Response if needed before considering any new request.'
        } elseif ($operation -and $job.PSObject.Properties['actionEffect'] -and
            $job.actionEffect.state -in 'unconfirmed','ended-without-confirmed-effect') {
            $category = 'review_action_effect'
            $hint = 'Check the recorded resource again if needed. The observed state did not confirm the requested effect.'
        }
        if ($operation -and $job.PSObject.Properties['sessionBudgetReview']) {
            $category = 'review_budget'
            $hint = 'Check the reported spending and limit before further paid work. A verdict cannot clear this warning.'
        } elseif ($operation -and $job.PSObject.Properties['configurationReview']) {
            $category = 'review_configuration'
            $hint = 'Check the session configuration against the original request before using this result.'
        } elseif ($operation -and $category -eq 'reconcile' -and $job.PSObject.Properties['evaluationState'] -and $job.evaluationState -cne 'pass') {
            $category = 'review_evaluation'
            $hint = 'Reconcile the current turn and its evaluation before using a result.'
        }
        if ($executionReview) { $job | Add-Member -NotePropertyName executionReview -NotePropertyValue $true }
        if ($executionReview -and (($operation -and $category -eq 'reconcile') -or
            ($remoteId -and !$operation -and $category -eq 'review_response' -and !$unverifiedResponse))) {
            $category = 'review_execution'
            $hint = 'Model or effort was different or unreported. Check the original ID and any model alias before relying on this result. Do not resubmit on that basis.'
            if (!$operation) {
                $accepted = $remoteId
                $hint += ' Storage was disabled. Use the local evidence.'
            }
        }
        if ($operation -and $category -eq 'reconcile') { $category = 'verify_remote' }
        if (!$accepted -and ($category -ceq 'review_response' -or
            $operation -cin 'responses.retrieve','responses.multiagent.retrieve','batches.retrieve') -and
            $remoteId -cmatch '\A(?:resp|batch)_[A-Za-z0-9_-]+\z') { $accepted = $remoteId }
        if ($accepted) { $job | Add-Member -NotePropertyName acceptedResourceId -NotePropertyValue $accepted }
        $job | Add-Member -NotePropertyName next -NotePropertyValue @{
            action = $operation; id = $remoteId; request = $parameters; hint = $hint
            category = $category; source = 'local_checkpoint'
        }
    }
}
if ($Page) {
    $next = if ($hasMore) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($boundary)) }
    $pageResult = @{ jobs=$jobs; hasMore=$hasMore; nextCursor=$next }
    if ($scanLimited) { $pageResult.scan = @{ state='budget-limited'; scannedCandidates=$scanned } }
    ConvertTo-Json -InputObject $pageResult -Depth 7
} else { ConvertTo-Json -InputObject $jobs -Depth 5 }
