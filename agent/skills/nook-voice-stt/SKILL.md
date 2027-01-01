---
name: nook-voice-stt
description: Guide Pi Nook local voice input and speech-to-text setup. Use when the user asks about voice recording, dictation, local STT providers (Telegram TinyASR or whisper.cpp), model downloads, language, auto-send, or privacy of audio.
always-on: true
license: MIT
---

# Voice input and local speech-to-text

Pi Nook STT is **fully local**: audio is processed only by local executables (`telegram-tinyasr` primary, `whisper-cpp` fallback). There is no cloud/OpenAI-compatible STT provider, no API-key or URL config fields, and transcription never touches the network. The only network action is an explicit user-initiated TinyASR model-pack download from `huggingface.co` / allowed hosts.

## Where to configure

Settings → Voice (IPC `stt:status`, `stt:config:get`, `stt:config:set`, `stt:models:download`, `stt:transcribe`, `stt:cancel`). Config lives at `<configRoot>/stt/config.json` (0600 atomic, max 256 KB), temp WAVs in `<configRoot>/stt/tmp/` (deleted in `finally`), downloaded models in `<configRoot>/stt/models/` (0600).

Config fields (strictly local):
- `provider`: `auto | telegram-tinyasr | whisper-cpp` (auto picks TinyASR then whisper.cpp fallback)
- `fallbackEnabled`: boolean
- `language`: `auto` or a language code like `en`, `ru`
- `autoSend`: boolean (default false — transcripts return to the composer for review unless the user opts in)
- `tinyasr`: `{ binPath?, modelDir?, modelPack? }` — absolute local paths; `modelPack` matches `<name>.tzf.gz`; binary can also come from `PI_NOOK_TINYASR_BIN`
- `whisper`: `{ binPath?, modelPath? }` — absolute local paths to `whisper-cli`/`whisper`/`main` and a ggml model

Remote URLs, secrets and unknown fields are rejected (`ESECRET`/`EINVAL`); config paths must be absolute with no `..`.

## Setup guidance

1. TinyASR (primary): install/build `tinyasr` locally (github.com/dkaraush/tinyasr), then set the binary path in Settings → Voice or `PI_NOOK_TINYASR_BIN`; download an official model pack via the Voice settings download action (only `huggingface.co` and listed redirect hosts, max 64 MB, magic/size validated).
2. whisper.cpp (fallback): install `whisper-cli` in PATH or set `whisper.binPath`, and point `whisper.modelPath` at a local ggml model.
3. Test with the microphone button in the composer; use `stt:status`/Settings to confirm the provider is available. If unavailable, report the exact reason code (for example `TINYASR_UNAVAILABLE`, `MODEL_MISSING`) rather than guessing.

## Privacy rules

- Audio, temp WAVs and transcripts are never logged, audited, stored or returned in errors; do not attempt to read or log STT files.
- Never suggest cloud STT keys or sending audio to remote services; if the user asks for a cloud provider, explain Pi Nook intentionally supports only local STT.
- The agent has no bridge to change STT config; guide the user through Settings → Voice and never write STT config files directly unless the user explicitly asks for manual troubleshooting.
