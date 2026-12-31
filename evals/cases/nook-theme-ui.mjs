/**
 * nook-theme-ui — per-profile customizable Nook colors UI: default palette on
 * `.app` + companion, inline NookThemeEditor (presets, hex validation, save,
 * reset), live `.app`/companion update, 0600 profile.json persistence,
 * per-profile isolation across create/save/live switch/switch back, and
 * 1024x600 overflow/scroll contract with zero native selects.
 */
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sleep,
  startMockProvider,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish, failures } = createReporter("nook-theme-ui");
const temp = makeTempEnv("pi-nook-nook-theme-ui-");
const logs = [];
const shots = [];
let mock;
let app;

const appConfigDir = path.join(temp.xdg, "pi-nook");
const profilesRoot = path.join(appConfigDir, "profiles");
const prefsFile = path.join(appConfigDir, "prefs.json");
const presetsFile = path.join(appConfigDir, "nook-presets.json");
const defaultProfileFile = path.join(temp.agentDir, "profile.json");
const tideProfileFile = path.join(profilesRoot, "tide-persona", "profile.json");

const defaultEditorSelector = '.nook-theme-editor[data-nook-editor-profile="default"]';
const tideEditorSelector = '.nook-theme-editor[data-nook-editor-profile="tide-persona"]';
const bodyHexSelector = `${defaultEditorSelector} [data-nook-field="primary"] .nook-color-hex`;
const tideTheme = { primary: "#9ff0e6", secondary: "#62c9ff", accent: "#6f8dff", eyes: "#061123" };
const emberTheme = { primary: "#ffd08a", secondary: "#ff9d76", accent: "#ff7f9e", eyes: "#1a1020" };

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

function modeOf(file) {
  return statSync(file).mode & 0o777;
}

async function shot(name) {
  const file = artifactPath(name);
  await app.screenshot(file);
  shots.push(file);
  console.log("ARTIFACT", file);
  return file;
}

async function setInput(selector, value) {
  const changed = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  await sleep(60);
  return changed;
}

async function nookState() {
  return app.evaluate(`(() => {
    const root = document.querySelector(".app");
    const companion = document.querySelector(".nook-companion");
    const body = companion ? companion.querySelector(".nook-body") : null;
    const eye = companion ? companion.querySelector(".nook-eye") : null;
    const bgOf = (el) => {
      if (!el) return "";
      const cs = getComputedStyle(el);
      return (cs.backgroundImage && cs.backgroundImage !== "none" ? cs.backgroundImage + " " : "") + cs.backgroundColor;
    };
    const cs = root ? getComputedStyle(root) : null;
    return {
      exists: Boolean(root),
      profile: root ? root.getAttribute("data-nook-profile") : null,
      custom: root ? root.getAttribute("data-nook-custom") : null,
      primary: cs ? cs.getPropertyValue("--nook-primary").trim().toLowerCase() : "",
      secondary: cs ? cs.getPropertyValue("--nook-secondary").trim().toLowerCase() : "",
      accent: cs ? cs.getPropertyValue("--nook-accent").trim().toLowerCase() : "",
      eye: cs ? cs.getPropertyValue("--nook-eye").trim().toLowerCase() : "",
      primaryRgb: cs ? cs.getPropertyValue("--nook-primary-rgb").trim() : "",
      secondaryRgb: cs ? cs.getPropertyValue("--nook-secondary-rgb").trim() : "",
      companionExists: Boolean(companion),
      bodyBg: bgOf(body),
      eyeBg: bgOf(eye),
    };
  })()`);
}

async function previewState(profileId) {
  return app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(`.nook-theme-editor[data-nook-editor-profile="${profileId}"]`)});
    const preview = editor ? editor.querySelector(".nook-theme-preview") : null;
    const body = preview ? preview.querySelector(".nook-body") : null;
    const eye = preview ? preview.querySelector(".nook-eye") : null;
    const bgOf = (el) => {
      if (!el) return "";
      const cs = getComputedStyle(el);
      return (cs.backgroundImage && cs.backgroundImage !== "none" ? cs.backgroundImage + " " : "") + cs.backgroundColor;
    };
    return {
      exists: Boolean(editor),
      inlinePrimary: preview ? preview.style.getPropertyValue("--nook-primary").trim().toLowerCase() : "",
      computedPrimary: preview ? getComputedStyle(preview).getPropertyValue("--nook-primary").trim().toLowerCase() : "",
      bodyBg: bgOf(body),
      eyeBg: bgOf(eye),
    };
  })()`);
}

async function clickPreset(profileId, presetName) {
  const clicked = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(`.nook-theme-editor[data-nook-editor-profile="${profileId}"]`)});
    const preset = [...(editor ? editor.querySelectorAll('[role="radio"]') : [])].find((el) => (el.querySelector(".nook-preset-name")?.textContent || "").trim() === ${JSON.stringify(presetName)});
    if (!preset) return false;
    preset.click();
    return true;
  })()`);
  ok(clicked, `${presetName} preset exists in the ${profileId} Nook editor and is clicked`);
  await sleep(80);
  return clicked;
}

async function openSwitcherMenu() {
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const btn = document.querySelector(".profile-switcher-btn");
        return Boolean(btn && !btn.disabled && !document.querySelector(".profile-menu"));
      })()`),
    15000,
  );
  await app.evaluate(`document.querySelector(".profile-switcher-btn")?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.profile-menu[role="menu"]'))`), 5000);
  await sleep(150);
}

async function openProfilesModal() {
  await openSwitcherMenu();
  const clicked = await app.evaluate(`(() => {
    const footer = [...document.querySelectorAll('.profile-menu [role="menuitem"]')].find((el) => /Manage profiles/.test(el.textContent || ""));
    if (!footer) return false;
    footer.click();
    return true;
  })()`);
  ok(clicked, "Manage profiles… switcher footer opens the profiles manager");
  await waitFor(() => app.evaluate(`(document.querySelector(".modal-title")?.textContent || "").trim() === "Agent Profiles"`), 8000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector(".profiles-body")) && document.querySelectorAll(".profile-card").length > 0`), 8000);
  await sleep(200);
}

async function closeModal() {
  await app.evaluate(`document.querySelector('.modal-card button[aria-label="Close modal"]')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector(".modal-card")`), 5000);
  await sleep(120);
}

async function clickMenuItem(name) {
  const clicked = await app.evaluate(`(() => {
    const items = [...document.querySelectorAll('.profile-menu [role="menuitemradio"]')];
    const item = items.find((el) => (el.querySelector(".profile-menu-name")?.textContent || "").trim() === ${JSON.stringify(name)});
    if (!item) return false;
    item.click();
    return true;
  })()`);
  ok(clicked, `profile menu contains "${name}" and clicks it`);
  return clicked;
}

async function waitForProfileSwitch(name, meta, timeout = 30000) {
  await waitFor(
    async () => {
      const state = await app.evaluate(`(() => {
        const btn = document.querySelector(".profile-switcher-btn");
        return {
          label: (document.querySelector(".profile-switcher-label")?.textContent || "").trim(),
          meta: (document.querySelector(".profile-switcher-meta")?.textContent || "").trim(),
          disabled: Boolean(btn?.disabled),
          busy: btn?.getAttribute("aria-busy") || null,
          menu: Boolean(document.querySelector(".profile-menu")),
        };
      })()`);
      return state.label === name && state.meta === meta && !state.disabled && !state.busy && !state.menu;
    },
    timeout,
    150,
  );
  await waitReady(app, timeout);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector(".composer-input"))`), timeout);
  await sleep(250);
}

async function waitNook(expected, timeout = 30000) {
  return waitFor(async () => {
    const state = await nookState();
    if (state.profile !== expected.profile || state.custom !== expected.custom || state.primary !== expected.primary) return null;
    if (expected.companion !== false && !state.companionExists) return null;
    if (expected.bodyRgb && !state.bodyBg.includes(expected.bodyRgb)) return null;
    return state;
  }, timeout, 120);
}

async function openNookEditor(profileId) {
  const clicked = await app.evaluate(`(() => {
    const card = document.querySelector('.profile-card[data-profile-id=' + ${JSON.stringify(profileId)} + ']');
    const btn = card ? card.querySelector(".profile-nook-btn") : null;
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  ok(clicked, `${profileId} card exposes the Nook colors button and clicks it`);
  const selector = `.nook-theme-editor[data-nook-editor-profile="${profileId}"]`;
  await waitFor(() => app.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), 8000);
  await sleep(150);
}

async function main() {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);
  writeFileSync(path.join(temp.workspace, "README.md"), "# Nook theme UI fixture\n");
  const session = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "6b6b6b6b-6b6b-4b6b-8b6b-6b6b6b6b6b6b",
    prefix: "2026-03-11T00-00-00-000Z",
    turns: [{ text: "Nook theme fixture prompt", replyText: "Nook theme fixture reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: session.file, workspace: temp.workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll(".message-assistant").length > 0`), 15000);
  await waitFor(() => app.evaluate(`!document.getElementById("boot-splash")`), 6000).catch(() => {});
  await waitFor(() => app.evaluate(`(document.querySelector(".profile-switcher-label")?.textContent || "").trim() === "Default"`), 8000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector(".nook-companion .nook-body"))`), 10000);
  await sleep(250);
  await app.evaluate(`(() => { window.confirm = () => true; return true; })()`);

  // 1. Default Nocturne palette on `.app` + live companion body/eyes.
  const initial = await nookState();
  console.log("INITIAL", JSON.stringify(initial));
  const switcherExists = await app.evaluate(`Boolean(document.querySelector(".profile-switcher"))`);
  ok(switcherExists, "sidebar .profile-switcher exists");
  ok(initial.profile === "default" && initial.custom === "false", "initial .app carries data-nook-profile=default and data-nook-custom=false");
  ok(initial.primary === "#c4a7ff" && initial.secondary === "#8fb4ff" && initial.accent === "#6fd3d0" && initial.eye === "#061123", "initial CSS vars resolve to Nocturne defaults: " + JSON.stringify({ primary: initial.primary, secondary: initial.secondary, accent: initial.accent, eye: initial.eye }));
  ok(initial.primaryRgb === "196, 167, 255" && initial.secondaryRgb === "143, 180, 255", "initial rgb triplet vars resolve to Nocturne defaults");
  ok(initial.companionExists && initial.bodyBg.includes("rgb(196, 167, 255)") && initial.bodyBg.includes("rgb(143, 180, 255)") && initial.bodyBg.includes("rgb(111, 211, 208)"), "default companion body background uses the Nocturne gradient: " + initial.bodyBg);
  ok(initial.eyeBg.includes("rgb(6, 17, 35)"), "default companion eyes use rgb(6, 17, 35): " + initial.eyeBg);

  // 2. Open ProfilesModal -> Default card Nook colors editor.
  await openProfilesModal();
  await openNookEditor("default");
  const editor = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    if (!editor) return null;
    const card = editor.closest(".profile-card");
    const presets = [...editor.querySelectorAll('[role="radio"]')].map((el) => ({
      name: (el.querySelector(".nook-preset-name")?.textContent || "").trim(),
      checked: el.getAttribute("aria-checked"),
      role: el.getAttribute("role"),
    }));
    const rows = [...editor.querySelectorAll(".nook-color-row")].map((row) => ({
      field: row.getAttribute("data-nook-field"),
      label: (row.querySelector(".nook-color-label")?.textContent || "").trim(),
      textInputs: row.querySelectorAll('input[type="text"]').length,
      colorInputs: row.querySelectorAll('input[type="color"]').length,
      hexAria: row.querySelector('input[type="text"]')?.getAttribute("aria-label") || "",
      pickerAria: row.querySelector('input[type="color"]')?.getAttribute("aria-label") || "",
    }));
    return {
      ariaLabel: editor.getAttribute("aria-label") || "",
      previewFigure: Boolean(editor.querySelector(".nook-theme-preview .nook-figure")),
      presets,
      rows,
      totalInputs: editor.querySelectorAll("input").length,
      presetNameInputs: editor.querySelectorAll(".nook-preset-name-input").length,
      hexLabels: [...editor.querySelectorAll(".nook-color-hex")].map((el) => el.getAttribute("aria-label")),
      pickerLabels: [...editor.querySelectorAll(".nook-color-input")].map((el) => el.getAttribute("aria-label")),
      nativeSelects: document.querySelectorAll(".modal-card select, .modal-card option").length,
      docNativeSelects: document.querySelectorAll("select, option").length,
      saveDisabled: Boolean(editor.querySelector(".nook-editor-save")?.disabled),
      resetDisabled: Boolean(editor.querySelector(".nook-editor-reset")?.disabled),
      cardId: card ? card.getAttribute("data-profile-id") : null,
      inProfilesList: Boolean(editor.closest(".profiles-list")),
    };
  })()`);
  console.log("EDITOR", JSON.stringify(editor));
  ok(Boolean(editor) && /Nook colors/i.test(editor.ariaLabel), "NookThemeEditor opens with aria-label containing Nook colors: " + editor?.ariaLabel);
  ok(editor.previewFigure, "editor preview renders .nook-theme-preview .nook-figure");
  ok(editor.presets.length === 5 && editor.presets.every((p) => p.role === "radio"), "editor renders 5 preset role=radio buttons");
  ok(JSON.stringify(editor.presets.map((p) => p.name)) === JSON.stringify(["Nocturne", "Ember", "Tide", "Moss", "Sakura"]), "presets are Nocturne/Ember/Tide/Moss/Sakura: " + JSON.stringify(editor.presets.map((p) => p.name)));
  ok(editor.presets[0].checked === "true" && editor.presets.slice(1).every((p) => p.checked === "false"), "Nocturne preset is aria-checked=true initially, others false");
  ok(editor.rows.length === 4 && JSON.stringify(editor.rows.map((r) => r.label)) === JSON.stringify(["Body", "Mid", "Accent", "Eyes"]), "4 .nook-color-row rows labelled Body/Mid/Accent/Eyes: " + JSON.stringify(editor.rows.map((r) => r.label)));
  ok(editor.rows.every((r) => r.textInputs === 1 && r.colorInputs === 1), "each color row has one color input and one hex input");
  ok(JSON.stringify(editor.hexLabels) === JSON.stringify(["Body hex color", "Mid hex color", "Accent hex color", "Eyes hex color"]), "hex inputs expose Body/Mid/Accent/Eyes hex color aria-labels: " + JSON.stringify(editor.hexLabels));
  ok(JSON.stringify(editor.pickerLabels) === JSON.stringify(["Body color picker", "Mid color picker", "Accent color picker", "Eyes color picker"]), "color pickers expose Body/Mid/Accent/Eyes color picker aria-labels: " + JSON.stringify(editor.pickerLabels));
  ok(editor.totalInputs === 9 && editor.presetNameInputs === 1, "editor renders 9 inputs (4 color + 4 hex + 1 preset name): " + editor.totalInputs);
  ok(editor.nativeSelects === 0 && editor.docNativeSelects === 0, "zero native select/option controls inside modal while editor is open");
  ok(editor.resetDisabled === true, "Reset is disabled for a profile with the default palette");
  ok(editor.cardId === "default" && editor.inProfilesList, "editor is rendered inline inside the Default card within .profiles-list");

  // 3. Ember preset updates the preview draft only, then Save applies live + persists.
  await clickPreset("default", "Ember");
  await waitFor(async () => {
    const p = await previewState("default");
    return p.computedPrimary === "#ffd08a" && p.bodyBg.includes("rgb(255, 208, 138)");
  }, 5000);
  const emberPreview = await previewState("default");
  console.log("EMBER_PREVIEW", JSON.stringify(emberPreview));
  ok(emberPreview.inlinePrimary === "#ffd08a" && emberPreview.computedPrimary === "#ffd08a", "Ember preset sets preview wrapper --nook-primary to #ffd08a");
  ok(emberPreview.bodyBg.includes("rgb(255, 208, 138)") && emberPreview.bodyBg.includes("rgb(255, 157, 118)") && emberPreview.bodyBg.includes("rgb(255, 127, 158)"), "preview .nook-body background reflects Ember before saving: " + emberPreview.bodyBg);
  ok(emberPreview.eyeBg.includes("rgb(26, 16, 32)"), "preview .nook-eye reflects Ember eyes before saving: " + emberPreview.eyeBg);
  const beforeSave = await nookState();
  ok(beforeSave.profile === "default" && beforeSave.custom === "false" && beforeSave.primary === "#c4a7ff" && beforeSave.bodyBg.includes("rgb(196, 167, 255)"), "active .app and companion stay Nocturne while the Ember draft is unsaved");
  const emberChecked = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    return [...(editor ? editor.querySelectorAll('[role="radio"]') : [])].filter((el) => el.getAttribute("aria-checked") === "true").map((el) => (el.querySelector(".nook-preset-name")?.textContent || "").trim());
  })()`);
  ok(JSON.stringify(emberChecked) === JSON.stringify(["Ember"]), "Ember becomes the checked preset: " + JSON.stringify(emberChecked));

  await app.evaluate(`document.querySelector(${JSON.stringify(`${defaultEditorSelector} .nook-editor-save`)})?.click()`);
  await waitFor(async () => {
    const state = await nookState();
    return state.custom === "true" && state.primary === "#ffd08a";
  }, 8000);
  const afterSave = await nookState();
  console.log("AFTER_SAVE", JSON.stringify(afterSave));
  ok(afterSave.profile === "default" && afterSave.custom === "true", "Save sets .app data-nook-custom=true for the active profile");
  ok(afterSave.primary === "#ffd08a" && afterSave.secondary === "#ff9d76" && afterSave.accent === "#ff7f9e" && afterSave.eye === "#1a1020", "Save applies Ember CSS vars to .app");
  ok(afterSave.primaryRgb === "255, 208, 138" && afterSave.secondaryRgb === "255, 157, 118", "Save updates rgb triplet vars");
  ok(afterSave.bodyBg.includes("rgb(255, 208, 138)") && afterSave.bodyBg.includes("rgb(255, 157, 118)") && afterSave.bodyBg.includes("rgb(255, 127, 158)"), "live .nook-companion .nook-body background switches to Ember: " + afterSave.bodyBg);
  ok(afterSave.eyeBg.includes("rgb(26, 16, 32)"), "live .nook-companion eyes switch to Ember: " + afterSave.eyeBg);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.profile-card[data-profile-id="default"] .profile-nook-pill.is-accent'))`), 5000);
  const defaultCardAfterSave = await app.evaluate(`(() => {
    const card = document.querySelector('.profile-card[data-profile-id="default"]');
    return {
      pill: (card?.querySelector(".profile-nook-pill")?.textContent || "").trim(),
      inlinePrimary: card ? card.style.getPropertyValue("--nook-primary").trim().toLowerCase() : "",
      computedPrimary: card ? getComputedStyle(card).getPropertyValue("--nook-primary").trim().toLowerCase() : "",
      resetDisabled: Boolean(document.querySelector(${JSON.stringify(`${defaultEditorSelector} .nook-editor-reset`)})?.disabled),
    };
  })()`);
  console.log("DEFAULT_CARD", JSON.stringify(defaultCardAfterSave));
  ok(defaultCardAfterSave.pill === "nook: custom", "Default card pill switches to nook: custom: " + defaultCardAfterSave.pill);
  ok(defaultCardAfterSave.computedPrimary === "#ffd08a" && defaultCardAfterSave.inlinePrimary === "#ffd08a", "Default card inline palette style updates to Ember");
  ok(defaultCardAfterSave.resetDisabled === false, "Reset becomes enabled once the profile has a custom palette");
  await waitFor(() => existsSync(defaultProfileFile) && readJson(defaultProfileFile).nook?.primary === "#ffd08a", 5000);
  const defaultMeta = readJson(defaultProfileFile);
  ok(JSON.stringify(defaultMeta.nook) === JSON.stringify(emberTheme), "profile.json persists the normalized Ember palette: " + JSON.stringify(defaultMeta.nook));
  ok(modeOf(defaultProfileFile) === 0o600, "profile.json is written with 0600 mode: " + modeOf(defaultProfileFile).toString(8));
  await shot("nook-profile-editor.png");

  // 3b. Custom presets: save current draft as a named preset, reload, apply, keyboard nav and delete.
  const presetFormState = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    const form = editor ? editor.querySelector(".nook-preset-form") : null;
    const input = form ? form.querySelector(".nook-preset-name-input") : null;
    const add = form ? form.querySelector(".nook-preset-add-btn") : null;
    return {
      formExists: Boolean(form),
      inputAria: input ? input.getAttribute("aria-label") : "",
      placeholder: input ? input.getAttribute("placeholder") : "",
      maxLength: input ? input.getAttribute("maxlength") : null,
      addExists: Boolean(add),
      addText: (add?.textContent || "").trim(),
      addDisabled: Boolean(add?.disabled),
      customCount: editor ? editor.querySelectorAll(".nook-preset-wrap .nook-preset.is-custom").length : 0,
      builtInCount: editor ? editor.querySelectorAll('[role="radio"]:not(.is-custom)').length : 0,
      nestedButtons: editor ? editor.querySelectorAll("button button").length : 0,
    };
  })()`);
  console.log("PRESET_FORM", JSON.stringify(presetFormState));
  ok(presetFormState.formExists, "custom preset form (.nook-preset-form) exists in the Nook editor");
  ok(presetFormState.inputAria === "Preset name" && /Save current colors as preset/.test(presetFormState.placeholder) && presetFormState.maxLength === "40", "preset name input exposes aria-label Preset name, placeholder and maxLength 40: " + JSON.stringify(presetFormState));
  ok(presetFormState.addExists && /Save preset/.test(presetFormState.addText) && presetFormState.addDisabled === true, "Save preset button exists and is disabled while the name is empty");
  ok(presetFormState.customCount === 0 && presetFormState.builtInCount === 5, "no custom presets initially; five built-in radios remain");
  ok(presetFormState.nestedButtons === 0, "no nested buttons inside the editor");

  await clickPreset("default", "Sakura");
  await waitFor(async () => {
    const p = await previewState("default");
    return p.computedPrimary === "#ffd0e8";
  }, 5000);
  const changedPresetBody = await setInput(bodyHexSelector, "#12ab34");
  ok(changedPresetBody, "Body hex input accepts #12ab34 for the custom preset draft");
  await waitFor(async () => {
    const p = await previewState("default");
    return p.computedPrimary === "#12ab34";
  }, 3000);
  const customTheme = { primary: "#12ab34", secondary: "#ff9ec7", accent: "#c4a7ff", eyes: "#190d1a" };
  const typedPresetName = await setInput(`${defaultEditorSelector} .nook-preset-name-input`, "My Sunset");
  ok(typedPresetName, "preset name input accepts My Sunset");
  await waitFor(
    () => app.evaluate(`(() => {
      const add = document.querySelector(${JSON.stringify(`${defaultEditorSelector} .nook-preset-add-btn`)});
      return Boolean(add && !add.disabled);
    })()`),
    4000,
  );
  await app.evaluate(`document.querySelector(${JSON.stringify(`${defaultEditorSelector} .nook-preset-add-btn`)})?.click()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
        const custom = [...(editor ? editor.querySelectorAll(".nook-preset-wrap .nook-preset.is-custom") : [])].find((el) => (el.querySelector(".nook-preset-name")?.textContent || "").trim() === "My Sunset");
        return Boolean(custom && custom.getAttribute("aria-checked") === "true");
      })()`),
    8000,
  );
  await waitFor(
    () => app.evaluate(`[...document.querySelectorAll(".toast-text")].some((el) => (el.textContent || "").includes("Preset saved: My Sunset"))`),
    4000,
  ).catch(() => {});
  const customState = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    const radios = [...(editor ? editor.querySelectorAll('[role="radio"]') : [])];
    const customRadios = radios.filter((el) => el.classList.contains("is-custom"));
    const custom = customRadios.find((el) => (el.querySelector(".nook-preset-name")?.textContent || "").trim() === "My Sunset");
    const wrap = custom ? custom.closest(".nook-preset-wrap") : null;
    const remove = wrap ? wrap.querySelector(".nook-preset-remove") : null;
    const nameInput = editor ? editor.querySelector(".nook-preset-name-input") : null;
    const addBtn = editor ? editor.querySelector(".nook-preset-add-btn") : null;
    const root = document.querySelector(".app");
    return {
      builtInNames: radios.filter((el) => !el.classList.contains("is-custom")).map((el) => (el.querySelector(".nook-preset-name")?.textContent || "").trim()),
      customNames: customRadios.map((el) => (el.querySelector(".nook-preset-name")?.textContent || "").trim()),
      customChecked: custom ? custom.getAttribute("aria-checked") : null,
      customBadge: custom ? (custom.querySelector(".nook-preset-custom-badge")?.textContent || "").trim() : "",
      customTitle: custom ? custom.getAttribute("title") : "",
      removeAria: remove ? remove.getAttribute("aria-label") : "",
      removeTitle: remove ? remove.getAttribute("title") : "",
      removeInWrap: Boolean(remove && wrap && remove.parentElement === wrap && custom.parentElement === wrap),
      removeSibling: Boolean(remove && custom && remove !== custom),
      removeTabIndex: remove ? remove.tabIndex : -1,
      nameValue: nameInput ? nameInput.value : "",
      addDisabled: Boolean(addBtn?.disabled),
      checkedNames: radios.filter((el) => el.getAttribute("aria-checked") === "true").map((el) => (el.querySelector(".nook-preset-name")?.textContent || "").trim()),
      nestedButtons: editor ? editor.querySelectorAll("button button").length : 0,
      toastError: Boolean(document.querySelector(".toast-error")),
      activeProfile: {
        custom: root ? root.getAttribute("data-nook-custom") : null,
        primary: root ? getComputedStyle(root).getPropertyValue("--nook-primary").trim().toLowerCase() : "",
      },
    };
  })()`);
  console.log("CUSTOM_PRESET", JSON.stringify(customState));
  ok(JSON.stringify(customState.builtInNames) === JSON.stringify(["Nocturne", "Ember", "Tide", "Moss", "Sakura"]), "built-in presets stay first and intact after saving a custom preset: " + JSON.stringify(customState.builtInNames));
  ok(JSON.stringify(customState.customNames) === JSON.stringify(["My Sunset"]), "custom preset My Sunset appears in the radiogroup");
  ok(customState.customChecked === "true" && JSON.stringify(customState.checkedNames) === JSON.stringify(["My Sunset"]), "saved custom preset becomes the checked radio: " + JSON.stringify(customState.checkedNames));
  ok(customState.customBadge === "Custom" && /custom preset/i.test(customState.customTitle), "custom preset shows the Custom badge and title");
  ok(customState.removeAria === "Delete preset My Sunset" && customState.removeTitle === "Delete preset", "custom preset exposes a Delete preset My Sunset button: " + customState.removeAria);
  ok(customState.removeInWrap && customState.removeSibling && customState.nestedButtons === 0 && customState.removeTabIndex >= 0, "delete button is a focusable sibling inside .nook-preset-wrap, never nested in the radio");
  ok(customState.nameValue === "" && customState.addDisabled === true, "preset name input clears and Save preset disables after saving");
  ok(customState.activeProfile.custom === "true" && customState.activeProfile.primary === "#ffd08a", "saving a custom preset does not change the profile's saved palette: " + JSON.stringify(customState.activeProfile));
  ok(customState.toastError === false, "no error toasts after saving a custom preset");
  await shot("nook-custom-preset.png");
  await waitFor(() => existsSync(presetsFile), 5000);
  const presetsDisk = readJson(presetsFile);
  console.log("PRESETS_DISK", JSON.stringify(presetsDisk));
  ok(presetsDisk.version === 1 && Array.isArray(presetsDisk.presets) && presetsDisk.presets.length === 1, "nook-presets.json stores version 1 with one custom preset");
  ok(presetsDisk.presets[0].id === "nook-my-sunset" && presetsDisk.presets[0].name === "My Sunset", "nook-presets.json preset has slug id nook-my-sunset and name My Sunset: " + JSON.stringify(presetsDisk.presets[0]));
  ok(JSON.stringify(presetsDisk.presets[0].theme) === JSON.stringify(customTheme), "nook-presets.json stores normalized custom theme colors: " + JSON.stringify(presetsDisk.presets[0].theme));
  ok(modeOf(presetsFile) === 0o600, "nook-presets.json is written with 0600 mode: " + modeOf(presetsFile).toString(8));
  ok(!/secret|token|api[_-]?key|password/i.test(readFileSync(presetsFile, "utf8")), "nook-presets.json stores no secrets");

  // Reopen the editor: the global preset library is loaded from disk and can be applied without saving the profile.
  await closeModal();
  await openProfilesModal();
  await openNookEditor("default");
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
        const custom = editor ? editor.querySelector(".nook-preset-wrap .nook-preset.is-custom") : null;
        return Boolean(custom && (custom.querySelector(".nook-preset-name")?.textContent || "").trim() === "My Sunset");
      })()`),
    8000,
  );
  const reopenedCustom = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    const custom = editor ? editor.querySelector(".nook-preset-wrap .nook-preset.is-custom") : null;
    return {
      exists: Boolean(custom),
      checked: custom ? custom.getAttribute("aria-checked") : null,
      customCount: editor ? editor.querySelectorAll(".nook-preset-wrap .nook-preset.is-custom").length : 0,
      totalRadios: editor ? editor.querySelectorAll('[role="radio"]').length : 0,
    };
  })()`);
  console.log("REOPENED_CUSTOM", JSON.stringify(reopenedCustom));
  ok(reopenedCustom.exists && reopenedCustom.customCount === 1 && reopenedCustom.totalRadios === 6, "reopened editor reloads the custom preset from nook-presets.json: " + JSON.stringify(reopenedCustom));
  ok(reopenedCustom.checked === "false", "custom preset is not checked when the saved profile palette is Ember");

  await clickPreset("default", "My Sunset");
  await waitFor(async () => {
    const p = await previewState("default");
    return p.computedPrimary === "#12ab34";
  }, 5000);
  const appliedCustom = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    const custom = editor ? editor.querySelector(".nook-preset-wrap .nook-preset.is-custom") : null;
    const root = document.querySelector(".app");
    return {
      checked: custom ? custom.getAttribute("aria-checked") : null,
      appCustom: root ? root.getAttribute("data-nook-custom") : null,
      appPrimary: root ? getComputedStyle(root).getPropertyValue("--nook-primary").trim().toLowerCase() : "",
    };
  })()`);
  console.log("APPLIED_CUSTOM", JSON.stringify(appliedCustom));
  ok(appliedCustom.checked === "true", "clicking the custom preset sets it aria-checked=true in the draft");
  ok(appliedCustom.appCustom === "true" && appliedCustom.appPrimary === "#ffd08a", "clicking a custom preset does not auto-save the profile palette (still Ember #ffd08a): " + JSON.stringify(appliedCustom));

  // Arrow navigation across the radiogroup skips the delete button and lands on the previous radio.
  const keyNav = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    const custom = editor ? editor.querySelector(".nook-preset-wrap .nook-preset.is-custom") : null;
    if (!custom) return null;
    custom.focus();
    custom.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    const active = document.activeElement;
    return {
      tag: active ? active.tagName : "",
      role: active ? active.getAttribute("role") : null,
      name: active ? (active.querySelector(".nook-preset-name")?.textContent || "").trim() : "",
      isRemove: Boolean(active && active.classList.contains("nook-preset-remove")),
    };
  })()`);
  console.log("PRESET_KEYNAV", JSON.stringify(keyNav));
  ok(Boolean(keyNav) && keyNav.role === "radio" && keyNav.name === "Sakura" && !keyNav.isRemove, "ArrowLeft from the custom preset focuses the previous radio (Sakura), skipping the delete button: " + JSON.stringify(keyNav));
  await clickPreset("default", "My Sunset");
  await waitFor(async () => {
    const p = await previewState("default");
    return p.computedPrimary === "#12ab34";
  }, 5000);

  // Delete the custom preset: radio disappears, built-ins remain, draft colors stay, file empties.
  const deletedClicked = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    const remove = editor ? editor.querySelector('.nook-preset-remove[aria-label="Delete preset My Sunset"]') : null;
    if (!remove) return false;
    remove.click();
    return true;
  })()`);
  ok(deletedClicked, "Delete preset My Sunset button exists and is clicked");
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
        if (!editor) return false;
        return editor.querySelectorAll(".nook-preset-wrap .nook-preset.is-custom").length === 0 && editor.querySelectorAll('[role="radio"]').length === 5;
      })()`),
    8000,
  );
  await waitFor(() => existsSync(presetsFile) && Array.isArray(readJson(presetsFile).presets) && readJson(presetsFile).presets.length === 0, 5000);
  await waitFor(
    () => app.evaluate(`[...document.querySelectorAll(".toast-text")].some((el) => (el.textContent || "").includes("Preset deleted"))`),
    4000,
  ).catch(() => {});
  const afterDelete = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    const radios = [...(editor ? editor.querySelectorAll('[role="radio"]') : [])];
    const preview = editor ? editor.querySelector(".nook-theme-preview") : null;
    const root = document.querySelector(".app");
    return {
      presetNames: radios.map((el) => (el.querySelector(".nook-preset-name")?.textContent || "").trim()),
      customCount: editor ? editor.querySelectorAll(".nook-preset-wrap .nook-preset.is-custom").length : 0,
      removeButtons: editor ? editor.querySelectorAll(".nook-preset-remove").length : 0,
      previewPrimary: preview ? getComputedStyle(preview).getPropertyValue("--nook-primary").trim().toLowerCase() : "",
      checkedNames: radios.filter((el) => el.getAttribute("aria-checked") === "true").map((el) => (el.querySelector(".nook-preset-name")?.textContent || "").trim()),
      appPrimary: root ? getComputedStyle(root).getPropertyValue("--nook-primary").trim().toLowerCase() : "",
      appCustom: root ? root.getAttribute("data-nook-custom") : null,
      toastError: Boolean(document.querySelector(".toast-error")),
    };
  })()`);
  console.log("AFTER_DELETE_PRESET", JSON.stringify(afterDelete));
  ok(JSON.stringify(afterDelete.presetNames) === JSON.stringify(["Nocturne", "Ember", "Tide", "Moss", "Sakura"]) && afterDelete.customCount === 0 && afterDelete.removeButtons === 0, "deleting the custom preset removes its radio + delete button and leaves the five built-ins: " + JSON.stringify(afterDelete.presetNames));
  ok(afterDelete.previewPrimary === "#12ab34" && afterDelete.checkedNames.length === 0, "deleting the active custom preset keeps the draft colors and clears the preset selection: " + JSON.stringify(afterDelete.checkedNames));
  ok(afterDelete.appPrimary === "#ffd08a" && afterDelete.appCustom === "true", "deleting a custom preset leaves the saved profile palette untouched (Ember)");
  const presetsAfterDelete = readJson(presetsFile);
  ok(presetsAfterDelete.version === 1 && Array.isArray(presetsAfterDelete.presets) && presetsAfterDelete.presets.length === 0, "nook-presets.json persists an empty presets list after delete: " + JSON.stringify(presetsAfterDelete));
  ok(afterDelete.toastError === false, "no error toasts after deleting the custom preset");

  // 4. Invalid hex disables Save; valid uppercase hex lowercases on blur and saves; Reset restores defaults.
  const changedInvalid = await setInput(bodyHexSelector, "#zzz");
  ok(changedInvalid, "Body hex input accepts the invalid draft value #zzz");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector(${JSON.stringify(`${defaultEditorSelector} .nook-color-hex.is-invalid`)}))`), 3000);
  const invalidState = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    const bodyHex = editor ? editor.querySelector('[data-nook-field="primary"] .nook-color-hex') : null;
    return {
      isInvalid: Boolean(bodyHex?.classList.contains("is-invalid")),
      ariaInvalid: bodyHex?.getAttribute("aria-invalid"),
      errorText: (editor?.querySelector(".nook-editor-error")?.textContent || "").trim(),
      errorCount: editor?.querySelectorAll(".nook-editor-error").length || 0,
      saveDisabled: Boolean(editor?.querySelector(".nook-editor-save")?.disabled),
    };
  })()`);
  console.log("INVALID", JSON.stringify(invalidState));
  ok(invalidState.isInvalid && invalidState.ariaInvalid === "true", "invalid Body hex marks the input .is-invalid with aria-invalid=true");
  ok(invalidState.errorCount === 1 && invalidState.errorText === "Use #rrggbb", "invalid Body hex shows the Use #rrggbb error text: " + JSON.stringify(invalidState.errorText));
  ok(invalidState.saveDisabled === true, "Save is disabled while the hex value is invalid");

  await app.evaluate(`document.querySelector(${JSON.stringify(bodyHexSelector)})?.focus()`);
  await setInput(bodyHexSelector, "#AABBCC");
  await sleep(80);
  await app.evaluate(`document.querySelector(${JSON.stringify(bodyHexSelector)})?.blur()`);
  await sleep(120);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(bodyHexSelector)});
        const save = document.querySelector(${JSON.stringify(`${defaultEditorSelector} .nook-editor-save`)});
        return Boolean(el && el.value === "#aabbcc" && !el.classList.contains("is-invalid") && save && !save.disabled);
      })()`),
    4000,
  );
  const restoredState = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    const el = editor ? editor.querySelector('[data-nook-field="primary"] .nook-color-hex') : null;
    const preview = editor ? editor.querySelector(".nook-theme-preview") : null;
    return {
      value: el ? el.value : "",
      saveDisabled: Boolean(editor?.querySelector(".nook-editor-save")?.disabled),
      errorCount: editor?.querySelectorAll(".nook-editor-error").length || 0,
      previewPrimary: preview ? getComputedStyle(preview).getPropertyValue("--nook-primary").trim().toLowerCase() : "",
    };
  })()`);
  console.log("RESTORED", JSON.stringify(restoredState));
  ok(restoredState.value === "#aabbcc", "uppercase #AABBCC lowercases to #aabbcc on blur: " + restoredState.value);
  ok(restoredState.saveDisabled === false && restoredState.errorCount === 0, "Save re-enables and the validation error clears after restoring a valid hex");
  ok(restoredState.previewPrimary === "#aabbcc", "preview follows the restored custom hex: " + restoredState.previewPrimary);

  await app.evaluate(`document.querySelector(${JSON.stringify(`${defaultEditorSelector} .nook-editor-save`)})?.click()`);
  await waitFor(async () => {
    const state = await nookState();
    return state.custom === "true" && state.primary === "#aabbcc";
  }, 8000);
  await waitFor(() => existsSync(defaultProfileFile) && readJson(defaultProfileFile).nook?.primary === "#aabbcc", 5000);
  const customMeta = readJson(defaultProfileFile);
  ok(customMeta.nook.primary === "#aabbcc" && modeOf(defaultProfileFile) === 0o600, "saved custom #aabbcc palette persists to 0600 profile.json: " + JSON.stringify(customMeta.nook));

  await app.evaluate(`document.querySelector(${JSON.stringify(`${defaultEditorSelector} .nook-editor-reset`)})?.click()`);
  await waitFor(async () => {
    const state = await nookState();
    return state.profile === "default" && state.custom === "false" && state.primary === "#c4a7ff";
  }, 8000);
  await waitFor(() => existsSync(defaultProfileFile) && !("nook" in readJson(defaultProfileFile)), 5000);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
        const reset = editor ? editor.querySelector(".nook-editor-reset") : null;
        const nocturne = [...(editor ? editor.querySelectorAll('[role="radio"]') : [])].find((el) => (el.querySelector(".nook-preset-name")?.textContent || "").trim() === "Nocturne");
        const card = document.querySelector('.profile-card[data-profile-id="default"]');
        return Boolean(reset && reset.disabled && nocturne && nocturne.getAttribute("aria-checked") === "true" && card && (card.querySelector(".profile-nook-pill")?.textContent || "").trim() === "nook: default");
      })()`),
    5000,
  );
  const afterReset = await nookState();
  console.log("AFTER_RESET", JSON.stringify(afterReset));
  ok(afterReset.profile === "default" && afterReset.custom === "false" && afterReset.primary === "#c4a7ff", "Reset restores .app to Nocturne defaults and data-nook-custom=false");
  ok(afterReset.bodyBg.includes("rgb(196, 167, 255)") && afterReset.eyeBg.includes("rgb(6, 17, 35)"), "Reset restores the companion body/eyes to Nocturne");
  const resetMeta = readJson(defaultProfileFile);
  ok(!("nook" in resetMeta) && modeOf(defaultProfileFile) === 0o600, "profile.json has no nook key after Reset and keeps 0600 mode");
  const resetEditorState = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    const card = document.querySelector('.profile-card[data-profile-id="default"]');
    const checked = [...(editor ? editor.querySelectorAll('[role="radio"]') : [])].filter((el) => el.getAttribute("aria-checked") === "true").map((el) => (el.querySelector(".nook-preset-name")?.textContent || "").trim());
    return {
      resetDisabled: Boolean(editor?.querySelector(".nook-editor-reset")?.disabled),
      checked,
      pill: (card?.querySelector(".profile-nook-pill")?.textContent || "").trim(),
      cardPrimary: card ? getComputedStyle(card).getPropertyValue("--nook-primary").trim().toLowerCase() : "",
    };
  })()`);
  console.log("RESET_EDITOR", JSON.stringify(resetEditorState));
  ok(resetEditorState.resetDisabled === true, "Reset is disabled again after restoring the default palette");
  ok(JSON.stringify(resetEditorState.checked) === JSON.stringify(["Nocturne"]), "Nocturne radio is checked again after Reset: " + JSON.stringify(resetEditorState.checked));
  ok(resetEditorState.pill === "nook: default" && resetEditorState.cardPrimary === "#c4a7ff", "Default card pill/style return to nook: default + #c4a7ff");

  // 5. Per-profile isolation: create Tide Persona via API, theme it, leave Default untouched, then live-switch.
  const created = await app.evaluate(`(async () => {
    const profile = await window.piDesktop.profiles.create({ id: "tide-persona", name: "Tide Persona" });
    return profile;
  })()`);
  console.log("CREATED", JSON.stringify(created));
  ok(Boolean(created) && created.id === "tide-persona" && created.name === "Tide Persona" && created.nookCustom === false, "profiles.create creates tide-persona without a custom palette");
  const refreshed = await app.evaluate(`(() => {
    const btn = [...document.querySelectorAll(".profiles-toolbar-actions button")].find((el) => /Refresh/.test(el.textContent || ""));
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  ok(refreshed, "ProfilesModal exposes the Refresh action");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.profile-card[data-profile-id="tide-persona"]'))`), 8000);
  await sleep(150);
  await openNookEditor("tide-persona");
  await clickPreset("tide-persona", "Tide");
  await waitFor(async () => {
    const p = await previewState("tide-persona");
    return p.computedPrimary === "#9ff0e6" && p.bodyBg.includes("rgb(159, 240, 230)");
  }, 5000);
  const tidePreview = await previewState("tide-persona");
  console.log("TIDE_PREVIEW", JSON.stringify(tidePreview));
  ok(tidePreview.inlinePrimary === "#9ff0e6" && tidePreview.computedPrimary === "#9ff0e6", "Tide preset sets the Tide Persona preview wrapper --nook-primary to #9ff0e6");
  ok(tidePreview.bodyBg.includes("rgb(159, 240, 230)"), "Tide Persona preview body background uses Tide primary rgb(159, 240, 230): " + tidePreview.bodyBg);

  await app.evaluate(`document.querySelector(${JSON.stringify(`${tideEditorSelector} .nook-editor-save`)})?.click()`);
  await waitFor(() => existsSync(tideProfileFile) && readJson(tideProfileFile).nook?.primary === "#9ff0e6", 8000);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const card = document.querySelector('.profile-card[data-profile-id="tide-persona"]');
        return Boolean(card && (card.querySelector(".profile-nook-pill")?.textContent || "").trim() === "nook: custom" && getComputedStyle(card).getPropertyValue("--nook-primary").trim().toLowerCase() === "#9ff0e6");
      })()`),
    5000,
  );
  const tideCard = await app.evaluate(`(() => {
    const card = document.querySelector('.profile-card[data-profile-id="tide-persona"]');
    return {
      pill: (card?.querySelector(".profile-nook-pill")?.textContent || "").trim(),
      inlinePrimary: card ? card.style.getPropertyValue("--nook-primary").trim().toLowerCase() : "",
      computedPrimary: card ? getComputedStyle(card).getPropertyValue("--nook-primary").trim().toLowerCase() : "",
    };
  })()`);
  console.log("TIDE_CARD", JSON.stringify(tideCard));
  ok(tideCard.pill === "nook: custom", "Tide Persona card pill shows nook: custom");
  ok(tideCard.inlinePrimary === "#9ff0e6" && tideCard.computedPrimary === "#9ff0e6", "Tide Persona card inline palette style is Tide: " + JSON.stringify(tideCard));
  const tideMeta = readJson(tideProfileFile);
  ok(JSON.stringify(tideMeta.nook) === JSON.stringify(tideTheme), "profiles/tide-persona/profile.json persists the Tide palette: " + JSON.stringify(tideMeta.nook));
  ok(modeOf(tideProfileFile) === 0o600, "tide-persona profile.json written with 0600 mode: " + modeOf(tideProfileFile).toString(8));
  const activeWhileEditingTide = await nookState();
  ok(activeWhileEditingTide.profile === "default" && activeWhileEditingTide.custom === "false" && activeWhileEditingTide.primary === "#c4a7ff" && activeWhileEditingTide.bodyBg.includes("rgb(196, 167, 255)"), "saving Tide Persona's palette leaves the active Default .app and companion untouched");

  // Seed the new profile's workspace pref so boot stays inside the temp workspace (no home scan).
  const prefsSeed = readJson(prefsFile);
  prefsSeed.profiles = { ...(prefsSeed.profiles || {}), "tide-persona": { lastWorkspace: temp.workspace } };
  writeFileSync(prefsFile, JSON.stringify(prefsSeed, null, 2) + "\n");
  await closeModal();

  await openSwitcherMenu();
  await clickMenuItem("Tide Persona");
  await waitForProfileSwitch("Tide Persona", "tide-persona");
  const tideActive = await waitNook({ profile: "tide-persona", custom: "true", primary: "#9ff0e6", bodyRgb: "rgb(159, 240, 230)" });
  console.log("TIDE_ACTIVE", JSON.stringify(tideActive));
  ok(tideActive.profile === "tide-persona" && tideActive.custom === "true", "switching to Tide Persona sets data-nook-profile=tide-persona and data-nook-custom=true");
  ok(tideActive.primary === "#9ff0e6" && tideActive.secondary === "#62c9ff" && tideActive.accent === "#6f8dff" && tideActive.eye === "#061123", "Tide Persona active .app exposes the Tide CSS vars");
  ok(tideActive.primaryRgb === "159, 240, 230", "Tide Persona active .app updates rgb triplets: " + tideActive.primaryRgb);
  ok(tideActive.bodyBg.includes("rgb(159, 240, 230)") && tideActive.bodyBg.includes("rgb(98, 201, 255)") && tideActive.bodyBg.includes("rgb(111, 141, 255)"), "Tide Persona companion body background uses Tide colors: " + tideActive.bodyBg);
  ok(tideActive.eyeBg.includes("rgb(6, 17, 35)"), "Tide Persona companion eyes use Tide eyes rgb(6, 17, 35)");
  ok(!(await app.evaluate(`Boolean(document.querySelector(".toast-error"))`)), "no error toasts after switching to Tide Persona");
  await shot("nook-profile-tide-switch.png");

  await openSwitcherMenu();
  await clickMenuItem("Default");
  await waitForProfileSwitch("Default", "Profile");
  const backToDefault = await waitNook({ profile: "default", custom: "false", primary: "#c4a7ff", bodyRgb: "rgb(196, 167, 255)" });
  console.log("BACK_TO_DEFAULT", JSON.stringify(backToDefault));
  ok(backToDefault.profile === "default" && backToDefault.custom === "false" && backToDefault.primary === "#c4a7ff" && backToDefault.secondary === "#8fb4ff" && backToDefault.accent === "#6fd3d0" && backToDefault.eye === "#061123", "switching back to Default restores the Nocturne CSS vars with data-nook-custom=false");
  ok(backToDefault.bodyBg.includes("rgb(196, 167, 255)") && backToDefault.eyeBg.includes("rgb(6, 17, 35)"), "Default companion body/eyes return to Nocturne after switching back");
  await waitFor(() => app.evaluate(`document.querySelectorAll(".message-assistant").length > 0`), 15000);
  ok(!(await app.evaluate(`Boolean(document.querySelector(".toast-error"))`)), "no error toasts after switching back to Default");
  const activeDisk = readJson(path.join(appConfigDir, "profiles.json"));
  ok(activeDisk.activeId === "default", "profiles.json activeId is default after switching back");

  // 6. 1024x600 layout: editor inside scrollable profiles list, preview visible, no overflow, zero native controls.
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(350);
  await openProfilesModal();
  await openNookEditor("default");
  await sleep(200);
  const compact = await app.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(defaultEditorSelector)});
    const list = document.querySelector(".profiles-list");
    const preview = editor ? editor.querySelector(".nook-theme-preview") : null;
    const r = preview ? preview.getBoundingClientRect() : null;
    const modal = document.querySelector(".modal-card");
    const m = modal ? modal.getBoundingClientRect() : null;
    const cs = list ? getComputedStyle(list) : null;
    return {
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      editorInList: Boolean(editor && list && list.contains(editor)),
      listOverflowY: cs ? cs.overflowY : "",
      preview: r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height } : null,
      modal: m ? { top: m.top, bottom: m.bottom, left: m.left, right: m.right, width: m.width, height: m.height } : null,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      nativeControls: document.querySelectorAll("select, option").length,
      editorWidth: editor ? editor.getBoundingClientRect().width : 0,
    };
  })()`);
  console.log("COMPACT_1024", JSON.stringify(compact));
  ok(compact.docOverflow <= 1 && compact.bodyOverflow <= 1, "no horizontal document/body overflow at 1024x600: doc=" + compact.docOverflow + " body=" + compact.bodyOverflow);
  ok(compact.editorInList, "Nook editor stays inside .profiles-list at 1024x600");
  ok(compact.listOverflowY === "auto", ".profiles-list keeps overflow-y auto: " + compact.listOverflowY);
  ok(
    Boolean(compact.preview) && compact.preview.width > 0 && compact.preview.height > 0 && compact.preview.top >= 0 && compact.preview.left >= 0 && compact.preview.right <= compact.viewport.width + 1 && compact.preview.bottom <= compact.viewport.height + 1,
    "Nook editor preview is visible inside the 1024x600 viewport: " + JSON.stringify(compact.preview),
  );
  ok(compact.viewport.width === 1024 && compact.viewport.height === 600, "viewport metrics are 1024x600: " + JSON.stringify(compact.viewport));
  ok(compact.nativeControls === 0, "zero native select/option controls anywhere at 1024x600: " + compact.nativeControls);
  await shot("nook-theme-1024.png");

  const errors = app.consoleEvents.filter((entry) => entry.type === "error" || entry.type === "exception" || entry.type === "log-error");
  ok(errors.length === 0, "no console errors during the Nook theme UI flow: " + JSON.stringify(errors.slice(0, 3)));

  console.log("ARTIFACTS", JSON.stringify(shots));
  console.log(failures.length === 0 ? "NOOK_THEME_UI_OK" : "NOOK_THEME_UI_FAILED=" + failures.length);
}

try {
  await main();
} catch (error) {
  ok(false, "unexpected error: " + (error instanceof Error ? error.stack || error.message : String(error)));
  console.log("LOGS_TAIL", logs.join("").slice(-2500));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    mock?.server?.closeAllConnections?.();
    await mock?.close?.();
  } catch {}
  try {
    temp.cleanup();
  } catch {}
  finish();
  process.exit(process.exitCode ? 1 : 0);
}
