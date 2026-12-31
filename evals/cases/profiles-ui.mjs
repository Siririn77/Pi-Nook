/**
 * profiles-ui — Agent Profiles v2 UI: sidebar ProfileSwitcher menu, ProfilesModal
 * harness select/footer copy, create + clone memory, live switch to an isolated
 * profile with profile-scoped sessions, switch back preserving default
 * sessions/prefs, busy-switch confirm guard, delete active profile with confirm,
 * and 1024x600 menu layout/scrollbar contract.
 */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sleep,
  startMockProvider,
  typeIntoComposer,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish, failures } = createReporter("profiles-ui");
const temp = makeTempEnv("pi-nook-profiles-ui-");
const logs = [];
const shots = [];
let mock;
let app;
let holdRelease = null;

const appConfigDir = path.join(temp.xdg, "pi-nook");
const profilesRoot = path.join(appConfigDir, "profiles");
const personaDir = path.join(profilesRoot, "ui-persona");
const profilesStateFile = path.join(appConfigDir, "profiles.json");
const prefsFile = path.join(appConfigDir, "prefs.json");

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

function activeProfileIdOnDisk() {
  if (!existsSync(profilesStateFile)) return "default";
  try {
    return readJson(profilesStateFile).activeId || "default";
  } catch {
    return "default";
  }
}

function countJsonl(dir) {
  if (!existsSync(dir)) return 0;
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) count += countJsonl(full);
    else if (entry.name.endsWith(".jsonl")) count += 1;
  }
  return count;
}

async function shot(name) {
  const file = artifactPath(name);
  await app.screenshot(file);
  shots.push(file);
  console.log("ARTIFACT", file);
  return file;
}

async function setInput(selector, value) {
  await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  await sleep(60);
}

async function switcherState() {
  return app.evaluate(`(() => {
    const btn = document.querySelector(".profile-switcher-btn");
    const trigger = document.querySelector(".profile-switcher > button");
    const bottom = document.querySelector(".sidebar-bottom");
    const wrap = document.querySelector(".profile-switcher");
    return {
      exists: Boolean(btn),
      ariaLabel: trigger?.getAttribute("aria-label") || "",
      haspopup: trigger?.getAttribute("aria-haspopup") || "",
      expanded: trigger?.getAttribute("aria-expanded") || "",
      label: (document.querySelector(".profile-switcher-label")?.textContent || "").trim(),
      meta: (document.querySelector(".profile-switcher-meta")?.textContent || "").trim(),
      disabled: Boolean(trigger?.disabled),
      busy: trigger?.getAttribute("aria-busy") || null,
      inSidebarBottom: Boolean(wrap && bottom && bottom.contains(wrap)),
      firstInBottom: bottom ? bottom.firstElementChild === wrap : false,
      visible: (() => {
        const r = trigger?.getBoundingClientRect();
        return Boolean(r && r.width > 0 && r.height > 0);
      })(),
      menuOpen: Boolean(document.querySelector(".profile-menu")),
      modalOpen: Boolean(document.querySelector(".modal-card")),
    };
  })()`);
}

async function menuState() {
  return app.evaluate(`(() => {
    const menu = document.querySelector(".profile-menu");
    const trigger = document.querySelector(".profile-switcher-btn");
    const r = menu?.getBoundingClientRect();
    const cs = menu ? getComputedStyle(menu) : null;
    const items = [...document.querySelectorAll('.profile-menu [role="menuitemradio"]')].map((el) => ({
      name: (el.querySelector(".profile-menu-name")?.textContent || "").trim(),
      checked: el.getAttribute("aria-checked"),
      disabled: Boolean(el.disabled),
      badge: (el.querySelector(".profile-menu-badge")?.textContent || "").trim(),
      meta: (el.querySelector(".profile-menu-meta")?.textContent || "").trim(),
      isActive: el.classList.contains("is-active"),
      role: el.getAttribute("role"),
    }));
    const footer = [...document.querySelectorAll('.profile-menu [role="menuitem"]')].map((el) => ({
      label: (el.textContent || "").replace(/\\s+/g, " ").trim(),
      role: el.getAttribute("role"),
      disabled: Boolean(el.disabled),
      className: el.className,
    }));
    return {
      menu: menu
        ? {
            role: menu.getAttribute("role"),
            ariaLabel: menu.getAttribute("aria-label") || "",
            id: menu.id,
            rect: r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height } : null,
            overflowY: cs.overflowY,
            scrollbarWidth: cs.scrollbarWidth,
          }
        : null,
      trigger: {
        expanded: trigger?.getAttribute("aria-expanded") || "",
        controls: trigger?.getAttribute("aria-controls") || "",
        haspopup: trigger?.getAttribute("aria-haspopup") || "",
        ariaLabel: trigger?.getAttribute("aria-label") || "",
      },
      items,
      footer,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      menuCount: document.querySelectorAll(".profile-menu").length,
    };
  })()`);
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

async function closeMenuWithEscape() {
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector(".profile-menu")`), 3000);
  await sleep(100);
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
  await waitFor(
    () => app.evaluate(`(document.querySelector(".modal-title")?.textContent || "").trim() === "Agent Profiles"`),
    8000,
  );
  await waitFor(
    () => app.evaluate(`Boolean(document.querySelector(".profiles-body")) && document.querySelectorAll(".profile-card").length > 0`),
    8000,
  );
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
      const s = await app.evaluate(`(() => {
        const btn = document.querySelector(".profile-switcher-btn");
        return {
          label: (document.querySelector(".profile-switcher-label")?.textContent || "").trim(),
          meta: (document.querySelector(".profile-switcher-meta")?.textContent || "").trim(),
          disabled: Boolean(btn?.disabled),
          busy: btn?.getAttribute("aria-busy") || null,
          menu: Boolean(document.querySelector(".profile-menu")),
        };
      })()`);
      return s.label === name && s.meta === meta && !s.disabled && !s.busy && !s.menu;
    },
    timeout,
    150,
  );
  await waitReady(app, timeout);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector(".composer-input"))`), timeout);
  await sleep(250);
}

async function main() {
  mock = await startMockProvider(({ res, payload, record, helpers }) => {
    if (/HOLD_STREAM/.test(record.lastUserText)) {
      helpers.startStream(res);
      res.write(helpers.chunk(payload, { role: "assistant", content: "" }));
      res.write(helpers.chunk(payload, { content: "holding" }));
      holdRelease = () => {
        if (res.destroyed || res.writableEnded) return;
        res.write(helpers.chunk(payload, { content: " done" }));
        res.write(helpers.chunk(payload, {}, "stop", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }));
        setTimeout(() => {
          if (!res.destroyed && !res.writableEnded) {
            res.write("data: [DONE]\n\n");
            res.end();
          }
        }, 20);
      };
      return;
    }
    helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);

  // Default profile docs + a real memory DB so clone-memory and meta pills are meaningful.
  mkdirSync(path.join(temp.agentDir, "memory"), { recursive: true });
  writeFileSync(path.join(temp.agentDir, "memory", "soul.md"), "# Soul\n\nCore default values.\n");
  writeFileSync(path.join(temp.agentDir, "memory", "01-user.md"), "# User\n\nDefault user preferences.\n");
  writeFileSync(path.join(temp.agentDir, "AGENTS.md"), "# Agent Working Notes\n");
  const seedDb = new DatabaseSync(path.join(temp.agentDir, "memory", "memory.db"));
  try {
    seedDb.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE facts (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX idx_facts_updated ON facts(updated_at DESC);
      CREATE VIRTUAL TABLE facts_fts USING fts5(
        title, body, tags, content='facts', content_rowid='rowid', tokenize='unicode61'
      );
      CREATE TRIGGER facts_ai AFTER INSERT ON facts BEGIN
        INSERT INTO facts_fts(rowid, title, body, tags) VALUES (new.rowid, new.title, new.body, new.tags);
      END;
      CREATE TRIGGER facts_ad AFTER DELETE ON facts BEGIN
        INSERT INTO facts_fts(facts_fts, rowid, title, body, tags) VALUES ('delete', old.rowid, old.title, old.body, old.tags);
      END;
      CREATE TRIGGER facts_au AFTER UPDATE ON facts BEGIN
        INSERT INTO facts_fts(facts_fts, rowid, title, body, tags) VALUES ('delete', old.rowid, old.title, old.body, old.tags);
        INSERT INTO facts_fts(rowid, title, body, tags) VALUES (new.rowid, new.title, new.body, new.tags);
      END;
    `);
    seedDb.exec("INSERT INTO facts (id, title, body, tags, created_at, updated_at) VALUES ('f1', 'profile fact', 'clone me', '', 1, 1);");
  } finally {
    seedDb.close();
  }

  const session = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a",
    prefix: "2026-03-10T00-00-00-000Z",
    turns: [{ text: "Profiles fixture prompt", replyText: "Profiles fixture reply" }],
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
  await waitFor(
    () => app.evaluate(`(document.querySelector(".profile-switcher-label")?.textContent || "").trim() === "Default"`),
    8000,
  );
  await sleep(250);

  // 1. Sidebar bottom switcher trigger + ARIA menu contract.
  const trigger = await switcherState();
  console.log("TRIGGER", JSON.stringify(trigger));
  ok(trigger.exists && trigger.inSidebarBottom && trigger.firstInBottom && trigger.visible, "ProfileSwitcher lives at the top of sidebar bottom and is visible");
  ok(trigger.ariaLabel === "Switch profile" && trigger.haspopup === "menu" && trigger.expanded === "false", "ProfileSwitcher button exposes aria-label / aria-haspopup=menu / aria-expanded=false");
  ok(trigger.label === "Default" && trigger.meta === "Profile", "Default profile is active in the sidebar trigger");
  await shot("profiles-switcher.png");

  await openSwitcherMenu();
  const menu = await menuState();
  console.log("MENU_DEFAULT", JSON.stringify(menu));
  ok(menu.menu && menu.menu.role === "menu" && menu.menu.ariaLabel === "Profiles", "switcher opens role=menu labelled Profiles");
  ok(menu.trigger.expanded === "true" && menu.trigger.controls === menu.menu?.id && menu.menuCount === 1, "trigger aria-expanded/aria-controls reflect the open menu");
  ok(menu.items.length === 1 && menu.items[0].name === "Default" && menu.items[0].role === "menuitemradio", "profile item uses role=menuitemradio");
  ok(menu.items[0].checked === "true" && menu.items[0].isActive && menu.items[0].badge === "Default", "Default profile item is checked/active with Default badge");
  ok(/chats:\s*1/.test(menu.items[0].meta), "Default menu item meta shows chats: 1 (" + menu.items[0].meta + ")");
  ok(menu.footer.length === 1 && menu.footer[0].label === "Manage profiles…" && menu.footer[0].role === "menuitem", "switcher footer exposes Manage profiles… menuitem");
  ok(menu.docOverflow <= 1 && menu.bodyOverflow <= 1, "no horizontal page overflow at 1440x920 with menu open");
  await closeMenuWithEscape();
  const afterEsc = await switcherState();
  const focusRestored = await app.evaluate(`document.activeElement === document.querySelector(".profile-switcher-btn")`);
  ok(!afterEsc.menuOpen && focusRestored, "Escape closes the switcher menu and restores trigger focus");

  // 2. ProfilesModal from switcher footer: cards, live-switch footer copy, meta pills, HarnessSelect/native controls.
  await openProfilesModal();
  const modal = await app.evaluate(`(() => {
    const card = document.querySelector('.profile-card[data-profile-id="default"]');
    const footer = document.querySelector(".profiles-footer");
    const clone = document.querySelector(".profiles-clone-select");
    const cloneMemory = document.querySelector('.profiles-clone-memory input[type="checkbox"]');
    const createBtn = document.querySelector(".profiles-create .btn-accent");
    return {
      title: (document.querySelector(".modal-title")?.textContent || "").trim(),
      subtitle: (document.querySelector(".modal-subtitle")?.textContent || "").trim(),
      cards: document.querySelectorAll(".profile-card").length,
      card: card
        ? {
            name: (card.querySelector(".profile-card-name")?.textContent || "").replace(/\\s+/g, " ").trim(),
            meta: (card.querySelector(".profile-card-meta")?.innerText || "").replace(/\\s+/g, " ").trim(),
            pills: [...card.querySelectorAll(".profile-meta-pill")].map((el) => (el.textContent || "").trim()),
            dataActive: card.getAttribute("data-active"),
            isActive: card.classList.contains("is-active"),
          }
        : null,
      footer: (footer?.innerText || "").replace(/\\s+/g, " ").trim(),
      nativeSelects: document.querySelectorAll(".modal-card select, .modal-card option").length,
      docNativeSelects: document.querySelectorAll("select, option").length,
      harnessSelect: clone
        ? {
            tag: clone.tagName,
            role: clone.getAttribute("role"),
            haspopup: clone.getAttribute("aria-haspopup"),
            expanded: clone.getAttribute("aria-expanded"),
            value: clone.getAttribute("data-value"),
            harness: clone.getAttribute("data-harness-select"),
            ariaLabel: clone.getAttribute("aria-label"),
          }
        : null,
      cloneMemoryChecked: Boolean(cloneMemory?.checked),
      createDisabled: Boolean(createBtn?.disabled),
    };
  })()`);
  console.log("MODAL_DEFAULT", JSON.stringify(modal));
  ok(modal.title === "Agent Profiles" && /live switching/i.test(modal.subtitle), "ProfilesModal opens with Agent Profiles title + live switching subtitle");
  ok(modal.cards === 1 && modal.card && /Default/.test(modal.card.name) && /active/.test(modal.card.name), "Default profile card rendered with active badge");
  ok(modal.card.dataActive === "true" && modal.card.isActive, "Default card carries active state");
  ok(/chats:\s*1/.test(modal.card.meta) && /memory:\s*yes/.test(modal.card.meta), "Default card meta shows chats: and memory: (" + modal.card.meta + ")");
  ok(modal.card.pills.some((pill) => /^chats:\s*1$/.test(pill)) && modal.card.pills.some((pill) => /^memory:\s*yes$/.test(pill)), "Default meta pills expose chats and memory");
  ok(!/restart required/i.test(modal.footer) && !/restart/i.test(modal.footer), "footer copy has no restart-required wording");
  ok(/Switching profiles applies immediately/i.test(modal.footer) && /each profile keeps its own chats, memory/i.test(modal.footer) && /Export\/import carries persona docs \(SOUL\.md, USER\.md, AGENTS\.md\) and the optional Nook palette/i.test(modal.footer) && /never secrets/i.test(modal.footer), "footer copy explains live switching, isolation and export scope (persona docs + optional Nook palette)");
  ok(modal.nativeSelects === 0 && modal.docNativeSelects === 0, "ProfilesModal renders zero native select/option controls");
  ok(Boolean(modal.harnessSelect) && modal.harnessSelect.tag === "BUTTON" && modal.harnessSelect.role === "combobox" && modal.harnessSelect.haspopup === "listbox" && modal.harnessSelect.harness === "true", "clone picker remains a HarnessSelect combobox: " + JSON.stringify(modal.harnessSelect));
  ok(modal.harnessSelect.value === "default" && /Clone docs and memory from/.test(modal.harnessSelect.ariaLabel), "clone picker defaults to the Default profile");
  ok(modal.cloneMemoryChecked === true && modal.createDisabled === true, "clone memory checkbox defaults to true and empty create is disabled");
  await shot("profiles-modal.png");

  // 3. Create a new profile through the modal form (clone memory default).
  await setInput('input[aria-label="Profile name"]', "UI Persona");
  await setInput('input[aria-label="Profile description"]', "Headless persona");
  await setInput('input[aria-label="Profile id"]', "ui-persona");
  await waitFor(() => app.evaluate(`!document.querySelector(".profiles-create .btn-accent")?.disabled`), 3000);
  await app.evaluate(`document.querySelector(".profiles-create .btn-accent")?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.profile-card[data-profile-id="ui-persona"]'))`), 8000);
  await sleep(250);

  const created = await app.evaluate(`(() => {
    const card = document.querySelector('.profile-card[data-profile-id="ui-persona"]');
    return {
      cards: document.querySelectorAll(".profile-card").length,
      name: (card?.querySelector(".profile-card-name")?.textContent || "").replace(/\\s+/g, " ").trim(),
      meta: (card?.querySelector(".profile-card-meta")?.innerText || "").replace(/\\s+/g, " ").trim(),
      dataActive: card?.getAttribute("data-active"),
      isActive: Boolean(card?.classList.contains("is-active")),
      actions: [...(card?.querySelectorAll(".profile-card-actions button") || [])].map((b) => (b.textContent || "").trim()),
      defaultActive: document.querySelector('.profile-card[data-profile-id="default"]')?.getAttribute("data-active"),
      formCleared: {
        name: document.querySelector('input[aria-label="Profile name"]')?.value || "",
        description: document.querySelector('input[aria-label="Profile description"]')?.value || "",
        id: document.querySelector('input[aria-label="Profile id"]')?.value || "",
      },
      toasts: [...document.querySelectorAll(".toast")].map((el) => (el.textContent || "").replace(/\\s+/g, " ").trim()),
    };
  })()`);
  console.log("CREATED_CARD", JSON.stringify(created));
  ok(created.cards === 2 && /UI Persona/.test(created.name), "new UI Persona profile card appears after Create");
  ok(created.dataActive === "false" && !created.isActive && created.defaultActive === "true", "new profile starts inactive while Default stays active");
  ok(/chats:\s*0/.test(created.meta) && /memory:\s*yes/.test(created.meta), "new card meta shows chats: 0 and cloned memory (" + created.meta + ")");
  ok(created.actions.includes("Use profile") && created.actions.includes("Clone") && created.actions.includes("Export") && created.actions.includes("Delete"), "new profile card exposes Use profile / Clone / Export / Delete");
  ok(created.formCleared.name === "" && created.formCleared.description === "" && created.formCleared.id === "", "create form resets after success");
  ok(created.toasts.some((text) => /Profile created: UI Persona/.test(text)), "toast confirms profile creation: " + JSON.stringify(created.toasts));

  ok(existsSync(personaDir) && existsSync(path.join(personaDir, "profile.json")), "profile storage directory exists under XDG_CONFIG_HOME/pi-nook/profiles/ui-persona");
  const profileJson = readJson(path.join(personaDir, "profile.json"));
  ok(profileJson.id === "ui-persona" && profileJson.name === "UI Persona" && profileJson.description === "Headless persona", "profile.json stores id/name/description");
  ok(existsSync(path.join(personaDir, "memory", "memory.db")) && readFileSync(path.join(personaDir, "memory", "soul.md"), "utf8").includes("Core default values"), "clone copied docs + memory DB into the profile dir");
  ok(existsSync(path.join(personaDir, "AGENTS.md")), "clone copied AGENTS.md");
  ok(!existsSync(path.join(personaDir, "auth.json")) && !existsSync(path.join(personaDir, "models.json")) && !existsSync(path.join(personaDir, "settings.json")), "creation does not copy secrets/config into the profile dir");
  ok(activeProfileIdOnDisk() === "default", "profiles.json activeId stays default after creating a profile");
  await shot("profiles-modal-created.png");

  await closeModal();
  await openSwitcherMenu();
  const menuTwo = await menuState();
  console.log("MENU_TWO", JSON.stringify(menuTwo));
  const personaItem = menuTwo.items.find((item) => item.name === "UI Persona");
  ok(Boolean(personaItem) && personaItem.checked === "false" && !personaItem.isActive, "sidebar menu contains UI Persona as unchecked");
  ok(personaItem && /chats:\s*0/.test(personaItem.meta) && /ui-persona/.test(personaItem.meta), "UI Persona menu meta shows chats: 0 and id: " + personaItem?.meta);
  ok(menuTwo.items.find((item) => item.name === "Default")?.checked === "true", "Default stays checked in the menu");
  await closeMenuWithEscape();

  // Seed the new profile's workspace pref so boot stays inside the temp workspace (no home scan).
  const prefsSeed = readJson(prefsFile);
  prefsSeed.profiles = { ...(prefsSeed.profiles || {}), "ui-persona": { lastWorkspace: temp.workspace } };
  writeFileSync(prefsFile, JSON.stringify(prefsSeed, null, 2) + "\n");

  // 4. Live switch Default -> UI Persona via the switcher menu.
  await openSwitcherMenu();
  await clickMenuItem("UI Persona");
  await waitForProfileSwitch("UI Persona", "ui-persona");
  const afterSwitch = await app.evaluate(`(async () => {
    const list = await window.piDesktop.profiles.list();
    const sessions = await window.piDesktop.sessions.list();
    const prefs = await window.piDesktop.prefs.get();
    const btn = document.querySelector(".profile-switcher-btn");
    return {
      label: (document.querySelector(".profile-switcher-label")?.textContent || "").trim(),
      meta: (document.querySelector(".profile-switcher-meta")?.textContent || "").trim(),
      disabled: Boolean(btn?.disabled),
      busy: btn?.getAttribute("aria-busy") || null,
      activeId: list?.activeId,
      profiles: (list?.profiles || []).map((p) => ({ id: p.id, name: p.name, active: p.active, sessionCount: p.sessionCount, hasMemory: p.hasMemory })),
      sessions: (sessions || []).map((s) => s.path),
      prefs: { lastSessionPath: prefs?.lastSessionPath ?? null, lastWorkspace: prefs?.lastWorkspace ?? null },
      assistantMessages: document.querySelectorAll(".message-assistant").length,
      sessionItems: document.querySelectorAll(".session-item").length,
      status: (document.querySelector(".titlebar-status")?.textContent || "").replace(/\\s+/g, " ").trim(),
      composer: Boolean(document.querySelector(".composer-input")),
      errorToasts: [...document.querySelectorAll(".toast-error")].map((el) => (el.textContent || "").trim()),
    };
  })()`);
  console.log("AFTER_SWITCH", JSON.stringify(afterSwitch));
  ok(afterSwitch.label === "UI Persona" && afterSwitch.meta === "ui-persona", "sidebar trigger label/meta update to UI Persona");
  ok(!afterSwitch.disabled && !afterSwitch.busy, "profileSwitching is not stuck after the switch completes");
  ok(afterSwitch.activeId === "ui-persona", "profiles.list reports activeId ui-persona");
  const personaInfo = afterSwitch.profiles.find((p) => p.id === "ui-persona");
  const defaultInfo = afterSwitch.profiles.find((p) => p.id === "default");
  ok(personaInfo?.active === true && defaultInfo?.active === false, "profiles list marks UI Persona active and Default inactive");
  ok(personaInfo?.sessionCount === 0 && afterSwitch.sessions.length === 0 && afterSwitch.sessionItems === 0, "new profile has profile-scoped empty sessions (no default session loaded)");
  ok(afterSwitch.assistantMessages === 0, "no default messages leak into the new profile");
  ok(afterSwitch.prefs.lastSessionPath === null && afterSwitch.prefs.lastWorkspace === temp.workspace, "profile prefs are isolated (no default lastSessionPath): " + JSON.stringify(afterSwitch.prefs));
  ok(afterSwitch.composer && /Ready/.test(afterSwitch.status), "app is ready and usable after the live switch (" + afterSwitch.status + ")");
  ok(afterSwitch.errorToasts.length === 0, "no error toasts after switching profiles");
  ok(activeProfileIdOnDisk() === "ui-persona", "profiles.json persists activeId ui-persona");
  ok(existsSync(personaDir) && existsSync(path.join(personaDir, "memory", "memory.db")) && existsSync(path.join(personaDir, "sessions")), "profile runtime dir + sessions root exist after activation");
  ok(existsSync(path.join(personaDir, "auth.json")) && existsSync(path.join(personaDir, "models.json")) && existsSync(path.join(personaDir, "settings.json")), "profile runtime inherited auth/models/settings on activation");
  await shot("profiles-switcher-active.png");

  await openProfilesModal();
  const modalActive = await app.evaluate(`(() => {
    const card = (id) => document.querySelector('.profile-card[data-profile-id="' + id + '"]');
    const info = (el) => el
      ? {
          active: el.getAttribute("data-active"),
          isActive: el.classList.contains("is-active"),
          meta: (el.querySelector(".profile-card-meta")?.innerText || "").replace(/\\s+/g, " ").trim(),
          name: (el.querySelector(".profile-card-name")?.textContent || "").replace(/\\s+/g, " ").trim(),
        }
      : null;
    return {
      default: info(card("default")),
      persona: info(card("ui-persona")),
      nativeSelects: document.querySelectorAll(".modal-card select, .modal-card option").length,
    };
  })()`);
  console.log("MODAL_ACTIVE", JSON.stringify(modalActive));
  ok(modalActive.persona?.active === "true" && modalActive.persona?.isActive && /active/.test(modalActive.persona.name), "modal marks UI Persona card active");
  ok(/chats:\s*0/.test(modalActive.persona.meta) && /memory:\s*yes/.test(modalActive.persona.meta), "modal shows chats: 0 for the new active profile");
  ok(modalActive.default?.active === "false" && /chats:\s*1/.test(modalActive.default.meta), "default card stays inactive with its own chat count");
  ok(modalActive.nativeSelects === 0, "modal still renders zero native selects while a non-default profile is active");
  await shot("profiles-modal-new-active.png");
  await closeModal();

  // 5. Switch back to Default via the switcher menu; default sessions/prefs still intact.
  await openSwitcherMenu();
  await clickMenuItem("Default");
  await waitForProfileSwitch("Default", "Profile");
  await waitFor(() => app.evaluate(`document.querySelectorAll(".message-assistant").length > 0`), 15000);
  await sleep(200);
  const backToDefault = await app.evaluate(`(async () => {
    const list = await window.piDesktop.profiles.list();
    const sessions = await window.piDesktop.sessions.list();
    const prefs = await window.piDesktop.prefs.get();
    const btn = document.querySelector(".profile-switcher-btn");
    return {
      label: (document.querySelector(".profile-switcher-label")?.textContent || "").trim(),
      meta: (document.querySelector(".profile-switcher-meta")?.textContent || "").trim(),
      disabled: Boolean(btn?.disabled),
      busy: btn?.getAttribute("aria-busy") || null,
      activeId: list?.activeId,
      profiles: (list?.profiles || []).map((p) => ({ id: p.id, active: p.active, sessionCount: p.sessionCount })),
      sessions: (sessions || []).map((s) => s.path),
      prefs: { lastSessionPath: prefs?.lastSessionPath ?? null, lastWorkspace: prefs?.lastWorkspace ?? null },
      assistantMessages: document.querySelectorAll(".message-assistant").length,
      status: (document.querySelector(".titlebar-status")?.textContent || "").replace(/\\s+/g, " ").trim(),
      errorToasts: [...document.querySelectorAll(".toast-error")].map((el) => (el.textContent || "").trim()),
    };
  })()`);
  console.log("BACK_TO_DEFAULT", JSON.stringify(backToDefault));
  ok(backToDefault.label === "Default" && backToDefault.meta === "Profile" && !backToDefault.disabled && !backToDefault.busy, "switched back to Default with profileSwitching cleared");
  ok(backToDefault.activeId === "default" && backToDefault.profiles.find((p) => p.id === "default")?.active === true, "profiles.list activeId is default again");
  ok(backToDefault.sessions.includes(session.file), "default profile session list still contains the fixture session");
  ok(backToDefault.prefs.lastSessionPath === session.file && backToDefault.prefs.lastWorkspace === temp.workspace, "default prefs lastSessionPath/lastWorkspace preserved");
  ok(backToDefault.assistantMessages > 0 && /Ready/.test(backToDefault.status), "default fixture session reopens with messages and Ready status");
  ok(backToDefault.errorToasts.length === 0, "no error toasts after switching back to Default");
  const prefsOnDisk = readJson(prefsFile);
  ok(prefsOnDisk.lastSessionPath === session.file && prefsOnDisk.lastWorkspace === temp.workspace, "prefs.json still holds default session/workspace");
  ok(Boolean(prefsOnDisk.profiles?.["ui-persona"]), "prefs.json keeps the UI Persona profile entry isolated from default prefs");
  ok(activeProfileIdOnDisk() === "default", "profiles.json activeId default after switching back");
  ok(existsSync(session.file) && existsSync(path.join(temp.agentDir, "auth.json")) && existsSync(path.join(temp.agentDir, "models.json")), "default profile storage/config/session remains intact");
  ok(existsSync(personaDir) && countJsonl(path.join(personaDir, "sessions")) === 0, "UI Persona dir remains isolated with zero default session files");
  ok(countJsonl(path.join(temp.agentDir, "sessions")) === 1, "default sessions directory still holds exactly one fixture session");

  // 6. Busy-switch confirm guard: while a run is active, declining confirm cancels the switch.
  await app.evaluate(`(() => {
    window.__profileConfirm = [];
    Object.defineProperty(window, "confirm", {
      configurable: true,
      writable: true,
      value: (message) => {
        window.__profileConfirm.push(String(message));
        return false;
      },
    });
    return true;
  })()`);
  const beforeHold = mock.requests.length;
  await typeIntoComposer(app, "HOLD_STREAM");
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(() => mock.requests.length > beforeHold, 15000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector(".composer-stop-btn"))`), 12000);
  await openSwitcherMenu();
  await clickMenuItem("UI Persona");
  await waitFor(() => app.evaluate(`(window.__profileConfirm?.length || 0) > 0`), 5000);
  await sleep(200);
  const busyDeclined = await app.evaluate(`(async () => {
    const list = await window.piDesktop.profiles.list();
    const btn = document.querySelector(".profile-switcher-btn");
    return {
      confirm: window.__profileConfirm || [],
      label: (document.querySelector(".profile-switcher-label")?.textContent || "").trim(),
      disabled: Boolean(btn?.disabled),
      busy: btn?.getAttribute("aria-busy") || null,
      activeId: list?.activeId,
      stopVisible: Boolean(document.querySelector(".composer-stop-btn")),
      menuOpen: Boolean(document.querySelector(".profile-menu")),
    };
  })()`);
  console.log("BUSY_DECLINED", JSON.stringify(busyDeclined));
  ok(busyDeclined.confirm.length === 1 && busyDeclined.confirm[0] === "Active runs will stop. Switch profile?", "busy switch asks window.confirm with the active-runs warning: " + JSON.stringify(busyDeclined.confirm));
  ok(busyDeclined.activeId === "default" && busyDeclined.label === "Default" && !busyDeclined.disabled && !busyDeclined.busy && !busyDeclined.menuOpen, "declining the busy confirm cancels the switch and keeps Default active");
  ok(busyDeclined.stopVisible, "active run keeps running after a declined switch");
  try {
    holdRelease?.();
  } catch {}
  holdRelease = null;
  await waitReady(app, 20000);
  await sleep(250);
  ok(!(await app.evaluate(`Boolean(document.querySelector(".composer-stop-btn"))`)), "held stream finishes and clears busy state");

  // 7. Delete the active non-default profile via modal (confirm mocked -> true).
  await openSwitcherMenu();
  await clickMenuItem("UI Persona");
  await waitForProfileSwitch("UI Persona", "ui-persona");
  await openProfilesModal();
  await app.evaluate(`(() => {
    window.__profileConfirm = [];
    Object.defineProperty(window, "confirm", {
      configurable: true,
      writable: true,
      value: (message) => {
        window.__profileConfirm.push(String(message));
        return true;
      },
    });
    return true;
  })()`);
  const deleteClicked = await app.evaluate(`(() => {
    const card = document.querySelector('.profile-card[data-profile-id="ui-persona"]');
    const btn = [...(card?.querySelectorAll(".profile-card-actions button") || [])].find((el) => (el.textContent || "").trim() === "Delete");
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  ok(deleteClicked, "Delete button exists on the active UI Persona card");
  await waitFor(
    async () => {
      const s = await app.evaluate(`(() => {
        const btn = document.querySelector(".profile-switcher-btn");
        return {
          label: (document.querySelector(".profile-switcher-label")?.textContent || "").trim(),
          meta: (document.querySelector(".profile-switcher-meta")?.textContent || "").trim(),
          disabled: Boolean(btn?.disabled),
          busy: btn?.getAttribute("aria-busy") || null,
          modalOpen: Boolean(document.querySelector(".modal-card")),
        };
      })()`);
      return s.label === "Default" && s.meta === "Profile" && !s.disabled && !s.busy && !s.modalOpen;
    },
    30000,
    150,
  );
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll(".message-assistant").length > 0`), 15000);
  await sleep(250);
  const afterDelete = await app.evaluate(`(async () => {
    const list = await window.piDesktop.profiles.list();
    const sessions = await window.piDesktop.sessions.list();
    const btn = document.querySelector(".profile-switcher-btn");
    return {
      confirm: window.__profileConfirm || [],
      label: (document.querySelector(".profile-switcher-label")?.textContent || "").trim(),
      meta: (document.querySelector(".profile-switcher-meta")?.textContent || "").trim(),
      disabled: Boolean(btn?.disabled),
      busy: btn?.getAttribute("aria-busy") || null,
      activeId: list?.activeId,
      profiles: (list?.profiles || []).map((p) => ({ id: p.id, active: p.active })),
      sessions: (sessions || []).map((s) => s.path),
      assistantMessages: document.querySelectorAll(".message-assistant").length,
      modalOpen: Boolean(document.querySelector(".modal-card")),
      composer: Boolean(document.querySelector(".composer-input")),
      status: (document.querySelector(".titlebar-status")?.textContent || "").replace(/\\s+/g, " ").trim(),
      errorToasts: [...document.querySelectorAll(".toast-error")].map((el) => (el.textContent || "").trim()),
      successToasts: [...document.querySelectorAll(".toast")].map((el) => (el.textContent || "").replace(/\\s+/g, " ").trim()),
    };
  })()`);
  console.log("AFTER_DELETE", JSON.stringify(afterDelete));
  ok(afterDelete.confirm.length === 1 && /Delete profile "UI Persona"/.test(afterDelete.confirm[0]) && /cannot be undone/.test(afterDelete.confirm[0]), "deleting asks window.confirm with the destructive warning: " + JSON.stringify(afterDelete.confirm));
  ok(afterDelete.activeId === "default" && afterDelete.label === "Default" && afterDelete.meta === "Profile", "deleting the active profile auto-switches to Default");
  ok(afterDelete.profiles.length === 1 && afterDelete.profiles[0].id === "default" && afterDelete.profiles[0].active, "profiles list contains only Default after deletion");
  ok(!afterDelete.modalOpen, "deleting the active profile closes the stale modal state");
  ok(!afterDelete.disabled && !afterDelete.busy, "profileSwitching is cleared after deleting the active profile");
  ok(afterDelete.sessions.includes(session.file) && afterDelete.assistantMessages > 0 && afterDelete.composer && /Ready/.test(afterDelete.status), "app remains usable on Default with the fixture session after deletion");
  ok(afterDelete.errorToasts.length === 0, "no error toasts after profile deletion");
  ok(afterDelete.successToasts.some((text) => /Profile deleted: UI Persona/.test(text)), "toast confirms deletion: " + JSON.stringify(afterDelete.successToasts));
  ok(!existsSync(personaDir), "deleted profile directory removed from disk");
  ok(activeProfileIdOnDisk() === "default", "profiles.json activeId default after deletion");
  ok(existsSync(session.file) && existsSync(path.join(temp.agentDir, "auth.json")), "default session/config untouched by profile deletion");

  // Re-open manager + menu to confirm the UI no longer lists the deleted card/profile.
  await openProfilesModal();
  const afterDeleteModal = await app.evaluate(`(() => ({
    cards: [...document.querySelectorAll(".profile-card")].map((el) => el.getAttribute("data-profile-id")),
    hasPersona: Boolean(document.querySelector('.profile-card[data-profile-id="ui-persona"]')),
    nativeSelects: document.querySelectorAll(".modal-card select, .modal-card option").length,
  }))()`);
  console.log("MODAL_AFTER_DELETE", JSON.stringify(afterDeleteModal));
  ok(afterDeleteModal.cards.length === 1 && afterDeleteModal.cards[0] === "default" && !afterDeleteModal.hasPersona, "profile card removed from the modal after deletion");
  ok(afterDeleteModal.nativeSelects === 0, "modal still has zero native selects after deletion");
  await closeModal();
  await openSwitcherMenu();
  const menuAfterDelete = await menuState();
  console.log("MENU_AFTER_DELETE", JSON.stringify(menuAfterDelete));
  ok(menuAfterDelete.items.length === 1 && menuAfterDelete.items[0].name === "Default" && menuAfterDelete.items[0].checked === "true", "sidebar menu no longer lists the deleted profile");
  await closeMenuWithEscape();

  // 8. 1024x600 layout: switcher menu fits viewport, no body overflow, custom scrollbar rules.
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(350);
  await openSwitcherMenu();
  const compact = await menuState();
  const compactTrigger = await app.evaluate(`(() => {
    const r = document.querySelector(".profile-switcher-btn")?.getBoundingClientRect();
    return r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height } : null;
  })()`);
  console.log("MENU_1024", JSON.stringify(compact), JSON.stringify(compactTrigger));
  ok(compact.menu && compact.menu.rect, "profile menu opens at 1024x600");
  ok(compact.menu.rect.top >= 0 && compact.menu.rect.bottom <= compact.viewport.height + 1, "profile menu fits vertically in the 1024x600 viewport: " + JSON.stringify(compact.menu.rect));
  ok(compact.menu.rect.left >= 0 && compact.menu.rect.right <= compact.viewport.width + 1, "profile menu fits horizontally in the 1024x600 viewport: " + JSON.stringify(compact.menu.rect));
  ok(compact.docOverflow <= 1 && compact.bodyOverflow <= 1, "no horizontal body overflow at 1024x600: doc=" + compact.docOverflow + " body=" + compact.bodyOverflow);
  ok(compact.menu.overflowY === "auto", "profile menu keeps overflow-y auto: " + compact.menu.overflowY);
  ok(compact.menu.scrollbarWidth !== "thin", "profile menu does not use scrollbar-width: thin: " + compact.menu.scrollbarWidth);
  ok(Boolean(compactTrigger) && compactTrigger.top >= 0 && compactTrigger.bottom <= 600 && compactTrigger.left >= 0 && compactTrigger.right <= 1024, "profile switcher trigger visible inside the 1024x600 viewport");
  await shot("profiles-ui-1024.png");
  await closeMenuWithEscape();
  const focus1024 = await app.evaluate(`document.activeElement === document.querySelector(".profile-switcher-btn")`);
  ok(focus1024, "Escape closes the 1024x600 menu and returns focus to the trigger");

  const errors = app.consoleEvents.filter((entry) => entry.type === "error" || entry.type === "exception" || entry.type === "log-error");
  ok(errors.length === 0, "no console errors during the profiles UI flow: " + JSON.stringify(errors.slice(0, 3)));

  console.log("ARTIFACTS", JSON.stringify(shots));
  console.log(failures.length === 0 ? "PROFILES_UI_OK" : "PROFILES_UI_FAILED=" + failures.length);
}

try {
  await main();
} catch (error) {
  ok(false, "unexpected error: " + (error instanceof Error ? error.stack || error.message : String(error)));
  console.log("LOGS_TAIL", logs.join("").slice(-2500));
} finally {
  try {
    holdRelease?.();
  } catch {}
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
