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

// Shared interaction primitives: accent buttons, HarnessSelect default skin, logical
// RTL toggle/menu shortcuts and ConfirmDialog extension hooks stay present.
const btnAccentRule = appCss.match(/\.btn-accent\s*\{([^}]*)\}/);
assert(
  btnAccentRule && /background\s*:\s*var\(--primary-gradient\)/.test(btnAccentRule[1]) && /color\s*:\s*var\(--on-primary-gradient/.test(btnAccentRule[1]),
  ".btn-accent is defined in app.css with the accent gradient and contrast ink",
);
assert(/\.btn-accent:hover:not\(:disabled\)/.test(appCss), ".btn-accent has a hover state");
assert(/\.btn-accent:disabled/.test(appCss), ".btn-accent has a disabled state");
assert(/\.btn-accent:focus-visible/.test(appCss), ".btn-accent has a focus-visible state");
assert(
  /button:where\(\.harness-select-trigger\)\s*\{[^}]*background\s*:\s*var\(--input-bg\)/s.test(appCss),
  "app.css gives .harness-select-trigger a low-specificity default token-based skin",
);
assert(
  /button:where\(\.harness-select-trigger:hover:not\(:disabled\)\)/.test(appCss),
  "HarnessSelect default trigger hover skin stays low-specificity so per-site classes override it",
);
assert(
  /button:where\(\.harness-select-trigger:disabled\)/.test(appCss) &&
    /button:where\(\.harness-select-trigger:focus-visible\)/.test(appCss),
  "HarnessSelect disabled/focus-visible skin keeps the same low-specificity :where form",
);
assert(
  !/\bbutton\.harness-select-trigger\b/.test(appCss),
  "no higher-specificity button.harness-select-trigger skin selector remains in app.css",
);
assert(/harness-select harness-select-trigger/.test(harness), "HarnessSelect trigger carries the harness-select class alongside harness-select-trigger");
const modelRouterCss = read(path.join(SRC, "styles", "model-router.css"));
assert(
  /\.model-router-settings\s+\.harness-select\s*\{/.test(modelRouterCss) && /harness-select harness-select-trigger/.test(harness),
  "model-router .harness-select wrapper selector is backed by the HarnessSelect class",
);
const toggleRule = appCss.match(/\.toggle span\s*\{([^}]*)\}/);
assert(
  toggleRule && /inset-inline-start\s*:/.test(toggleRule[1]) && !/(?:^|[;{\s])left\s*:/.test(toggleRule[1]),
  ".toggle knob uses logical inset-inline-start instead of physical left",
);
const toggleOnRule = appCss.match(/\.toggle\.is-on span\s*\{([^}]*)\}/);
assert(
  toggleOnRule && /inset-inline-start\s*:/.test(toggleOnRule[1]) && !/translateX\s*\(/.test(toggleOnRule[1]),
  ".toggle on-state mirrors via logical inset instead of physical translateX",
);
const menuShortcutRule = appCss.match(/\.menu-shortcut\s*\{([^}]*)\}/);
assert(
  menuShortcutRule && /margin-inline-start\s*:\s*auto/.test(menuShortcutRule[1]) && /padding-inline-start\s*:\s*12px/.test(menuShortcutRule[1]),
  ".menu-shortcut uses logical margin-inline-start/padding-inline-start",
);
assert(
  !/\.menu-shortcut\s*\{[^}]*margin-left|\.menu-shortcut\s*\{[^}]*padding-left/s.test(appCss),
  ".menu-shortcut has no physical left margin/padding",
);

// Static computed-specificity checks: the default trigger skin must stay below single-class site skins.
const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const specificityOf = (selector) => {
  let cleaned = "";
  let index = 0;
  while (index < selector.length) {
    if (selector.startsWith(":where(", index)) {
      let depth = 1;
      index += ":where(".length;
      while (index < selector.length && depth > 0) {
        if (selector[index] === "(") depth += 1;
        else if (selector[index] === ")") depth -= 1;
        index += 1;
      }
      cleaned += " ";
    } else {
      cleaned += selector[index];
      index += 1;
    }
  }
  const ids = (cleaned.match(/#[\w-]+/g) || []).length;
  const classes = (cleaned.match(/\.[\w-]+/g) || []).length + (cleaned.match(/\[[^\]]*\]/g) || []).length;
  const pseudos = cleaned.match(/::?[a-zA-Z-]+/g) || [];
  const pseudoClasses = pseudos.filter((token) => !token.startsWith("::")).length;
  const pseudoElements = pseudos.filter((token) => token.startsWith("::")).length;
  const elements = (cleaned.match(/(?:^|[\s>+~,(])([a-zA-Z][a-zA-Z0-9-]*)/g) || []).length;
  return [ids, classes + pseudoClasses, elements + pseudoElements];
};
const appCssNoComments = stripCssComments(appCss);
const harnessButtonRules = [...appCssNoComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter((match) => match[1].includes(".harness-select-trigger") && /(?:^|[\s,>+~])button(?=[.:\s,{])/.test(match[1]))
  .map((match) => match[1].trim().replace(/\s+/g, " "));
assert(harnessButtonRules.length >= 4, "HarnessSelect button skin defines base + hover/disabled/focus-visible rules");
for (const selector of harnessButtonRules) {
  const [ids, classes, elements] = specificityOf(selector);
  assert(
    ids === 0 && classes === 0 && elements <= 1,
    `HarnessSelect skin selector must stay (0,0,1) or lower, got (${ids},${classes},${elements}): ${selector}`,
  );
}
const skinSpecificity = specificityOf("button:where(.harness-select-trigger)");
assert(skinSpecificity.join(",") === "0,0,1", "HarnessSelect base skin computed specificity is (0,0,1): " + skinSpecificity.join(","));
for (const siteSelector of [".text-input", ".select-input", ".recall-filter-select", ".stage-label-input", ".perm-add-tool-decision"]) {
  const siteSpecificity = specificityOf(siteSelector);
  assert(
    siteSpecificity[0] === 0 && siteSpecificity[1] >= 1 && siteSpecificity[2] >= 0,
    `${siteSelector} computed specificity beats the HarnessSelect default skin (${siteSpecificity.join(",")} vs ${skinSpecificity.join(",")})`,
  );
}

// All-stylesheet RTL check: later physical .menu-shortcut overrides must be reset by rtl.css.
const mainTsx = read(path.join(SRC, "main.tsx"));
const styleOrder = [...mainTsx.matchAll(/import "\.\/styles\/([^"]+)"/g)].map((match) => match[1]);
const appSheetIndex = styleOrder.indexOf("app.css");
const rtlSheetIndex = styleOrder.indexOf("rtl.css");
assert(appSheetIndex >= 0 && rtlSheetIndex > appSheetIndex, "main.tsx loads rtl.css after app.css");
const rtlCss = read(path.join(SRC, "styles", "rtl.css"));
const physicalMenuProps = [];
for (const sheet of styleOrder) {
  const sheetIndex = styleOrder.indexOf(sheet);
  const css = stripCssComments(read(path.join(SRC, "styles", sheet)));
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/\.menu-shortcut\b/.test(match[1])) continue;
    for (const prop of ["margin-left", "padding-left", "margin-right", "padding-right"]) {
      if (new RegExp(`(?:^|[;{\\s])${prop}\\s*:`).test(match[2])) physicalMenuProps.push({ sheet, sheetIndex, prop });
    }
  }
}
const rtlMenuRule = rtlCss.match(/\[dir="rtl"\]\s*\.menu-shortcut\s*\{([^}]*)\}/);
assert(rtlMenuRule, "rtl.css defines a [dir=rtl] .menu-shortcut override");
assert(/margin-inline-start\s*:\s*auto/.test(rtlMenuRule[1]), "rtl.css restores logical margin-inline-start:auto on .menu-shortcut");
assert(
  physicalMenuProps.some((entry) => entry.sheet === "signature.css" && entry.prop === "margin-left"),
  "all-stylesheet scan finds the signature.css physical .menu-shortcut margin-left override",
);
for (const entry of physicalMenuProps) {
  if (entry.sheetIndex === rtlSheetIndex) continue;
  assert(
    entry.sheetIndex <= rtlSheetIndex,
    `${entry.sheet} loads after rtl.css and re-introduces physical .menu-shortcut ${entry.prop}`,
  );
  if (entry.sheetIndex > appSheetIndex) {
    assert(
      new RegExp(`(?:^|[;{\\s])${entry.prop}\\s*:\\s*0`).test(rtlMenuRule[1]),
      `rtl.css resets physical ${entry.prop} from ${entry.sheet} on .menu-shortcut`,
    );
  }
}
const presetRtlRule = rtlCss.match(/\[dir="rtl"\]\s*\.perm-preset-toggle\s+span\s*\{([^}]*)\}/);
assert(
  presetRtlRule && /inset-inline-start\s*:\s*2px/.test(presetRtlRule[1]) && /left\s*:\s*auto/.test(presetRtlRule[1]),
  "rtl.css mirrors the .perm-preset-toggle knob geometry",
);
const presetOnRtlRule = rtlCss.match(/\[dir="rtl"\]\s*\.perm-preset-toggle\.is-on\s+span\s*\{([^}]*)\}/);
assert(
  presetOnRtlRule && /translateX\(\s*-11px\s*\)/.test(presetOnRtlRule[1]),
  "rtl.css reverses the .perm-preset-toggle on-state translation",
);
const confirmSrc = read(path.join(SRC, "components", "ConfirmDialog.tsx"));
assert(/export interface ConfirmDialogProps\b/.test(confirmSrc), "ConfirmDialogProps is exported");
assert(/dialogClassName\?:/.test(confirmSrc) && /overlayClassName\?:/.test(confirmSrc), "ConfirmDialog exposes class passthrough hooks");
assert(/role="alertdialog"/.test(confirmSrc) && /aria-modal="true"/.test(confirmSrc), "ConfirmDialog keeps alertdialog semantics");
assert(/initialFocusRef:\s*cancelRef/.test(confirmSrc), "ConfirmDialog keeps Cancel-first focus");

const uiIndex = read(path.join(SRC, "components", "ui", "index.ts"));
for (const name of ["EmptyState", "Field", "SearchInput", "Badge", "Checkbox", "ProgressBar", "ColorField", "RangeField"]) {
  assert(new RegExp(`export \\{[^}]*\\b${name}\\b`).test(uiIndex), `src/components/ui exports ${name}`);
}
const uiDir = path.join(SRC, "components", "ui");
const uiRawHex = [];
for (const file of files) {
  if (!file.startsWith(uiDir + path.sep) || !/\.tsx?$/i.test(file)) continue;
  if (/#[0-9a-fA-F]{3,8}\b/.test(stripCssComments(read(file)))) uiRawHex.push(relative(file));
}
assert(uiRawHex.length === 0, "src/components/ui has no raw hex color literals: " + uiRawHex.join(", "));
const colorFieldSrc = read(path.join(uiDir, "ColorField.tsx"));
assert(colorFieldSrc.includes("Use a 6-digit hex color"), "ColorField uses the generic 6-digit hex validation message");
assert(colorFieldSrc.includes("NOCTURNE_TOKEN_DEFAULTS.bg"), "ColorField invalid-color fallback uses NOCTURNE_TOKEN_DEFAULTS.bg");
assert(/const errorId = shownError \?/.test(colorFieldSrc), "ColorField allocates errorId whenever shownError renders");
const searchInputSrc = read(path.join(uiDir, "SearchInput.tsx"));
assert(!/as unknown as React\.ChangeEvent/.test(searchInputSrc), "SearchInput clear path does not fabricate a partial ChangeEvent");
assert(/dispatchEvent\(new Event\("input"/.test(searchInputSrc), "SearchInput clear dispatches a real bubbling input event");

console.log("NATIVE_CONTROLS_OK");
