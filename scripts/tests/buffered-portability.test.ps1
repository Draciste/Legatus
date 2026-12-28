#Requires -Version 7.2
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:completedChecks = [Collections.Generic.HashSet[string]]::new()
function Assert-Equal($Actual, $Expected, [string]$Message) {
    [void]$script:completedChecks.Add($Message)
    if ($Actual -is [array] -or $Expected -is [array] -or
        ($Expected -is [string] -and $Actual -isnot [string]) -or
        ($Expected -is [bool] -and $Actual -isnot [bool]) -or
        ($Expected -is [ValueType] -and $Actual -isnot [ValueType]) -or
        ($null -eq $Actual) -ne ($null -eq $Expected) -or $Actual -cne $Expected) { throw $Message }
}

function Assert-LocalApiFailure([scriptblock]$Run, [string]$Kind) {
    try { $null = & $Run } catch {
        Assert-Equal $_.Exception.Data['OpenAiLocalApi'].kind $Kind "Expected local API error $Kind."
        Assert-Equal $_.Exception.Data['OpenAiLocalApi'].outcomeUnconfirmed $false 'Setup failures must precede dispatch.'
        return
    }
    throw "Expected local API error $Kind."
}

$scripts = Split-Path -Parent $PSScriptRoot
$helper = Join-Path $scripts 'openai-api.ps1'
. (Join-Path $scripts 'OpenAiPlatform.ps1')
. (Join-Path $scripts 'OpenAiLocalJson.ps1')
& {
    # Exercise the installed parser with controlled bodies and no credential or network.
    $tokens = $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile($helper, [ref]$tokens, [ref]$errors)
    Assert-Equal $errors.Count 0 'The buffered launcher did not parse.'
    $definitions = $ast.FindAll({
        param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and
            $node.Name -in 'Test-LocalCompactionContent', 'Get-LocalResponseOutputIssue', 'Get-LocalResponseUsageIssue',
                'Test-LocalApiList', 'Write-LocalApiResult', 'Stop-LocalApiCall'
    }, $false)
    Assert-Equal $definitions.Count 6 'Missing result handling functions.'
    . ([scriptblock]::Create(($definitions | ForEach-Object { $_.Extent.Text }) -join [Environment]::NewLine))
    function Write-LocalApiCheckpoint {}
    $Transport = 'Http'
    $IncludeReceipt = $true
    $uncertainOnFailure = $true
    $Operation = 'Responses'
    $BatchAction = $null
    $tier = 'default'
    $storeRequested = $null
    $requestHistory = @{}
    $modelName = 'gpt-6.3-astra'
    $requestedWindow = '8h'
    $reported = '{"object":"response","id":"resp_fixture","status":"completed","output":[],"service_tier":"fast"}'
    Assert-Equal (Write-LocalApiResult $reported @{} 'application/json' $null).receipt.tierVerification 'mismatch' 'A different reported tier cannot justify the deferred rate'
    $requestedWindow = 'soonest'
    $tier = 'auto'
    Assert-Equal (Write-LocalApiResult $reported @{} 'application/json' $null).receipt.tierVerification 'project-selected' 'Soonest can use the project tier'
    $tier = 'priority'
    Assert-Equal (Write-LocalApiResult $reported @{} 'application/json' $null).receipt.tierVerification 'matched' 'Recognize supported Fast alias for Astra'
    $modelName = 'gpt-6.3-astra-test'
    Assert-Equal (Write-LocalApiResult $reported @{} 'application/json' $null).receipt.tierVerification 'mismatch' 'Do not assume Fast alias on a different model'
    $requestedWindow = $tier = $modelName = $null
    $known = '{"object":"response","id":"resp_fixture","status":"completed","output":[]}'
    $storeRequested = $false
    $modelName = 'gpt-6.2-sol'
    $goodScope = $known.Replace('[]','[],"model":"gpt-6.2-sol","store":false,"conversation":{"id":"conv_a"}')
    $requestHistory = @{}
    $unexpectedScope = $null
    try { $null = Write-LocalApiResult $goodScope @{} 'application/json' $null }
    catch { $unexpectedScope = $_.Exception.Data['OpenAiLocalApi'] }
    Assert-Equal $unexpectedScope.historyIssue 'conversation-not-requested' 'A new independent request unexpectedly used an existing conversation.'
    Assert-Equal $unexpectedScope.nextStep 'review' 'Review the response before reusing its output.'
    $requestHistory = @{conversation='conv_a'}
    $checkedScope = (Write-LocalApiResult $goodScope @{} 'application/json' $null).receipt
    Assert-Equal $checkedScope.historyVerification 'matching' 'String and object conversation IDs agree.'
    Assert-Equal $checkedScope.storeObserved $false 'The response confirmed disabled storage.'
    $alias = (Write-LocalApiResult ($goodScope.Replace('sol','sol-2026-01-02')) @{} 'application/json' $null).receipt
    Assert-Equal $alias.modelVerification 'different-identifier' 'Different model IDs must remain visible for alias review.'
    Assert-Equal $alias.nextStep 'review' 'A different model calls for review.'
    $missing = (Write-LocalApiResult $known @{} 'application/json' $null).receipt
    Assert-Equal $missing.storeVerification 'not-reported' 'Missing storage echo is not a contrary claim.'
    Assert-Equal $missing.historyVerification 'not-reported' 'Missing history echo is not a contrary claim.'
    foreach ($row in @(
        @($goodScope.Replace('false','true'),'storeVerification'),
        @($goodScope.Replace('conv_a','conv_b'),'historyVerification'),
        @($goodScope.Replace('{"id":"conv_a"}','null'),'historyVerification'),
        @($goodScope.Replace('{"id":"conv_a"}','["conv_a"]'),'historyVerification')
    )) {
        $failure = $null
        try { $null = Write-LocalApiResult $row[0] @{} 'application/json' $null } catch { $failure = $_.Exception.Data['OpenAiLocalApi'] }
        Assert-Equal $failure[$row[1]] 'conflicting' 'The conflicting echo must reach the buffered receipt.'
        Assert-Equal $failure.responseId 'resp_fixture' 'Conflicting evidence must preserve the response ID.'
        Assert-Equal $failure.responseCompletion 'review-required' 'Conflicting evidence cannot confirm a completed output.'
    }
    $storeRequested = $modelName = $null
    $requestHistory = @{}
    $comparison = $known.Replace('[]','[],"prompt_cache_options":{"comparison_response_id":"resp_A"},"prompt_cache_diagnostics":{"type":"cache_miss","reason":"tools_changed","cache_missed_tokens":1,"comparison_reusable_tokens":1}')
    $requestHistory.cacheBaseline = 'resp_A'
    $match = Write-LocalApiResult $comparison @{} 'application/json' $null
    Assert-Equal $match.receipt.cacheBinding 'matched' 'PS comparison ID is pinned independently of history'
    foreach ($case in @(
        @($comparison.Replace('resp_A','resp_B'),'unverified-baseline'),
        @($comparison.Replace(':1,',':2,'),'missed-exceeds-comparison'),
        @($comparison.Replace('tools_changed','new_reason'),'unverified-reason'),
        @($comparison.Replace(':1,',':"1",'),'invalid-count')
    )) {
        $issue = $null
        try { $null = Write-LocalApiResult $case[0] @{} 'application/json' $null }
        catch { $issue = $_.Exception.Data['OpenAiLocalApi'] }
        Assert-Equal $issue.cacheIssue $case[1] "Review cache evidence $($case[1])"
    }
    $requestHistory = @{}
    Assert-Equal (Write-LocalApiResult $known @{} 'application/json' $null).receipt.responseStatus 'completed' 'An empty output array is valid.'
    foreach ($fixture in @(
        @('{"type":"mcp_list_tools","id":"mcp_a","server_label":"catalog","tools":[{"name":"search","input_schema":{}}]}','structured'),
        @('{"type":"mcp_list_tools","id":"mcp_a","server_label":"catalog","status":"completed","tools":[{}]}','tool-unverified'),
        @('{"type":"computer_call","status":"completed"}','tool-call'),
        @('{"type":"computer_call","status":"completed","error":"bad"}','tool-failed'),
        @('{"type":"mcp_approval_request"}','approval-required'),
        @('{"type":"mcp_call","error":"failure"}','tool-failed'),
        @('{"type":"image_generation_call","status":"failed"}','tool-failed'),
        @('{"type":"code_interpreter_call","status":"in_progress"}','tool-pending'),
        @('{"type":"web_search_call"}','tool-unverified'),
        @('{"type":"mcp_call","status":"completed","id":"mcp_valid","output":"ok"}','tool-unverified'),
        @('{"type":"mcp_call","status":"completed","id":"mcp_valid","name":"read","server_label":"local","arguments":"{}","output":"ok"}','structured')
    )) {
        $body = $known.Replace('[]', '[' + $fixture[0] + ']')
        Assert-Equal ((Write-LocalApiResult $body @{} 'application/json' $null).receipt.responseOutputKinds -join ',') $fixture[1] "Tool classification $($fixture[1])"
    }
    $sharedCases = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'output-contracts.json') | ConvertFrom-Json -AsHashtable
    Assert-Equal $sharedCases.Count 62 'Shared output corpus size'
    foreach ($case in $sharedCases) {
        $raw = ConvertTo-Json -InputObject $case[0] -Depth 10 -Compress
        $body = $known.Replace('[]', '[' + $raw + ']')
        $received = (Write-LocalApiResult $body @{} 'application/json' $null).receipt
        Assert-Equal ($received.responseOutputKinds -join ',') $case[1] "Shared $($case[0].type) $($case[1])"
        if ($case[1] -eq 'tool-unverified') {
            Assert-Equal $received.outputReview[0].index 0 'Unverified output needs a review index'
            Assert-Equal $received.outputReview[0].type $case[0].type 'Review preserves the item type'
        }
    }
    foreach ($suffix in '', ',"output":1', ',"output":[{"type":"message","content":[{"type":"output_text","text":false}]}]') {
        $body = '{"object":"response","id":"resp_fixture","status":"completed"' + $suffix + '}'
        $failure = $null
        try { $null = Write-LocalApiResult $body @{} 'application/json' $null }
        catch { $failure = $_.Exception }
        Assert-Equal ($null -ne $failure) $true 'Malformed output was accepted.'
        Assert-Equal $failure.Data['OpenAiLocalApi'].responseId 'resp_fixture' 'Malformed output lost the Response ID.'
        Assert-Equal $failure.Data['OpenAiLocalApiResult'] $body 'Malformed output lost its inspectable JSON.'
    }
    $arguments = '{"type":"function_call","call_id":"call_fixture","name":"fixture","arguments":"{}"}'
    $usage = '{"input_tokens":10,"output_tokens":6,"total_tokens":16,"input_tokens_details":{"cached_tokens":5,"cache_write_tokens":5,"cache_write_tokens_details":{"ttl_30m_tokens":2,"ttl_12h_tokens":3}},"output_tokens_details":{"reasoning_tokens":1}}'
    $checked = $known.Replace('[]', "[$arguments]").TrimEnd('}') + ',"usage":' + $usage + '}'
    Assert-Equal (Write-LocalApiResult $checked @{} 'application/json' $null).receipt.responseStatus 'completed' 'Valid usage and function call were rejected.'
    $customCall = '{"type":"custom_tool_call","call_id":"call_custom","name":"fixture","input":""}'
    $withCustomCall = $checked.Replace($arguments, $customCall)
    Assert-Equal (Write-LocalApiResult $withCustomCall @{} 'application/json' $null).receipt.responseStatus 'completed' 'Valid opaque custom input was rejected.'
    $compact = '{"type":"compaction","id":"cmp_fixture","encrypted_content":"opaque"}'
    Assert-Equal (Write-LocalApiResult $checked.Replace($arguments, $compact) @{} 'application/json' $null).receipt.responseStatus 'completed' 'Valid compaction was rejected.'
    $message = '{"type":"message","id":"msg_fixture","role":"assistant","status":"completed","content":[{"type":"output_text","text":"fixture"}]}'
    $verifiedMessage = $checked.Replace($arguments, $message)
    Assert-Equal (Write-LocalApiResult $verifiedMessage @{} 'application/json' $null).receipt.responseCompletion 'completed' 'Valid message was rejected.'
    Assert-Equal ((Write-LocalApiResult $verifiedMessage @{} 'application/json' $null).receipt.responseOutputKinds -join ',') 'text' 'Visible text evidence was lost.'
    $emptyMessage = $verifiedMessage.Replace('[{"type":"output_text","text":"fixture"}]','[]')
    Assert-Equal ((Write-LocalApiResult $emptyMessage @{} 'application/json' $null).receipt.responseOutputKinds -join ',') 'empty' 'Empty output should stay distinct from usable text.'
    foreach ($case in @(
        @{ Field = 'responseOutputIssue'; Reason = 'output-message-role'; Body = $verifiedMessage.Replace('"assistant"', '"user"') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-error-conflict'; Body = $verifiedMessage.Replace('"output":','"error":{"code":"server_error"},"output":') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-incomplete-conflict'; Body = $verifiedMessage.Replace('"output":','"incomplete_details":{},"output":') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-message-content'; Body = $verifiedMessage.Replace('"output_text"','"input_text"') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-item-unassessed'; Body = $verifiedMessage.Replace('"message"','"future_item"') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-message-role'; Body = $verifiedMessage.Replace('"role":"assistant",', '') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-item-id'; Body = $verifiedMessage.Replace('"id":"msg_fixture",', '') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-item-status'; Body = $verifiedMessage.Replace('"role":"assistant","status":"completed"', '"role":"assistant","status":"in_progress"') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-duplicate-item-id'; Body = $verifiedMessage.Replace("[$message]", "[$message,$message]") },
        @{ Field = 'responseOutputIssue'; Reason = 'output-custom-tool-call-fields'; Body = $withCustomCall.Replace(',"input":""','') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-custom-tool-call-fields'; Body = $withCustomCall.Replace('"call_id":"call_custom",','') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-compaction-content'; Body = $checked.Replace($arguments, '{"type":"compaction","encrypted_content":42}') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-compaction-id'; Body = $checked.Replace($arguments, $compact.Replace('"id":"cmp_fixture",','')) },
        @{ Field = 'responseOutputIssue'; Reason = 'output-compaction-id'; Body = $checked.Replace($arguments, $compact.Replace('"cmp_fixture"','42')) },
        @{ Field = 'responseOutputIssue'; Reason = 'output-function-call-fields'; Body = $checked.Replace('"call_id":"call_fixture",','') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-function-call-arguments'; Body = $checked.Replace('"arguments":"{}"','"arguments":"[]"') },
        @{ Field = 'responseOutputIssue'; Reason = 'output-duplicate-call-id'; Body = $checked.Replace("[$arguments]", "[$arguments,$arguments]") },
        @{ Field = 'responseUsageIssue'; Reason = 'token-total'; Body = $checked.Replace('"total_tokens":16','"total_tokens":15') },
        @{ Field = 'responseUsageIssue'; Reason = 'cache-read-write-total'; Body = $checked.Replace('"cached_tokens":5','"cached_tokens":6') },
        @{ Field = 'responseUsageIssue'; Reason = 'cache-write-split'; Body = $checked.Replace('"ttl_30m_tokens":2','"ttl_30m_tokens":4') }
    )) {
        $failure = $null
        try { $null = Write-LocalApiResult $case.Body @{} 'application/json' $null }
        catch { $failure = $_.Exception }
        Assert-Equal ($null -ne $failure) $true 'Inconsistent Response data was accepted.'
        Assert-Equal $failure.Data['OpenAiLocalApi'][$case.Field] $case.Reason 'Response failure reason was lost.'
        Assert-Equal $failure.Data['OpenAiLocalApi'].responseCompletion 'review-required' 'Response validation did not reach the consumer verdict.'
        Assert-Equal $failure.Data['OpenAiLocalApiResult'] $case.Body 'Response JSON was lost.'
    }
    $BatchAction = 'List'
    $ModelOrder='desc';$ModelLimit=2;$ModelAfter=''
    $Operation='Models'
    $validPage='{"object":"list","first_id":"m.2","last_id":"m.1","has_more":true,"data":[{"object":"model","id":"m.2","created":2,"owned_by":"issuer"},{"object":"model","id":"m.1","created":2,"owned_by":"issuer"}]}'
    $pageEvidence=@{}
    $null=Write-LocalApiResult $validPage $pageEvidence 'application/json' $null
    Assert-Equal $pageEvidence.pagination.state 'partial' 'One page is not the whole model inventory.'
    Assert-Equal $pageEvidence.pagination.nextPage 'm.1' 'Use last model ID as cursor.'
    foreach ($bad in @($validPage.Replace('"last_id":"m.1"','"last_id":"m.2"'),$validPage.Replace('"created":2,',''))) {
        $doc=[Text.Json.JsonDocument]::Parse($bad)
        try { Assert-Equal (Test-LocalApiList $doc.RootElement 'model') $false 'Invalid model page accepted.' } finally { $doc.Dispose() }
    }
    foreach ($condition in 'order','limit','cursor') {
        $ModelOrder=if ($condition -eq 'order') {'asc'} else {'desc'}
        $ModelLimit=if ($condition -eq 'limit') {1} else {2}
        $ModelAfter=if ($condition -eq 'cursor') {'m.1'} else {''}
        $doc=[Text.Json.JsonDocument]::Parse($validPage)
        try { Assert-Equal (Test-LocalApiList $doc.RootElement 'model') $false "Ignored model $condition." } finally { $doc.Dispose() }
    }
    $ModelOrder='';$ModelLimit=0;$ModelAfter=''
    foreach ($case in @(
        @{ Operation = 'Models'; Body = '{"object":"list","data":[{"id":"fixture","object":"model"}]}' },
        @{ Operation = 'Models'; Body = '{"object":"list","data":[]}' },
        @{ Operation = 'Batch'; Body = '{"object":"list","has_more":false,"data":[{"id":"batch_fixture","object":"batch"}]}' },
        @{ Operation = 'Batch'; Body = '{"object":"list","data":[]}' },
        @{ Operation = 'Batch'; Body = '{"object":"list","data":[{"id":"batch_fixture","object":"batch","status":"validating","request_counts":{"total":3.0,"completed":0e2,"failed":-0.0}}]}' },
        @{ Operation = 'InputTokens'; Body = '{"object":"response.input_tokens","input_tokens":7.00}' },
        @{ Operation = 'InputTokens'; Body = '{"object":"response.input_tokens","input_tokens":70e-1}' },
        @{ Operation = 'InputTokens'; Body = '{"object":"response.input_tokens","input_tokens":9007199254740991}' }
    )) {
        $Operation = $case.Operation
        Assert-Equal (Write-LocalApiResult $case.Body @{} 'application/json' $null).body $case.Body 'Valid buffered result was rejected.'
    }
    foreach ($case in @(
        @{ Operation = 'Models'; Body = '{"object":"list","data":[{"id":"file_fixture","object":"file"}]}' },
        @{ Operation = 'Models'; Body = '{"data":[]}' },
        @{ Operation = 'Batch'; Body = '{"object":"list","data":[{"id":"file_fixture","object":"file"}]}' },
        @{ Operation = 'Batch'; Body = '{"object":"list","has_more":null,"data":[]}' },
        @{ Operation = 'Batch'; Body = '{"object":"list","data":[{"id":"batch_fixture","object":"batch","status":"completed","request_counts":{"total":3,"completed":2,"failed":2}}]}' },
        @{ Operation = 'InputTokens'; Body = '{"input_tokens":12}' },
        @{ Operation = 'InputTokens'; Body = '{"object":"response","input_tokens":12}' },
        @{ Operation = 'InputTokens'; Body = '{"object":"response.input_tokens","input_tokens":7.0000000000000001}' },
        @{ Operation = 'InputTokens'; Body = '{"object":"response.input_tokens","input_tokens":9007199254740992}' }
    )) {
        $Operation = $case.Operation
        $failure = $null
        try { $null = Write-LocalApiResult $case.Body @{} 'application/json' $null }
        catch { $failure = $_.Exception }
        Assert-Equal $failure.Data['OpenAiLocalApi'].kind 'protocol' 'Invalid buffered result was accepted.'
    }
    $Operation = 'Batch'
    $BatchAction = 'Submit'
    $BatchCompletionWindow = '24h'
    $good = '{"object":"batch","id":"batch_fixture","status":"validating","completion_window":"24h"}'
    Assert-Equal (Write-LocalApiResult $good @{} 'application/json' $null).receipt.batchId 'batch_fixture' 'Matching Batch result failed.'
    foreach ($body in ($good -replace '24h','48h'), ($good -replace 'validating','future_state')) {
        $failure = $null
        try { $null = Write-LocalApiResult $body @{} 'application/json' $null }
        catch { $failure = $_.Exception }
        Assert-Equal ($null -ne $failure) $true 'Inconsistent Batch result was accepted.'
        Assert-Equal $failure.Data['OpenAiLocalApi'].batchId 'batch_fixture' 'The Batch recovery ID was lost.'
    }
    $BatchAction = 'Cancel'
    $BatchTarget = 'batch_fixture'
    foreach ($status in 'cancelled','cancelling','in_progress','completed') {
        $body = $good.Replace('validating', $status)
        $failure = $null
        $effect = $null
        try { $effect = (Write-LocalApiResult $body @{} 'application/json' $null).receipt.actionEffect.state }
        catch {
            $failure = $_.Exception
            $effect = $failure.Data['OpenAiLocalApi'].actionEffect.state
            Assert-Equal $failure.Data['OpenAiLocalApiResult'] $body 'Retain the rejected effect receipt body.'
        }
        $expected = @{ cancelled='confirmed'; cancelling='pending'; in_progress='unconfirmed'; completed='ended-without-confirmed-effect' }
        Assert-Equal $effect $expected[$status] "Batch Cancel effect $status"
        Assert-Equal ($null -eq $failure) ($status -in 'cancelled','cancelling') 'Batch Cancel status returned the wrong exit behavior.'
    }
    foreach ($BatchAction in 'Get','Submit','Cancel','List') {
        $status = if ($BatchAction -eq 'Cancel') { 'cancelled' } else { 'validating' }
        $fixture = $good.Replace('validating', $status)
        $counts = '"request_counts":{"total":3,"completed":1,"failed":1}'
        $inconsistent = '"request_counts":{"total":1,"completed":1,"failed":1}'
        foreach ($members in @($counts, "$counts,$inconsistent", "$inconsistent,$counts", "$counts,$counts")) {
            $body = $fixture.TrimEnd('}') + ',' + $members + '}'
            if ($BatchAction -eq 'List') { $body = '{"object":"list","data":[' + $body + ']}' }
            $failure = $null
            try { $null = Write-LocalApiResult $body @{} 'application/json' $null }
            catch { $failure = $_.Exception }
            Assert-Equal ($null -eq $failure) ($members -ceq $counts) 'Batch count ambiguity was incorrectly classified.'
            if ($failure -and $BatchAction -ne 'List') {
                Assert-Equal $failure.Data['OpenAiLocalApiResult'] $body 'Batch failure must retain the observed JSON.'
                Assert-Equal $failure.Data['OpenAiLocalApi'].batchId 'batch_fixture' 'Batch count failure lost the observed identity.'
            }
        }
    }
}
& {
    $ast = [Management.Automation.Language.Parser]::ParseFile($helper, [ref]$null, [ref]$null)
    $writer = $ast.Find({ param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Write-LocalApiCheckpoint'
    }, $false)
    . ([scriptblock]::Create($writer.Extent.Text))
    $directory = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))
    $Operation = 'Responses'
    $CheckpointProject = $effectiveClientRequestId = $batchInputEvidence = $null
    $attemptId = 'attempt_fixture'
    try {
        foreach ($Transport in 'Http','Cli') {
            foreach ($storeRequested in $true,$false,$null) {
                $file = Join-Path $directory.FullName "$Transport-$storeRequested.jsonl"
                $checkpointFile = [IO.File]::Open($file, [IO.FileMode]::CreateNew)
                try {
                    Write-LocalApiCheckpoint 'dispatch_pending' $null
                    Write-LocalApiCheckpoint 'result' @{ responseId = 'resp_fixture'; responseStatus = 'completed' }
                } finally { $checkpointFile.Dispose() }
                foreach ($line in [IO.File]::ReadAllLines($file)) {
                    $row = ConvertFrom-Json -InputObject $line -AsHashtable
                    Assert-Equal $row['storeRequested'] $storeRequested 'Buffered checkpoint changed the effective store choice.'
                }
            }
        }
        $jobs = & (Join-Path $scripts 'openai-jobs.ps1') -Directory $directory.FullName -WithNext | ConvertFrom-Json -AsHashtable
        foreach ($job in $jobs) {
            $isUnstored = $job['storeRequested'] -is [bool] -and !$job['storeRequested']
            $next = if (!$isUnstored) { 'responses.retrieve' }
            Assert-Equal $job.next.action $next 'Buffered job suggested the wrong response recovery action.'
            Assert-Equal $job.next.id 'resp_fixture' 'Buffered job lost the response ID.'
        }
        Assert-Equal $jobs.Count 6 'Some buffered checkpoints were not inventoried.'
    } finally {
        Get-ChildItem -LiteralPath $directory.FullName -File | Remove-Item
        Remove-Item -LiteralPath $directory.FullName
    }
}
foreach ($operation in 'Responses','InputTokens') {
    Assert-LocalApiFailure {
        & $helper -Operation $operation -Json '{"model":"fixture","input":[{"type":"compaction","encrypted_content":null}]}'
    } 'validation'
}
$doctorFields = 'powershell,transportSource,agentsEntry,cli,codexSecurity,wslExecutable,tokenizer'
Assert-LocalApiFailure { & $helper -Operation InputTokens -Json '{"model":"fixture","stream_id":"x"}' } 'validation'
foreach ($invalidJson in @(
    '{"model":"fixture","stream_id":"main"}',
    '{"prompt":{"id":"pmpt_old"}}',
    '{"model":"gpt-6.3-astra","reasoning":{"mode":"pro"}}',
    '{"model":"gpt-6.3-astra","reasoning":{"experimental":{"persistent":{"deadline":"24h"}}}}',
    '{"model":"fixture","conversation":"c","previous_response_id":"r"}',
    '{"background_options":{"completion_window":"2h"}}'
)) { Assert-LocalApiFailure { & $helper -Operation Responses -Json $invalidJson } 'validation' }
Assert-LocalApiFailure { & $helper -Operation Responses -Transport Cli -Json '{"model":"fixture","input":"text"}' } 'validation'
Assert-LocalApiFailure { & $helper -Operation Models -AllowCliManagedRetries } 'validation'
if ($IsWindows) {
    $inventory = & $helper -Operation Doctor
    Assert-Equal ($inventory.PSObject.Properties.Name -join ',') $doctorFields 'Windows Doctor changed its output fields.'
    $localData = [Environment]::GetFolderPath('LocalApplicationData')
    $expectedState = if ($env:LEGATUS_STATE_DIR) { [IO.Path]::GetFullPath($env:LEGATUS_STATE_DIR) }
        else { Join-Path $localData 'OpenAI/Legatus' }
    Assert-Equal (Get-LegatusStateRoot) $expectedState 'The Windows state path changed.'
    $expectedCli = Test-Path -LiteralPath (Join-Path $localData 'Programs/OpenAI-CLI/bin/openai.exe') -PathType Leaf
    Assert-Equal $inventory.cli $expectedCli 'Windows Doctor no longer checks the installed OpenAI CLI.'
    Assert-LocalApiFailure { & $helper -Operation InputTokens -Transport Cli -Json '{"model":"fixture","input":"text"}' } 'validation'
    Assert-LocalApiFailure { & $helper -Operation InputTokens -AllowCliManagedRetries -Json '{"model":"fixture","input":"text"}' } 'validation'
    foreach ($label in $script:completedChecks) { "legatus-check $label" }
    "legatus-tests windows $($script:completedChecks.Count)"
    'Buffered Windows checks passed.'
    return
}

function Write-FixtureProgram([string]$Path, [string]$Source) {
    [IO.File]::WriteAllText($Path, ($Source -replace '\r\n', "`n") + "`n")
    $mode = [IO.UnixFileMode]::UserRead -bor [IO.UnixFileMode]::UserWrite -bor [IO.UnixFileMode]::UserExecute
    [IO.File]::SetUnixFileMode($Path, $mode)
}

$temp = [IO.Directory]::CreateTempSubdirectory('legatus-buffered-test-').FullName
$oldLocation = $PWD
$environment = @{}
foreach ($name in 'PATH', 'LEGATUS_NODE_EXECUTABLE', 'XDG_STATE_HOME', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_CLI_INPUT_MODE',
    'HTTPS_PROXY', 'SSL_CERT_FILE', 'CODEX_SECURITY_STATE_DIR', 'CODEX_SECURITY_PROJECT_CONFIG',
    'CODEX_CLI_PATH', 'LD_LIBRARY_PATH', 'BASH_ENV', 'NODE_OPTIONS', 'LEGATUS_BUFFERED_FIXTURE', 'LEGATUS_STATE_DIR') {
    $environment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
try {
    $env:PATH = $temp
    $env:LEGATUS_NODE_EXECUTABLE = $null
    $env:XDG_STATE_HOME = Join-Path $temp 'xdg state'
    $env:LEGATUS_BUFFERED_FIXTURE = $temp
    $env:OPENAI_API_KEY = $null
    $env:CODEX_SECURITY_STATE_DIR = $null
    $env:LEGATUS_STATE_DIR = $null
    $expectedState = if ($IsMacOS) {
        Join-Path ([Environment]::GetFolderPath('UserProfile')) 'Library/Application Support/Legatus'
    } else { Join-Path $env:XDG_STATE_HOME 'legatus' }
    Assert-Equal (Get-LegatusStateRoot) $expectedState 'Incorrect platform state location.'
    $env:LEGATUS_STATE_DIR = Join-Path $temp 'explicit root'
    Assert-Equal (Get-LegatusStateRoot) $env:LEGATUS_STATE_DIR 'The explicit Legatus state root was ignored.'
    $env:LEGATUS_STATE_DIR = $null
    if ($IsLinux) {
        $xdgState = $env:XDG_STATE_HOME
        $env:XDG_STATE_HOME = 'relative-state-directory'
        $defaultState = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.local/state/legatus'
        Assert-Equal (Get-LegatusStateRoot) $defaultState 'Linux accepted a relative XDG_STATE_HOME.'
        $env:XDG_STATE_HOME = $xdgState
    }
    $stateDirectory = New-LegatusStateDirectory (Join-Path $temp 'isolated-state')
    $private = [IO.UnixFileMode]::UserRead -bor [IO.UnixFileMode]::UserWrite -bor [IO.UnixFileMode]::UserExecute
    Assert-Equal $stateDirectory.UnixFileMode $private 'A new Unix state directory was not private.'

    $inventory = & $helper -Operation Doctor -CheckReadiness
    Assert-Equal ($inventory.PSObject.Properties.Name -join ',') "$doctorFields,readiness" 'Unix Doctor returned unexpected fields.'
    Assert-Equal $inventory.cli $false 'Doctor reported a CLI missing from PATH.'
    Assert-Equal $inventory.readiness.cli.status 'missing' 'Doctor tried to probe a missing CLI.'
    Assert-Equal $inventory.wslExecutable $false 'Doctor enabled WSL on Unix.'
    Assert-LocalApiFailure { & $helper -Operation Security -Transport Wsl -SecurityArgs @('login', 'status') } 'dependency'
    Assert-LocalApiFailure { & $helper -Operation Models -Transport Cli } 'dependency'
    Assert-LocalApiFailure { & $helper -Operation Models } 'credential'
    Assert-LocalApiFailure { & $helper -Operation InputTokens -Transport Cli -Json '{"model":"fixture","input":"text"}' } 'validation'
    Assert-Equal ('OpenAiWindowsCredentialV2' -as [type]) $null 'Unix loaded the Windows credential code.'

    $openAi = Join-Path $temp 'openai'
    Write-FixtureProgram $openAi @'
#!/bin/sh
set -eu
if [ "$1" = --version ]; then
    test -z "${OPENAI_API_KEY+x}"
    printf '%s\n' 'openai version 1.56.0'
    exit 0
fi
if [ "$1" = help ]; then
    test "$*" = 'help --all responses input-tokens count'
    test -z "${OPENAI_API_KEY+x}"
    if [ ! -f "$LEGATUS_BUFFERED_FIXTURE/unsupported-count" ]; then
        printf '%s\n' '    --request-file=PATH|-'
    fi
    exit 0
fi
test "$OPENAI_API_KEY" = sk-fixture_only_never_real_1234
test -z "${OPENAI_BASE_URL+x}${OPENAI_CLI_INPUT_MODE+x}${HTTPS_PROXY+x}${SSL_CERT_FILE+x}"
test -z "${LD_LIBRARY_PATH+x}${BASH_ENV+x}${NODE_OPTIONS+x}"
test "$OPENAI_CLI_NO_AUTO_UPDATE" = 1
test "$OPENAI_CLI_NO_UPDATE_CHECK" = 1
case "$*" in
    *'--base-url https://api.openai.com/v1 --format raw --format-error json --header X-Client-Request-Id: '*) ;;
    *) exit 23 ;;
esac
case "$1 $2" in
    'responses create')
        test "$3 $4" = '--request-file -'
        test "$OPENAI_UNTRUSTED_STDIN" = true
        /bin/cat > "$LEGATUS_BUFFERED_FIXTURE/request.json"
        printf '%s\n' '{"object":"response","id":"resp_fixture","status":"completed","output":[]}'
        ;;
    'responses input-tokens')
        test "$3 $4 $5" = 'count --request-file -'
        test "$OPENAI_UNTRUSTED_STDIN" = true
        /bin/cat > "$LEGATUS_BUFFERED_FIXTURE/count.json"
        if [ -f "$LEGATUS_BUFFERED_FIXTURE/bad-count" ]; then
            printf '%s\n' '{"object":"response.input_tokens","input_tokens":7.0000000000000001}'
        else
            printf '%s\n' '{"object":"response.input_tokens","input_tokens":46}'
        fi
        ;;
    'batches submit')
        test "$3" = --file
        parent=${4%/*}
        if [ "$(/usr/bin/uname -s)" = Darwin ]; then
            test "$(/usr/bin/stat -f '%Lp' "$parent")" = 700
        else
            test "$(/usr/bin/stat -c '%a' "$parent")" = 700
        fi
        printf '%s\n' "$4" > "$LEGATUS_BUFFERED_FIXTURE/snapshot-path"
        /bin/cat "$4" > "$LEGATUS_BUFFERED_FIXTURE/snapshot-contents"
        printf '%s\n' '{"object":"batch","id":"batch_fixture","status":"validating"}'
        ;;
    *) exit 24 ;;
esac
'@
    $security = Join-Path $temp 'codex-security'
    Write-FixtureProgram $security @'
#!/bin/sh
set -eu
test -z "${OPENAI_API_KEY+x}${NODE_OPTIONS+x}"
test -n "$CODEX_SECURITY_STATE_DIR"
printf '%s\n' "$CODEX_SECURITY_STATE_DIR" > "$LEGATUS_BUFFERED_FIXTURE/security-state"
case "$1 $2" in
    'login status')
        test "$OPENAI_BASE_URL" = https://fixture.invalid
        printf '%s\n' '{"authenticated":true}'
        ;;
    'login --with-api-key')
        test -z "${OPENAI_BASE_URL+x}${CODEX_SECURITY_PROJECT_CONFIG+x}${CODEX_CLI_PATH+x}"
        IFS= read -r key
        test "$key" = sk-fixture_only_never_real_1234
        printf '%s\n' "$PWD" > "$LEGATUS_BUFFERED_FIXTURE/security-login-cwd"
        ;;
    *) exit 25 ;;
esac
'@
    Write-FixtureProgram (Join-Path $temp 'node') @'
#!/bin/sh
printf '%s\n' 'v22.1.0'
'@
    $env:OPENAI_API_KEY = 'sk-fixture_only_never_real_1234'
    $env:OPENAI_BASE_URL = 'https://fixture.invalid'
    $env:OPENAI_CLI_INPUT_MODE = 'fixture'
    $env:HTTPS_PROXY = 'https://fixture.invalid'
    $env:SSL_CERT_FILE = Join-Path $temp 'untrusted.pem'
    $env:CODEX_SECURITY_PROJECT_CONFIG = Join-Path $temp 'fixture.json'
    $env:CODEX_CLI_PATH = Join-Path $temp 'fixture-codex'
    $env:LD_LIBRARY_PATH = $temp
    $env:BASH_ENV = Join-Path $temp 'shell-override'
    $env:NODE_OPTIONS = '--fixture-option-must-be-stripped'
    Set-Location -LiteralPath $temp

    Assert-Equal (Find-LegatusProgram 'openai') $openAi 'Unix did not resolve the fixture executable on PATH.'
    Assert-Equal (Get-LegatusNode) (Join-Path $temp 'node') 'Unix did not resolve Node on PATH.'
    $env:LEGATUS_NODE_EXECUTABLE = Join-Path $temp 'missing-node'
    $invalidNode = try { Get-LegatusNode } catch { $_.Exception.Message }
    Assert-Equal $invalidNode 'LEGATUS_NODE_EXECUTABLE must name an existing absolute Node executable.' 'Invalid Node override was accepted.'
    $env:LEGATUS_NODE_EXECUTABLE = $openAi
    Assert-Equal (Get-LegatusNode) $openAi 'Explicit absolute Node override lost to PATH.'
    $env:LEGATUS_NODE_EXECUTABLE = $null
    $inventory = & $helper -Operation Doctor -CheckReadiness
    Assert-Equal $inventory.readiness.cli.version '1.56.0' 'Doctor did not use an isolated CLI version probe.'
    Assert-Equal $inventory.readiness.node.version '22.1.0' 'Doctor did not probe the PATH Node executable.'
    Assert-Equal $inventory.codexSecurity $true 'Doctor did not discover the PATH Codex Security executable.'

    $result = & $helper -Operation Responses -Transport Cli -AllowCliManagedRetries -Json '{"model":"fixture","input":"text"}' -IncludeReceipt -ClientRequestId 'fixture-check'
    Assert-Equal $result.receipt.clientRequestId 'fixture-check' 'The CLI lost the correlation ID.'
    Assert-Equal $result.receipt.responseId 'resp_fixture' 'The CLI lost the response ID.'
    $request = Get-Content -LiteralPath (Join-Path $temp 'request.json') -Raw | ConvertFrom-Json
    Assert-Equal $request.store $false 'The buffered request changed its default store setting.'

    $countPath = Join-Path $temp 'count.json'
    $countRequest = '{"model":"fixture","instructions":"Žluťoučký","input":[{"role":"user","content":"Příloha 🧩"}],"tools":[]}'
    $countArgs = @{ Operation = 'InputTokens'; Transport = 'Cli'; Json = $countRequest; AllowCliManagedRetries = $true;
        IncludeReceipt = $true; ClientRequestId = 'count-fixture' }
    $flag = Join-Path $temp 'unsupported-count'
    [IO.File]::WriteAllText($flag, '')
    Assert-LocalApiFailure { & $helper @countArgs } 'dependency'
    Assert-Equal (Test-Path -LiteralPath $countPath) $false 'A CLI without explicit request-file support was called.'
    Remove-Item -LiteralPath $flag
    $count = & $helper @countArgs
    Assert-Equal ([IO.File]::ReadAllText($countPath)) $countRequest 'Native count lost or changed request bytes.'
    Assert-Equal ($count.body | ConvertFrom-Json).input_tokens 46 'Native count lost its count.'
    Assert-Equal $count.receipt.clientRequestId 'count-fixture' 'Native count lost its correlation ID.'
    Assert-Equal $count.receipt.requestInput 'explicit_request_file_stdin' 'Native count did not describe its input route.'
    Assert-Equal $count.receipt.retryPolicy 'cli_managed' 'Native count did not describe its retry policy.'
    [IO.File]::WriteAllText((Join-Path $temp 'bad-count'), '')
    Assert-LocalApiFailure { & $helper @countArgs } 'protocol'

    $batchInput = Join-Path $temp 'batch rows.jsonl'
    [IO.File]::WriteAllText($batchInput, "{`"custom_id`":`"fixture`"}`n")
    $laneInput = Join-Path $temp 'invalid-lane.jsonl'
    [IO.File]::WriteAllText($laneInput, '{"custom_id":"x","url":"/v1/responses","body":{"stream_id":"main"}}')
    Assert-LocalApiFailure { & $helper -Operation Batch -BatchAction Submit -BatchTarget $laneInput } 'validation'
    $batch = & $helper -Operation Batch -BatchAction Submit -BatchTarget $batchInput -IncludeReceipt
    Assert-Equal $batch.receipt.batchId 'batch_fixture' 'The buffered helper lost the Batch ID.'
    Assert-Equal $batch.receipt.sourceSha256 (Get-FileHash -LiteralPath $batchInput).Hash.ToLowerInvariant() 'Incorrect Batch snapshot digest.'
    $copied = [IO.File]::ReadAllText((Join-Path $temp 'snapshot-contents'))
    Assert-Equal $copied ([IO.File]::ReadAllText($batchInput)) 'The fixture received different Batch input bytes.'
    $snapshot = [IO.File]::ReadAllText((Join-Path $temp 'snapshot-path')).TrimEnd("`n")
    Assert-Equal (Test-Path -LiteralPath (Split-Path -Parent $snapshot)) $false 'A Batch snapshot directory was left behind.'

    $securityResult = & $helper -Operation Security -SecurityArgs @('login', 'status') | ConvertFrom-Json
    Assert-Equal $securityResult.authenticated $true 'The native credential context was not preserved for ordinary Security.'
    $login = & $helper -Operation SecurityLogin
    Assert-Equal $login.status 'native_login_completed' 'The stdin-only Security login receipt changed.'
    $loginCwd = [IO.File]::ReadAllText((Join-Path $temp 'security-login-cwd')).TrimEnd("`n")
    Assert-Equal $loginCwd $HOME 'Security login was launched inside the task directory.'
    $securityState = [IO.File]::ReadAllText((Join-Path $temp 'security-state')).TrimEnd("`n")
    Assert-Equal $securityState (Join-Path $expectedState 'Codex-Security-API') 'The native Security context is not isolated in Legatus state.'
    foreach ($label in $script:completedChecks) { "legatus-check $label" }
    "legatus-tests unix $($script:completedChecks.Count)"
    'Buffered Unix fixture checks passed.'
} finally {
    Set-Location -LiteralPath $oldLocation.ProviderPath
    foreach ($name in $environment.Keys) { [Environment]::SetEnvironmentVariable($name, $environment[$name], 'Process') }
    [IO.Directory]::Delete($temp, $true)
}
