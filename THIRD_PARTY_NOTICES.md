# Third-party notices

## Pi

Pi Nook embeds **Pi** (`@earendil-works/pi-coding-agent` 1.12.0), an open-source coding agent harness.

- Project: <https://pi.dev>
- Source: <https://github.com/earendil-works/pi>
- Author: Mario Zechner and Pi contributors
- License: MIT

The embedded runtime lives in `resources/pi` in packaged builds and is loaded over the official RPC
protocol. Pi Nook's interface, desktop shell and bundled extensions are an independent project built
on top of Pi.

```
MIT License

Copyright (c) 2026 Earendil Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## pi-ollama-cloud

Pi Nook bundles the `pi-ollama-cloud` Pi package (0.13.1) as an optional default provider.

- Source: <https://github.com/fgrehm/pi-ollama-cloud>
- License: MIT (see the package's `LICENSE` inside `resources/pi-packages/pi-ollama-cloud`)

## jiti

Pi Nook bundles `jiti` 2.7.0 (MIT, <https://github.com/unjs/jiti>) next to the embedded Pi runtime
to load TypeScript extensions such as `plan`, `todo`, `memory` and `pi-ollama-cloud`.

## xterm.js

Pi Nook uses **xterm.js** (`@xterm/xterm` 6.0.0), `@xterm/addon-fit` 0.11.0 and
`@xterm/addon-web-links` 0.12.0 for the embedded terminal renderer.

- Source: <https://github.com/xtermjs/xterm.js>
- License: MIT (Copyright (c) 2014, 2014 The xterm.js contributors; Copyright (c) 2014-2016, SourceLair Private Company; Copyright (c) 2012-2013, Christopher Jeffrey)

## node-pty / @lydell/node-pty

Pi Nook uses `@lydell/node-pty` 1.2.0-beta.19 (a smaller platform-specific distribution of
`node-pty`) for the Bash PTY backend.

- Source: <https://github.com/lydell/node-pty>, upstream <https://github.com/microsoft/node-pty>
- License: MIT (Copyright (c) 2012-2015, Christopher Jeffrey; Copyright (c) 2016, Daniel Imms; Copyright (c) 2018, Microsoft Corporation)

## @mozilla/readability

Pi Nook uses `@mozilla/readability` 0.6.0 for readable-article extraction in the scrape/browser layer.

- Source: <https://github.com/mozilla/readability>
- License: Apache-2.0 (<https://www.apache.org/licenses/LICENSE-2.0>)
- Copyright: Arc90, Inc. and Mozilla Foundation contributors

## linkedom

Pi Nook uses `linkedom` 0.18.15 as a lightweight DOM implementation for readable extraction and HTML parsing.

- Source: <https://github.com/WebReflection/linkedom>
- License: ISC (Copyright (c) 2022, Andrea Giammarchi)

## turndown

Pi Nook uses `turndown` 7.2.5 to convert extracted HTML into Markdown.

- Source: <https://github.com/mixmark-io/turndown>
- License: MIT (Copyright (c) 2017 Dom Christie)

## Mermaid

Pi Nook uses **mermaid** 13.0.0 (and its modular `@mermaid-js/*` dependencies) to render
```mermaid fenced diagrams in assistant messages locally in the renderer.

- Source: <https://github.com/mermaid-js/mermaid>
- License: MIT (Copyright (c) 2014-2026 Knut Sveidqvist)

## Optional Matrix runtime dependency

Pi Nook does **not** bundle or depend on `matrix-js-sdk`. The Remote Access Matrix adapter
only attempts a lazy dynamic import at runtime when a user chooses to install
`matrix-js-sdk` separately (with crypto support for E2EE rooms); without it the adapter
reports `missing_dependency` and encrypted rooms are refused with `E2EE_REQUIRED`.
Any separately installed package remains subject to its own license and notices.

## Telegram TinyASR (optional, not bundled)

Pi Nook can invoke a **user-installed** local `tinyasr` binary as the primary on-device speech-to-text engine when you configure it in Settings → Voice & Speech (or on `PATH` / `PI_NOOK_TINYASR_BIN`). No TinyASR binary, source code, or model weights are bundled or distributed with Pi Nook, and TinyASR is not an npm dependency; without it the app remains fully functional and STT reports a local setup error or falls back to local whisper.cpp if configured. Speech-to-text is fully local-only — no cloud or OpenAI-compatible STT provider exists in Pi Nook.

- Project: <https://github.com/dkaraush/tinyasr>
- Model packs: <https://huggingface.co/TelegramMessenger/TinyASR>
- License: Apache License 2.0 (see the upstream repository for the full license text and any third-party notices included in the engine or model packs, such as Silero VAD / tinylid under their respective licenses)
- Usage in Pi Nook: local subprocess only (`--model`, `--language`, `--input`, `--json`); audio never leaves the machine. Model packs are downloaded only on explicit user action from the official `TelegramMessenger/TinyASR` Hugging Face repository into the local models directory.

## whisper.cpp (optional, not bundled)

Pi Nook can invoke a **user-installed** local `whisper.cpp` binary (`whisper-cli`, `whisper` or `main`) as an optional local fallback speech-to-text engine. No whisper.cpp binary or model weights are bundled or distributed with Pi Nook, and whisper.cpp is not an npm dependency; you provide a local ggml `.bin` model path.

- Project: <https://github.com/ggml-org/whisper.cpp>
- License: MIT (Copyright (c) 2023-2026 ggml.ai and contributors)
- Usage in Pi Nook: local subprocess only (`-m`, `-f`, `-nt`, `-oj`, `-of`, optional `-l`); audio never leaves the machine.
