# Verify a voice, translation or call

Use [speech and transcription](api-workflows.md#model-and-media-transitions)
for files and [Live](extended-workflows.md#gpt-live-and-recording)
for bidirectional media. Check the project and rate card first. A failed
playback or a lost connection can still leave billable work. Use authorized
media and participants, disclose synthetic speech and record only when
permitted. Keep raw samples, call metadata, SDP and transcripts private.

## Replace legacy TTS

For the January 2027 retirement, test `realtime.speech` in the installed
release. Use the short script and voice in the [speech example](api-workflows.md#text-to-speech).
Compare the requested and acknowledged model, voice, response ID, format
and final state. A normal transport close alone does not establish a
complete recording. Preserve the first failure if the model, voice or
format changes. Do not retry an uncertain generation automatically.
Inspect `receipt.speechSettings.reported` for session and response
observations. Match the response ID in `receipt.resourceId`. Read
`receipt.speechUsageVerification.usage` for reported Realtime counts,
including `input_token_details` and `output_token_details` when supplied.
An inconsistent counter leaves a published recording available for review.
A missing breakdown is unknown. A verified count still needs a matching
price and billing record. The adapter generates its own client request ID.
For translation the close event need not include a usage report.

Start in the repository root with a local test fixture or the result
of a paid step. Resolve the filename from the **working directory**.
Use absolute paths when working elsewhere. Supply a new WAV filename. The FFmpeg command only wraps raw 24 kHz mono signed
16-bit little-endian PCM. Use it only with that format.

```sh
ffmpeg -v error -n -f s16le -ar 24000 -ac 1 -i sample.pcm -c:a pcm_s16le sample.wav
node scripts/openai-workbench.mjs audio.verify check.json
```

Save the following as `check.json` in the directory containing `sample.wav`.
See [audio checks](continuity.md#verify-a-local-audio-file) for formats.
A decoder check does not recognize a voice or prove that every word arrived.

<!-- legatus-example audio.verify -->
```json
{"file":"sample.wav","format":"wav","decode":true}
```

## Translate a recording

The following example makes a **metered** WebSocket request. Choose an
available output language, one speaker and a fresh destination. A source
can contain up to 300 seconds of raw PCM in the format above. Do not
rename an encoded file to `.pcm`.

```powershell
$api = (Resolve-Path ./scripts/openai-agents.ps1).Path
& $api realtime.translate -InputFile $originalPcm -OutputFile $translatedPcm -Request @{
    model = 'gpt-realtime-translate'
    language = 'en'
} -TimeoutSeconds 420
```

Legatus waits for the selected output language before sending input,
paces the audio and waits for the tail. Compare `receipt.translation`
with the actual bytes and listen to both ends of the recording. Check
names, units, numbers, negations and the last phrase. A transcript
alone cannot verify timing, speaker identity or translation quality.
The receipt counts audio bytes that arrived after `session.close` in
`tailBytes`. `drainMs` is the wait until `session.closed`, and
`firstAudioMs` is measured from the start of input. These are local
timings, not alignment markers.

To recheck saved audio without another request, use `audio.verify` as
above. Set `format` to `pcm`, pin the output `sha256` and include a
`translation` object. Supply the entire saved `{receipt, data}` as
`translation.result`, the original recording's independently computed
`sourceSha256` and the expected `language`. Optional `phrases` such as
`["Prague", "120.45 kg"]` check literal details in the output transcript.
If you also supply `heard`, use a separate transcription of the playback.
The check flags differences including punctuation and wording. Missing
details, digital silence or an older receipt without a transcript digest
return `review` with exit 1. Signal measurements include gaps below a
sample threshold. They cannot distinguish speech from noise. Matching
text and hashes still require listening to assess meaning.

No live audio is sent by the [translation tests](../scripts/tests/translation.test.mjs).
See [OpenAI Realtime translation](https://developers.openai.com/api/docs/guides/realtime-translation).

## Verify live settings separately from actual media

- For WebSockets compare model, PCM format, requested storage, explicit
  voice, eagerness and delegation. For WebRTC use the same browser peer,
  the negotiated session ID, media directions and verified data-channel
  startup in [the host example](continuity.md#send-and-verify-live-video).
  Keep the original media tracks under host control.
  An HTTP answer with just a session ID and SDP gives
  `handshake: "session-id-only"`. Check the subsequent `session.started`
  before using any input. A remote audio track alone proves neither
  audible samples nor the meaning of the reply.
- Set `session.audio.output.gain_db` at startup only, between −12 and +12.
  A conflicting or invalid value is a problem. A requested value missing
  from an echo is unconfirmed. The browser's `confirmed.gainDb` compares
  settings. To test volume use a known test signal, control receiver gain
  and compare decoded levels before clipping. A declared gain is not a
  physical level measurement.
- When forwarding audio to Responses, check the selected delegation type,
  model, explicit `include_input_audio` and consent. Follow the delegation
  ID to the corresponding response events. Inspect `receipt.liveDelegations`
  where present, or `call.delegations()` in the browser. Reported audio
  tokens do not establish which words were received or understood.
- `receipt.liveMeter` or `call.usage()` examines cumulative session counters.
  Compare the latest ordered observation with terminal usage. Never add
  consecutive snapshots or treat missing fields as zero. Active and paused
  time partition elapsed time when both are reported. Video can overlap
  audio. Check charges independently, including any delegated model.
- Send distinct markers before and after a camera pause. Check decoded
  red, green and blue values at an independent receiver, including black
  during the pause. A packet count does not prove a specific frame arrived.
  A local close finishes owned clones. Confirm the remote close separately.
  WARP is optional for native WebRTC. On the same device compare first
  audible sample, interruptions and fallback to ordinary transport.

## Trusted receiver for a short-lived client secret

Use the server-side Node entry `withRealtimeReceiver` exported by
`scripts/openai-call-control.mjs`. Wrap **one** `runInvocation`. Pass
an application callback that delivers the secret to the authorized
client over your private channel and returns `true` only on confirmation.
No secret is returned to the ordinary CLI, MCP, logs or checkpoint.
Do not log callback arguments, return a secret in an exception, or
put a long-lived API key in browser code.

```js
import { withRealtimeReceiver } from './scripts/openai-call-control.mjs'
import { runInvocation } from './scripts/openai-agents.mjs'

export function issue(client, safetyIdentifier, deliver, observe) {
  const request = {
    safetyIdentifier,
    session: { type: 'realtime', model: 'gpt-realtime-2.1-mini' },
    expires_after: { anchor: 'created_at', seconds: 60 }
  }
  return withRealtimeReceiver(deliver, () =>
    runInvocation(client, { action: 'realtime.secrets.create', request }, observe))
}
```

Use a pseudonymous `safetyIdentifier` of 16–128 ASCII letters, digits,
dots, underscores or hyphens. The client grant lifetime must be 10–7,200
seconds from creation. Check delivery, expiration and the client's actual
connection separately. For `realtime.translations.secrets.create` specify
`session.model` and `session.audio.output.language`. The two
`realtime.legacy` operations additionally require `acknowledgeLegacy: true`.
They exist for explicit compatibility checks only. Verify provider support
before relying on them.

## Separate incoming SIP from WebRTC

Use only a call your application owns. For call control supply the local
`control` object alongside the API fields. It names the exact `action` and
`project_id`. For an existing resource include `resource_id` matching the
invocation ID. Never reuse an unrelated ID from a conversation.

- For an incoming accept or reject supply `control.incoming` with the signed
  delivery's original `payload` and webhook `headers`. Verify its timestamp,
  event type, target, project, authorization and duplicate handling before
  acting. A header value supplied by a caller does not establish permission.
- A Realtime WebRTC negotiation uses `realtime.calls.create` with an audio
  SDP offer. For later transfers or hangups retain the successful receipt
  under `control.receipt`. A transfer also needs `control.approvedTarget`
  exactly equal to `target_uri`. A Live WebRTC fork requires a stored
  parent session, the parent's matching receipt and a new offer.
- Live SIP hangup uses `live.sessions.hangup`. For ordinary Live WebRTC or
  WebSocket closure send `session.close` on that session and wait for
  `session.closed`. Do not invent a SIP receipt for a data-channel session.

Use `calls.review` on saved evidence. This artificial acknowledgement
lacks the independent end event and leaves termination unverified.

<!-- legatus-example calls.review -->
```json
{
  "projectId":"proj_demo","resourceId":"sess_demo","events":[],
  "receipt":{"projectId":"proj_demo","action":"live.sessions.hangup","httpStatus":200,
             "call":{"resourceId":"sess_demo","state":"hangup-acknowledged"}}
}
```

Supply actual `events` entries with `projectId`, `resourceId` and `event`.
A matching Live close can establish observed termination. A close reason
alone cannot identify who hung up. Keep Realtime acknowledgements separate
from Live events. See [call tests](../scripts/tests/call-control.test.mjs)
and [Live SIP](https://developers.openai.com/api/docs/guides/voice-sip).

## Optional data channel and transport comparison

Standard WebRTC remains the default. For a client and service that both
support [pre-negotiation](https://developers.openai.com/api/docs/guides/realtime-webrtc-warp),
`connectLiveVideo` accepts an optional `dcid` from 0 to 65534. It creates
the negotiated channel before offering and sends the same number in
`transport.dcid`. Forward that body unchanged to `live.create`. A Realtime
client creates its own channel and passes the number as `dcid` to
`realtime.calls.create`. Legatus sends it in the Realtime URL query, outside
the SDP or multipart body. An omitted channel ID selects ordinary signaling.
Use a qualified client. Pre-negotiation is a documented option beyond the
generated types of this SDK. A returned SDP alone cannot prove media flow.
Do not reconnect or start another paid call automatically on rejection.

Run `webrtc.compare` on sanitized measurements taken on the same device with
the same input, codec, model, network and client. Use one monotonic clock in
milliseconds and include only features the client observed. The optional
`fallback` is another standard run after the variant. If no sound arrived
set both `firstAudioMs` and `dropouts` to `null`.

<!-- legatus-example webrtc.compare -->
```json
{
  "standard":{"device":"d","network":"n","client":"c","model":"gpt-live-1.2","input":"a","format":"pcm","attempt":"one","session":"s1","startedMs":0,"firstAudioMs":500,"endMs":10500,"dropouts":0,"features":[]},
  "variant":{"device":"d","network":"n","client":"c","model":"gpt-live-1.2","input":"a","format":"pcm","attempt":"two","session":"s2","startedMs":12000,"firstAudioMs":12400,"endMs":22400,"dropouts":1,"features":["negotiated-channel"]},
  "fallback":{"device":"d","network":"n","client":"c","model":"gpt-live-1.2","input":"a","format":"pcm","attempt":"three","session":"s3","startedMs":23000,"firstAudioMs":23550,"endMs":33550,"dropouts":0,"features":[],"after":"two"}
}
```

Expect first audio 100 ms earlier with one dropout in ten seconds and a
reported return to standard. Full WARP would additionally require `dtls13`,
`sped` and `snap`. A single observed pair cannot establish a lasting speedup.
Repeat in both orders, keeping failed attempts and environmental changes.
