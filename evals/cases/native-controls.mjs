/**
 * native-controls — Pi Nook UI must not render OS-native selects or scrollbars:
 * no <select>/<option> in src, HarnessSelect listbox/option contract, and
 * harness-styled webkit scrollbars without scrollbar-width: thin / scrollbar-color.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../lib/index.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};

const SRC = path.join(ROOT, "src");
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else files.push(full);
  }
};
walk(SRC);

const relative = (file) => path.relative(ROOT, file);
const read = (file) => readFileSync(file, "utf8");
const sourceFiles = files.filter((file) => /\.(?:[cm]?[jt]sx?|css|html)$/i.test(file));

const nativeSelectHits = [];
for (const file of sourceFiles) {
  const text = read(file);
  const match = /<\s*\/?\s*(?:select|option)\b/i.exec(text);
  if (match) nativeSelectHits.push(`${relative(file)}: ${match[0]}`);
}
assert(nativeSelectHits.length === 0, "native <select>/<option> elements remain in src: " + nativeSelectHits.join(", "));

const thinOrColorHits = [];
const scrollbarWidthValues = [];
for (const file of sourceFiles) {
  const text = read(file);
  if (/scrollbar-width\s*:\s*thin\b/i.test(text)) thinOrColorHits.push(`${relative(file)}: scrollbar-width: thin`);
  if (/scrollbar-color\s*:/i.test(text)) thinOrColorHits.push(`${relative(file)}: scrollbar-color`);
  for (const match of text.matchAll(/scrollbar-width\s*:\s*([^;]+);/gi)) {
    scrollbarWidthValues.push({ file: relative(file), value: match[1].trim() });
  }
}
assert(thinOrColorHits.length === 0, "native scrollbar overrides remain: " + thinOrColorHits.join(", "));
assert(
  scrollbarWidthValues.length > 0 && scrollbarWidthValues.every((entry) => entry.value === "none"),
  "scrollbar-width is only used intentionally as none: " + JSON.stringify(scrollbarWidthValues),
);

const baseCss = read(path.join(SRC, "styles", "base.css"));
const signatureCss = read(path.join(SRC, "styles", "signature.css"));
const appCss = read(path.join(SRC, "styles", "app.css"));
assert(/::-webkit-scrollbar\s*\{[^}]*width\s*:\s*10px/i.test(baseCss), "base.css keeps global thin dark scrollbar width");
assert(/::-webkit-scrollbar-track\s*\{[^}]*background\s*:\s*transparent/i.test(baseCss), "base.css keeps transparent scrollbar track");
assert(/::-webkit-scrollbar-thumb\s*\{[^}]*border-radius\s*:\s*999px/i.test(baseCss), "base.css keeps rounded harness scrollbar thumb");
assert(
  /::-webkit-scrollbar-button\s*\{[^}]*width\s*:\s*0;[^}]*height\s*:\s*0;[^}]*display\s*:\s*none;/is.test(baseCss),
  "base.css suppresses native scrollbar buttons (arrows)",
);
assert(/::-webkit-scrollbar-corner\s*\{[^}]*background\s*:\s*transparent/i.test(baseCss), "base.css hides scrollbar corner");
assert(/\.thinking-body\s*\{[^}]*\}/.test(signatureCss), "signature.css still styles .thinking-body");
assert(!/\.thinking-body\s*\{[^}]*scrollbar-width\s*:\s*thin/s.test(signatureCss), ".thinking-body does not disable webkit scrollbar styling");
assert(!/\.composer-attachments\s*\{[^}]*scrollbar-width\s*:\s*thin/s.test(signatureCss), ".composer-attachments does not disable webkit scrollbar styling");
assert(/scrollbar-width\s*:\s*none/.test(appCss), "app.css keeps intentional scrollbar-width: none hides");
assert(/scrollbar-width\s*:\s*none/.test(signatureCss), "signature.css keeps intentional scrollbar-width: none hides");
const accessibilityCss = read(path.join(SRC, "styles", "accessibility.css"));
assert(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(accessibilityCss), "accessibility.css has no native scrollbar overrides");
assert(/::-webkit-scrollbar|overflow-y\s*:\s*auto/.test(accessibilityCss), "accessibility.css relies on harness webkit scrollbar styling for reader scroll");

const harnessPath = path.join(SRC, "components", "HarnessSelect.tsx");
const harness = read(harnessPath);
assert(/export function HarnessSelect\b/.test(harness), "HarnessSelect component is exported");
assert(/export interface HarnessSelectOption\b/.test(harness), "HarnessSelectOption type is exported");
assert(/export interface HarnessSelectProps\b/.test(harness), "HarnessSelectProps type is exported");
assert(/import \{ createPortal \} from "react-dom"/.test(harness), "HarnessSelect renders its menu through a portal");
assert(/role="listbox"/.test(harness) && /role="option"/.test(harness), "HarnessSelect uses listbox/option roles");
assert(/aria-selected=/.test(harness), "HarnessSelect exposes aria-selected on options");
assert(/aria-haspopup="listbox"/.test(harness) && /aria-expanded=\{open\}/.test(harness), "HarnessSelect trigger exposes expanded/haspopup state");
assert(/aria-controls=/.test(harness) && /aria-activedescendant=/.test(harness), "HarnessSelect wires aria-controls/activedescendant");
assert(/IconChevronDown/.test(harness) && /IconCheck/.test(harness), "HarnessSelect uses Tabler chevron/check icons");
assert(/Escape/.test(harness) && /ArrowDown/.test(harness) && /ArrowUp/.test(harness) && /Home/.test(harness) && /End/.test(harness), "HarnessSelect handles keyboard navigation");
assert(/\.harness-select-menu/.test(appCss) && /\.harness-select-option/.test(appCss) && /\.harness-select-trigger/.test(appCss), "HarnessSelect styles are present in app.css");
assert(/\.harness-select-menu\s*\{[^}]*position\s*:\s*fixed/s.test(appCss), "HarnessSelect menu uses fixed positioning to avoid clipping");

const selectSites = [
  ["src/components/BrowserSettingsSection.tsx", 1, ["browser-settings-select"]],
  ["src/components/ProfilesModal.tsx", 1, ["profiles-clone-select"]],
  ["src/components/ProviderHub.tsx", 2, ["apiProtocol", "defaultModel"]],
  ["src/components/Panels.tsx", 1, ["select-input"]],
  ["src/components/PermissionPrompt.tsx", 1, ["permission-preset-select"]],
  ["src/components/permissions/BashPresetsSection.tsx", 1, ["perm-rule-decision"]],
  ["src/components/permissions/ToolRulesSection.tsx", 1, ["perm-add-tool-decision"]],
  ["src/components/RecallModal.tsx", 2, ["recall-filter-select", "data-recall-filter"]],
  ["src/components/SwarmPanel.tsx", 2, ["Compare agent A", "Compare agent B"]],
  ["src/components/VoiceSettings.tsx", 2, ["voice-language-select", "voice-provider-select"]],
];
let totalSites = 0;
for (const [file, expected, tokens] of selectSites) {
  const text = read(path.join(ROOT, file));
  const count = (text.match(/<HarnessSelect\b/g) || []).length;
  totalSites += count;
  assert(count === expected, `${file} uses HarnessSelect ${expected} time(s), found ${count}`);
  for (const token of tokens) assert(text.includes(token), `${file} preserves selector token ${token}`);
}
assert(totalSites === 14, "all 14 native select sites were replaced: " + totalSites);

console.log("NATIVE_CONTROLS_OK");
