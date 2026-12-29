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
