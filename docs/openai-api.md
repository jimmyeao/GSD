# Alice OpenAI-compatible API

Lets any tool that already speaks the OpenAI Chat/Images API — LiteLLM, Open
WebUI, the `openai` SDK, Continue, etc. — call Alice directly with zero
custom integration code. Point the client's base URL at Alice and use it
exactly like you'd use `https://api.openai.com`.

Source: `alice-backend/src/routes/openai.js`, mounted at `/v1` (behind
NGINX/Cloudflare this is `https://<your-alice-host>/api/v1/*` — same prefix
stripping as [`/agent/*`](agent-api.md)).

## Auth

Same shared secret as the [agent API](agent-api.md):

```
Authorization: Bearer <ALICE_AGENT_API_KEY>
X-API-Key: <ALICE_AGENT_API_KEY>
```

Most OpenAI client libraries only know how to send `Authorization: Bearer
<key>` — set the client's "API key" to `ALICE_AGENT_API_KEY` and its base URL
to `https://<your-alice-host>/api/v1`.

## `GET /v1/models`

```json
{
  "object": "list",
  "data": [
    { "id": "alice-general", "object": "model", "owned_by": "alice" },
    { "id": "alice-coder", "object": "model", "owned_by": "alice" },
    { "id": "alice-mail", "object": "model", "owned_by": "alice" },
    { "id": "alice-vision", "object": "model", "owned_by": "alice" },
    { "id": "alice-image-auto", "object": "model", "owned_by": "alice" },
    { "id": "alice-image-flux2", "object": "model", "owned_by": "alice" },
    { "id": "alice-image-krea2", "object": "model", "owned_by": "alice" },
    { "id": "alice-assistant", "object": "model", "owned_by": "alice" },
    { "id": "alice-tts", "object": "model", "owned_by": "alice" }
  ]
}
```

## `POST /v1/chat/completions`

A thin auth-swapping proxy onto the same LiteLLM gateway
`config.models.*.endpoint` already points at — the gateway already speaks
real OpenAI-compat, so requests/responses pass through essentially
unmodified. This means it supports whatever the gateway supports: tool
calls, `reasoning_effort`, etc.

Supports both `stream: false` (single JSON response) and `stream: true`
(Server-Sent Events, forwarded byte-for-byte from upstream).

```bash
KEY=<ALICE_AGENT_API_KEY>
HOST=https://alice.deviousweb.com/api

curl $HOST/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{
    "model": "alice-general",
    "messages": [{"role": "user", "content": "Say hi in five words."}]
  }'
```

`model` selects the LiteLLM alias — use one of the ids from `GET /v1/models`
(`alice-general`, `alice-coder`, `alice-mail`, `alice-vision`).

## `POST /v1/images/generations`

Wraps the same ComfyUI pipeline [`POST /agent/image`](agent-api.md) uses, but
responds **synchronously** (blocks until the image is ready) to match the
real OpenAI contract, instead of `/agent/image`'s async job-polling.

```json
{
  "prompt": "a red panda wearing a tiny wizard hat, studio lighting",
  "model": "alice-image-auto",
  "size": "1024x1024",
  "n": 1
}
```

| field | type | default | notes |
|---|---|---|---|
| `prompt` | string | required | |
| `model` | `"alice-image-auto"` \| `"alice-image-flux2"` \| `"alice-image-krea2"` | `"alice-image-auto"` | `flux2` = Flux.2 Dev (slower, higher quality), `krea2` = Krea 2 Turbo (8-step, aesthetic-first) |
| `size` | `"WxH"` string | `1024x1024` (i.e. ComfyUI's default) if omitted | any width/height ComfyUI accepts |
| `n` | number | `1` | capped at 4; images are generated **sequentially**, not in parallel |
| `response_format` | `"b64_json"` | `"b64_json"` | **only `b64_json` is supported** — Alice doesn't persist generated media (see [agent-api.md](agent-api.md)), so there's no stable URL to hand back like real OpenAI's default `"url"` format |

Response (standard OpenAI images shape):

```json
{ "created": 1234567890, "data": [{ "b64_json": "..." }] }
```

### ⚠️ Cloudflare timeout risk

`/agent/image` and `/agent/video` moved to async job-polling specifically
because Cloudflare's edge kills proxied HTTP responses past ~100–125s (see
[agent-api.md](agent-api.md)), and Flux.2 Dev generation can take several
minutes. `/v1/images/generations` is intentionally synchronous instead — that
matches what OpenAI clients expect — but a request routed through the same
Cloudflare-fronted domain **will still get killed** if generation runs long,
same as any other proxied request. This is a known, deliberate tradeoff for
compatibility, not a bug:

- The default `auto` model is fast enough in practice to usually stay under
  that window (verified: ~30–45s end to end including a ComfyUI cold start).
- `flux2` (up to 10 minutes) is at real risk of hitting the Cloudflare
  ceiling — prefer calling it over a direct (non-Cloudflare) network path
  such as Tailscale, or use `/agent/image` with `imageModel: "flux2"` and
  poll instead.

### Side effect: pauses the shared LLM backend

Like `/agent/image`, this calls `ensureComfyRunning()` — which pauses
`vllm-laguna` (and therefore chat across every app on this box — AliceBuilder,
this Alice app, TheiaCast) for the duration of the generation, then resumes it
automatically afterward. See `ARCHITECTURE.md`'s "ComfyUI mode switching"
section in the AliceBuilder repo for the full mechanism. Don't call this
endpoint in a tight loop expecting concurrent chat availability.

## `alice-assistant` (voice model for Home Assistant)

`model: "alice-assistant"` on `/v1/chat/completions` is not a plain proxy: it
routes the turn to Alice's agents (web lookups for weather/news/search, or
general chat), strips the answer to plain speech (no markdown/links), and
streams it back **one sentence per SSE chunk** so a TTS engine can start
speaking early. It is stateless (the client resends history) and capped at 3
concurrent turns / 60 s.

When the client sends `tools` (Home Assistant's "Control Home Assistant"), HA's
tool calls are returned to HA to execute; Alice runs only her own read-only web
tools. Device commands that Alice forwards herself go to Home Assistant's Assist
API (`HomeAssistantAgent`). Locks/alarms/garage need a spoken "yes", and no
device is controlled right after reading web content.

Env (`alice-backend/.env`, secrets — never commit): `HA_TOKEN` (long-lived
access token; required for forwarding), `HA_URL`, `HA_ASSIST_AGENT`,
`HA_LANGUAGE`, optional `HA_ALLOWED_USERS` (comma-separated emails/usernames;
unset = any signed-in user) and `ALICE_VOICE_USER_EMAIL` (memory facts).

## `POST /v1/audio/speech`

OpenAI-shaped text-to-speech, spoken in Alice's **Jarvis voice** (VoxCPM2 voice
clone running on the GB10, reference clip `bm_jarvis`).

```bash
curl $HOST/v1/audio/speech \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"model":"alice-tts","input":"Good evening. All systems are online.","response_format":"wav"}' \
  -o narration.wav
```

| field | type | default | notes |
|---|---|---|---|
| `input` | string | required | max 4000 characters; markdown/URLs are cleaned and Alice's pronunciation lexicon is applied |
| `model` | `"alice-tts"` | `"alice-tts"` | `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts` are accepted as aliases so stock clients work |
| `response_format` | `"wav"` \| `"mp3"` | `"wav"` | `mp3` is **streamed** in pieces as they render (first audio in ~1 s); `wav` is returned whole when finished |
| `speed` | number | 1.0 | |
| `voice` | string | ignored | there is one voice; clients may send anything |

Notes for narration:

- Rendering runs at about 0.45× real time (a 60 s narration takes ~30 s), one
  request at a time on the GPU. Long inputs: split into <4000-character chunks,
  call sequentially and join the audio. For anything that may exceed
  Cloudflare's ~100 s limit use `mp3` (streamed, so the connection stays
  active) or call over a direct/Tailscale path.
- The same piece-level cache is used for repeated phrases, so identical lines
  re-render instantly.
- If the VoxCPM service is down the endpoint **silently falls back to the
  Piper Jarvis voice** (lower quality, 22.05 kHz audio). A 22.05 kHz file
  means the clone didn't run — check `systemctl --user status voxcpm-tts`.
- The text is never logged.
- Home Assistant uses this via the HACS "OpenAI TTS" integration (provider
  Custom, endpoint `http://<alice-host>:5000/v1/audio/speech`, model
  `alice-tts`, format mp3, "Stream the audio" and "Sentence streaming" on).

## Not implemented

- `/v1/completions` (legacy non-chat completions)
- `/v1/embeddings`
- `/v1/audio/transcriptions` and `/v1/audio/translations` (no speech-to-text);
  for music and sound effects use [`/agent/music` / `/agent/sfx`](agent-api.md)
- Video generation has no OpenAI standard endpoint to mirror — use
  [`/agent/video`](agent-api.md) directly.

## Errors

Same status-code conventions as the rest of Alice's API: `400` for bad input,
`401`/`503` for missing/invalid auth or an unconfigured key, `502` for a
generation/upstream failure, `503` if the LLM backend or ComfyUI/GPU host was
offline. Error bodies follow OpenAI's `{ "error": { "message", "type" } }`
shape rather than Alice's plain `{ "error": "..." }` shape used elsewhere, so
existing OpenAI client error-handling code works unmodified.
