import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "skills-eval-"));
const agentDir = path.join(tmp, "agent");
const project = path.join(tmp, "project");
const home = path.join(tmp, "home");
mkdirSync(path.join(agentDir, "skills"), { recursive: true });
mkdirSync(path.join(project, ".git"), { recursive: true });
mkdirSync(path.join(project, ".pi", "skills"), { recursive: true });
mkdirSync(path.join(home, ".agents", "skills"), { recursive: true });

const savedHome = process.env.HOME;
process.env.HOME = home;

const writeSkill = (dir, content) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "SKILL.md"), content, "utf8");
};

try {
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const skillsMod = await jiti.import(new URL("../../electron/skills.ts", import.meta.url).pathname);
  const trustMod = await jiti.import(new URL("../../electron/project-trust.ts", import.meta.url).pathname);
  const { SkillsService, parseFrontmatter, projectRuntimeSkillPaths } = skillsMod;
  const runtimeMod = await jiti.import(new URL("../../electron/pi-runtime.ts", import.meta.url).pathname);
  const { resolvePiRuntime } = runtimeMod;
  const skillArgsFor = (runtimeAgentDir, runtimeCwd) => {
    const runtime = resolvePiRuntime({
      projectRoot: new URL("../..", import.meta.url).pathname,
      packaged: false,
      resourcesPath: "",
      prefs: {},
      agentDir: runtimeAgentDir,
      baseAgentDir: runtimeAgentDir,
      cwd: runtimeCwd,
    });
    const out = [];
    for (let i = 0; i < runtime.baseArgs.length - 1; i += 1) {
      if (runtime.baseArgs[i] === "--skill") out.push(runtime.baseArgs[i + 1]);
    }
    return out;
  };

  // Frontmatter parser: block scalars, inline arrays, booleans, defaults.
  const fm = parseFrontmatter([
    "---",
    "name: demo-skill",
    "description: >",
    "  Folded description",
    "  over two lines",
    "disable-model-invocation: true",
    "license: MIT",
    "tags: [alpha, beta]",
    "---",
    "Body content",
  ].join("\n"));
  assert(fm.errors.length === 0, "valid frontmatter parses without errors: " + JSON.stringify(fm.errors));
  assert(fm.frontmatter.name === "demo-skill" && fm.frontmatter.description === "Folded description over two lines", "folded scalar parsed: " + JSON.stringify(fm.frontmatter));
  assert(fm.frontmatter["disable-model-invocation"] === true && fm.frontmatter.license === "MIT", "boolean and scalar values parsed");
  assert(Array.isArray(fm.frontmatter.tags) && fm.frontmatter.tags.length === 2 && fm.frontmatter.tags[1] === "beta", "inline array parsed");
  assert(fm.body.trim() === "Body content", "markdown body preserved");
  const fmBlock = parseFrontmatter("---\ndescription: |\n  line one\n  line two\n---\nbody");
  assert(fmBlock.frontmatter.description === "line one\nline two", "literal block scalar keeps newlines: " + JSON.stringify(fmBlock.frontmatter.description));
  const fmMissing = parseFrontmatter("---\nname: broken\nbody without close");
  assert(fmMissing.errors.length > 0 && /closing/i.test(fmMissing.errors[0]), "unterminated frontmatter reports error");
  const fmPlain = parseFrontmatter("# just markdown\n");
  assert(Object.keys(fmPlain.frontmatter).length === 0 && fmPlain.errors.length === 0, "plain markdown without frontmatter is not an error");

  // User skills: valid SKILL.md, plain .md, invalid entries, skipped files, symlink escape, too-large file.
  writeSkill(
    path.join(agentDir, "skills", "deploy-helper"),
    [
      "---",
      "name: deploy-helper",
      "description: Helps deploy the app safely",
      "license: MIT",
      "compatibility: pi-nook>=0.2.9",
      "---",
      "# Deploy helper",
      "Run the deploy checklist.",
    ].join("\n"),
  );
  writeFileSync(
    path.join(agentDir, "skills", "quick.md"),
    "---\nname: quick-note\ndescription: A plain markdown skill\n---\nQuick body\n",
    "utf8",
  );
  writeFileSync(path.join(agentDir, "skills", "README.md"), "No frontmatter here\n", "utf8");
  writeSkill(
    path.join(agentDir, "skills", "missing-desc"),
    "---\nname: missing-desc\n---\nBody\n",
  );
  writeSkill(
    path.join(agentDir, "skills", "bad-name"),
    "---\nname: Bad_Name\ndescription: Has an invalid name\n---\nBody\n",
  );
  writeSkill(
    path.join(agentDir, "skills", "alpha"),
    "---\nname: alpha\ndescription: User alpha skill\n---\nAlpha user\n",
  );
  writeFileSync(
    path.join(tmp, "outside-skill.md"),
    "---\nname: escape-skill\ndescription: Outside the root\n---\nOutside\n",
    "utf8",
  );
  symlinkSync(path.join(tmp, "outside-skill.md"), path.join(agentDir, "skills", "escape.md"));
  writeFileSync(path.join(agentDir, "skills", "big.md"), `---\nname: big\ndescription: Too large\n---\n${"x".repeat(600 * 1024)}\n`, "utf8");

  // Agent (~/.agents/skills) global skill.
  writeSkill(path.join(home, ".agents", "skills", "home-helper"), "---\nname: home-helper\ndescription: From ~/.agents/skills\n---\nHome\n");

  // Project skills (gated by Pi Nook project trust) — including a name conflict with user alpha.
  writeSkill(path.join(project, ".pi", "skills", "proj-helper"), "---\nname: proj-helper\ndescription: Project scoped skill\n---\nProject\n");
  writeSkill(path.join(project, ".pi", "skills", "alpha"), "---\nname: alpha\ndescription: Project alpha duplicate\n---\nAlpha project\n");
  writeSkill(path.join(project, ".agents", "skills", "proj-agents"), "---\nname: proj-agents\ndescription: Project ancestor agents skill\n---\nAgents\n");
  const nestedWorkspace = path.join(project, "packages", "app");
  mkdirSync(nestedWorkspace, { recursive: true });

  // Package skill declared in settings.json (conventional skills/ folder) and a custom plain path.
  mkdirSync(path.join(agentDir, "npm", "node_modules", "demo-skills", "skills", "pack-skill"), { recursive: true });
  writeFileSync(
    path.join(agentDir, "npm", "node_modules", "demo-skills", "package.json"),
    JSON.stringify({ name: "demo-skills", version: "1.0.0" }, null, 2),
    "utf8",
  );
  writeSkill(
    path.join(agentDir, "npm", "node_modules", "demo-skills", "skills", "pack-skill"),
    "---\nname: pack-skill\ndescription: Bundled read-only skill\n---\nPackaged\n",
  );
  const customDir = path.join(tmp, "custom-skill");
  writeSkill(customDir, "---\nname: custom-skill\ndescription: Declared directly in settings\n---\nCustom\n");
  writeFileSync(
    path.join(agentDir, "settings.json"),
    JSON.stringify({ packages: ["npm:demo-skills"], skills: [customDir], theme: "exhibit-nocturne" }, null, 2) + "\n",
    "utf8",
  );

  const service = new SkillsService({ agentDir });
  const state = service.listSkills(project);
  const byName = (name) => state.skills.filter((skill) => skill.name === name);
  assert(state.projectTrusted === false, "project is untrusted by default");
  assert(state.hasUntrustedProjectSkills === true, "untrusted project skills flagged");

  const deploy = byName("deploy-helper")[0];
  assert(deploy && deploy.status === "ok" && deploy.enabled === true, "valid SKILL.md discovered: " + JSON.stringify(byName("deploy-helper")));
  assert(deploy.source === "user" && deploy.scope === "user" && deploy.license === "MIT" && deploy.compatibility === "pi-nook>=0.2.9", "metadata mapped onto entry: " + JSON.stringify(deploy));
  assert(deploy.description === "Helps deploy the app safely" && deploy.dir === path.join(agentDir, "skills", "deploy-helper"), "description and dir populated");

  const quick = byName("quick-note")[0];
  assert(quick && quick.status === "ok" && quick.path.endsWith("quick.md"), "plain markdown skill discovered: " + JSON.stringify(byName("quick-note")));
  assert(byName("README").length === 0, "markdown file without description is skipped");
  const missingDesc = byName("missing-desc")[0];
  assert(missingDesc && missingDesc.status === "invalid" && missingDesc.errors.some((e) => /description is required/i.test(e)), "missing description invalidates SKILL.md: " + JSON.stringify(missingDesc));
  const badName = byName("Bad_Name")[0];
  assert(badName && badName.status === "ok" && badName.warnings.some((w) => /invalid characters/i.test(w)), "invalid skill name reported as warning: " + JSON.stringify(badName));
  const escape = state.skills.find((skill) => skill.path.endsWith("escape.md"));
  assert(escape && escape.status === "invalid" && escape.errors.some((e) => /Symlink escapes/i.test(e)), "symlink escape flagged as invalid: " + JSON.stringify(escape));
  const big = state.skills.find((skill) => skill.path.endsWith("big.md"));
  assert(big && big.errors.some((e) => /too large/i.test(e)), "oversized skill file flagged: " + JSON.stringify(big));
  const homeHelper = byName("home-helper")[0];
  assert(homeHelper && homeHelper.source === "agents" && homeHelper.scope === "user", "~/.agents/skills discovered: " + JSON.stringify(homeHelper));
  assert(byName("custom-skill")[0]?.source === "settings", "plain settings skill path discovered");
  const pack = byName("pack-skill")[0];
  assert(pack && pack.source === "package" && pack.scope === "package" && pack.sourceLabel.includes("demo-skills"), "package skill discovered: " + JSON.stringify(pack));
  assert(byName("proj-helper").length === 0, "untrusted project skill is not listed");
  assert(state.sources.some((source) => source.kind === "project" && source.trusted === false) === false, "untrusted project source is not added");
  assert(state.sources.some((source) => source.kind === "user" && source.count >= 1), "source counts populated");
  assert(projectRuntimeSkillPaths({ agentDir, cwd: project }).length === 0, "projectRuntimeSkillPaths empty for untrusted project");
  const untrustedSkillArgs = skillArgsFor(agentDir, project);
  assert(
    !untrustedSkillArgs.some(
      (arg) => arg.endsWith(path.join(".pi", "skills", "proj-helper")) || arg.endsWith(path.join(".agents", "skills", "proj-agents")),
    ),
    "pi-runtime passes no untrusted project skills: " + JSON.stringify(untrustedSkillArgs.filter((arg) => arg.includes(project))),
  );
  assert(projectRuntimeSkillPaths({ agentDir, cwd: nestedWorkspace }).length === 0, "ancestor project skills hidden for untrusted workspace");

  // Cache: second scan reuses parsed skills by mtime+size.
  const cachedState = service.listSkills(project);
  assert(cachedState.cacheHits >= 1, "second scan reuses parsed cache: " + cachedState.cacheHits);

  // Trust project → project skills appear, duplicate name gets conflict warning.
  trustMod.setProjectTrust(agentDir, project, true);
  const trustedState = service.listSkills(project);
  assert(trustedState.projectTrusted === true && trustedState.hasUntrustedProjectSkills === false, "project trust reflected in state");
  const projHelper = trustedState.skills.find((skill) => skill.name === "proj-helper");
  assert(projHelper && projHelper.source === "project" && projHelper.scope === "project" && projHelper.enabled === true, "trusted project skill listed: " + JSON.stringify(projHelper));
  const runtimePaths = projectRuntimeSkillPaths({ agentDir, cwd: project });
  assert(
    runtimePaths.some((skillPath) => skillPath.endsWith(path.join(".pi", "skills", "proj-helper", "SKILL.md"))) &&
      runtimePaths.some((skillPath) => skillPath.endsWith(path.join(".agents", "skills", "proj-agents", "SKILL.md"))),
    "projectRuntimeSkillPaths returns trusted .pi and workspace .agents skills: " + JSON.stringify(runtimePaths),
  );
  assert(!runtimePaths.some((skillPath) => skillPath.includes("deploy-helper")), "projectRuntimeSkillPaths excludes user skills");
  const trustedSkillArgs = skillArgsFor(agentDir, project);
  assert(
    trustedSkillArgs.some((arg) => arg.endsWith(path.join(".pi", "skills", "proj-helper"))) &&
      trustedSkillArgs.some((arg) => arg.endsWith(path.join(".agents", "skills", "proj-agents"))),
    "pi-runtime passes trusted project skill dirs via --skill: " + JSON.stringify(trustedSkillArgs.filter((arg) => arg.includes(tmp))),
  );
  const nestedRuntimePaths = projectRuntimeSkillPaths({ agentDir, cwd: nestedWorkspace });
  assert(
    nestedRuntimePaths.some((skillPath) => skillPath.endsWith(path.join(".agents", "skills", "proj-agents", "SKILL.md"))) &&
      !nestedRuntimePaths.some((skillPath) => skillPath.endsWith(path.join("proj-helper", "SKILL.md"))),
    "projectRuntimeSkillPaths returns ancestor repo .agents/skills for nested workspace: " + JSON.stringify(nestedRuntimePaths),
  );
  const nestedSkillArgs = skillArgsFor(agentDir, nestedWorkspace);
  assert(
    nestedSkillArgs.some((arg) => arg.endsWith(path.join(".agents", "skills", "proj-agents"))),
    "pi-runtime passes ancestor repo .agents/skills via --skill: " + JSON.stringify(nestedSkillArgs.filter((arg) => arg.includes(tmp))),
  );
  const projectDisabled = service.setEnabled(project, projHelper.path, false);
  assert(projectDisabled.changed === true && !projectDisabled.error, "disable project skill succeeds: " + JSON.stringify(projectDisabled));
  const runtimePathsDisabled = projectRuntimeSkillPaths({ agentDir, cwd: project });
  assert(
    !runtimePathsDisabled.some((skillPath) => skillPath.endsWith(path.join("proj-helper", "SKILL.md"))) &&
      runtimePathsDisabled.some((skillPath) => skillPath.endsWith(path.join("proj-agents", "SKILL.md"))),
    "disabled project skill excluded from runtime paths: " + JSON.stringify(runtimePathsDisabled),
  );
  const disabledSkillArgs = skillArgsFor(agentDir, project);
  assert(
    !disabledSkillArgs.some((arg) => arg.endsWith(path.join(".pi", "skills", "proj-helper"))) &&
      disabledSkillArgs.some((arg) => arg.endsWith(path.join(".agents", "skills", "proj-agents"))),
    "disabled project skill excluded from pi-runtime args",
  );
  const projectEnabled = service.setEnabled(project, projHelper.path, true);
  assert(projectEnabled.changed === true && !projectEnabled.error, "re-enable project skill succeeds: " + JSON.stringify(projectEnabled));
  const alphas = trustedState.skills.filter((skill) => skill.name === "alpha");
  assert(alphas.length === 2, "duplicate skill names from user and project both listed");
  const alphaProject = alphas.find((skill) => skill.source === "project");
  const alphaUser = alphas.find((skill) => skill.source === "user");
  assert(alphaProject && alphaUser, "both user and project alpha entries found");
  assert(alphas.some((skill) => skill.warnings.some((w) => /Name conflicts/i.test(w))), "duplicate names produce a conflict warning: " + JSON.stringify(alphas.map((s) => s.warnings)));

  // readSkill returns the SKILL.md contents and rejects unknown/escaping paths.
  const deployFile = service.readSkill(project, deploy.path);
  assert(deployFile.content.includes("# Deploy helper") && deployFile.truncated === false && deployFile.bytes > 0, "readSkill returns content");
  let unknownError = null;
  try {
    service.readSkill(project, path.join(tmp, "outside-skill.md"));
  } catch (error) {
    unknownError = error;
  }
  assert(unknownError && /not found|escapes/i.test(unknownError.message), "readSkill rejects paths outside the scan: " + unknownError?.message);
  let traversalError = null;
  try {
    service.readSkill(project, "../../outside-skill.md");
  } catch (error) {
    traversalError = error;
  }
  assert(traversalError, "readSkill rejects traversal paths");

  // Enable/disable through settings.json skills patterns.
  const disabled = service.setEnabled(project, deploy.path, false);
  assert(disabled.changed === true && !disabled.error, "disable skill succeeds: " + JSON.stringify(disabled));
  assert(disabled.state.skills.find((skill) => skill.id === deploy.id)?.enabled === false, "disabled skill marked disabled in fresh scan");
  const settingsAfterDisable = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
  assert(settingsAfterDisable.skills.includes(`-${deploy.path}`), "settings.json records negative pattern: " + JSON.stringify(settingsAfterDisable.skills));
  assert(settingsAfterDisable.packages.includes("npm:demo-skills") && settingsAfterDisable.theme === "exhibit-nocturne", "unrelated settings preserved");

  const enabledAgain = service.setEnabled(project, deploy.path, true);
  assert(enabledAgain.changed === true && enabledAgain.state.skills.find((skill) => skill.id === deploy.id)?.enabled === true, "re-enable restores skill");
  const settingsAfterEnable = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
  assert(!settingsAfterEnable.skills.includes(`-${deploy.path}`), "negative pattern removed on re-enable");
  const noop = service.setEnabled(project, deploy.path, true);
  assert(noop.changed === false && !noop.error, "enabling an already enabled skill is a no-op");

  // PERSIST-06: disabling a symlinked skill persists and applies via canonical matching.
  const linkedRealDir = path.join(agentDir, "skills", ".real", "linked-skill");
  writeSkill(linkedRealDir, "---\nname: linked-skill\ndescription: Symlinked user skill for toggle test\n---\nLinked\n");
  symlinkSync(path.join(".real", "linked-skill"), path.join(agentDir, "skills", "linked-skill"));
  const linkedBefore = service.listSkills(project).skills.find((skill) => skill.name === "linked-skill");
  assert(linkedBefore && linkedBefore.enabled === true, "symlinked user skill discovered enabled: " + JSON.stringify(linkedBefore));
  const linkedDisabled = service.setEnabled(project, linkedBefore.path, false);
  assert(linkedDisabled.changed === true && !linkedDisabled.error, "disabling symlinked skill succeeds: " + JSON.stringify(linkedDisabled));
  assert(linkedDisabled.state.skills.find((skill) => skill.name === "linked-skill")?.enabled === false, "symlinked skill disabled in returned state");
  const linkedRescan = service.listSkills(project).skills.find((skill) => skill.name === "linked-skill");
  assert(linkedRescan && linkedRescan.enabled === false, "symlinked skill stays disabled after fresh rescan: " + JSON.stringify(linkedRescan));
  const linkedSettings = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
  assert(linkedSettings.skills.some((item) => typeof item === "string" && item.startsWith("-") && item.includes("linked-skill")), "symlink exclusion persisted in settings: " + JSON.stringify(linkedSettings.skills));
  const linkedEnabled = service.setEnabled(project, linkedBefore.path, true);
  assert(linkedEnabled.changed === true && linkedEnabled.state.skills.find((skill) => skill.name === "linked-skill")?.enabled === true, "symlinked skill re-enable removes canonical exclusion");

  // Package skills are read-only in Pi Nook; unknown skills error cleanly.
  const packDisable = service.setEnabled(project, pack.path, false);
  assert(packDisable.changed === false && /read-only/i.test(packDisable.error || ""), "package skill disable blocked: " + JSON.stringify(packDisable));
  const missingSet = service.setEnabled(project, "nope.md", false);
  assert(missingSet.changed === false && /not found/i.test(missingSet.error || ""), "unknown skill enable/disable reports not found");

  // Trust revoke hides project skills again; cache clear rescans.
  trustMod.setProjectTrust(agentDir, project, false);
  const revoked = service.listSkills(project);
  assert(revoked.projectTrusted === false && !revoked.skills.some((skill) => skill.name === "proj-helper"), "project skills hidden after trust revoke");
  assert(projectRuntimeSkillPaths({ agentDir, cwd: project }).length === 0, "project runtime skills hidden after trust revoke");
  service.clearCache();
  const afterClear = service.listSkills(project);
  assert(afterClear.cacheHits === 0, "clearCache forces re-parse");

  // Built-in source/scope: always-on customization skills are always discovered/enabled/trusted.
  const builtinDir = path.join(tmp, "builtin-skills");
  writeSkill(
    path.join(builtinDir, "nook-always-one"),
    [
      "---",
      "name: nook-always-one",
      "description: Always-on built-in customization skill",
      "always-on: true",
      "license: MIT",
      "---",
      "# Always one",
    ].join("\n"),
  );
  writeSkill(
    path.join(builtinDir, "base-one"),
    "---\nname: base-one\ndescription: Toggleable bundled base skill\nlicense: MIT\n---\n# Base one\n",
  );
  writeSkill(
    path.join(builtinDir, "base-two"),
    "---\nname: base-two\ndescription: Another bundled base skill\n---\n# Base two\n",
  );
  const alwaysFm = parseFrontmatter(readFileSync(path.join(builtinDir, "nook-always-one", "SKILL.md"), "utf8"));
  assert(alwaysFm.frontmatter["always-on"] === true && alwaysFm.errors.length === 0, "always-on frontmatter parsed as boolean");

  const builtinService = new SkillsService({ agentDir, builtinSkillsDir: builtinDir });
  const builtinState = builtinService.listSkills(project);
  const builtinAlways = builtinState.skills.find((skill) => skill.name === "nook-always-one");
  const builtinBase = builtinState.skills.find((skill) => skill.name === "base-one");
  const builtinBaseTwo = builtinState.skills.find((skill) => skill.name === "base-two");
  assert(builtinAlways && builtinAlways.source === "builtin" && builtinAlways.scope === "builtin" && builtinAlways.alwaysOn === true && builtinAlways.enabled === true, "builtin always-on skill discovered with metadata: " + JSON.stringify(builtinAlways));
  assert(builtinAlways.sourceLabel === "Nook built-in", "builtin source label exposed: " + builtinAlways.sourceLabel);
  assert(builtinBase && builtinBase.alwaysOn === undefined && builtinBase.enabled === true && builtinBase.source === "builtin", "bundled base skill enabled by default without alwaysOn");
  assert(builtinBaseTwo && builtinBaseTwo.enabled === true, "second bundled base skill enabled");
  assert(builtinState.sources.some((source) => source.kind === "builtin" && source.trusted === true && source.count === 3), "builtin source info trusted with count: " + JSON.stringify(builtinState.sources.filter((s) => s.kind === "builtin")));
  assert(builtinState.projectTrusted === false && !builtinState.skills.some((skill) => skill.name === "proj-helper"), "builtin skills stay available while untrusted project skills remain hidden");

  // Always-on cannot be disabled; base built-ins are toggleable via settings patterns and runtime filtering.
  const alwaysDisable = builtinService.setEnabled(project, builtinAlways.path, false);
  assert(alwaysDisable.changed === false && /always on/i.test(alwaysDisable.error || ""), "always-on skill disable rejected: " + JSON.stringify(alwaysDisable));
  assert(alwaysDisable.state.skills.find((skill) => skill.name === "nook-always-one")?.enabled === true, "always-on stays enabled after rejected disable");
  const settingsAfterAlways = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
  assert(!(settingsAfterAlways.skills || []).some((item) => typeof item === "string" && item.includes("nook-always-one")), "rejected always-on disable wrote no exclusion pattern");

  const baseDisable = builtinService.setEnabled(project, builtinBase.path, false);
  assert(baseDisable.changed === true && !baseDisable.error, "base built-in skill disable succeeds: " + JSON.stringify(baseDisable));
  assert(baseDisable.state.skills.find((skill) => skill.name === "base-one")?.enabled === false, "disabled base built-in marked disabled");
  const runtimeAfterDisable = skillsMod.builtinRuntimeSkillPaths({ builtinDir, agentDir });
  assert(runtimeAfterDisable.map((skillPath) => path.dirname(skillPath)).includes(path.dirname(builtinAlways.path)), "runtime passes always-on built-in via --skill");
  assert(!runtimeAfterDisable.includes(builtinBase.path) && runtimeAfterDisable.includes(builtinBaseTwo.path), "runtime skips disabled base built-in but keeps enabled sibling: " + JSON.stringify(runtimeAfterDisable));
  const baseEnable = builtinService.setEnabled(project, builtinBase.path, true);
  assert(baseEnable.changed === true && baseEnable.state.skills.find((skill) => skill.name === "base-one")?.enabled === true, "base built-in re-enable restores skill");
  const runtimeAfterEnable = skillsMod.builtinRuntimeSkillPaths({ builtinDir, agentDir });
  assert(runtimeAfterEnable.includes(builtinBase.path), "runtime passes re-enabled base built-in via --skill");

  // PERSIST-06: symlinked bundled skill disable applies in catalog and runtime exclusions.
  const linkedBuiltinReal = path.join(builtinDir, ".real", "linked-base");
  writeSkill(linkedBuiltinReal, "---\nname: linked-base\ndescription: Symlinked bundled base skill\nlicense: MIT\n---\n# Linked base\n");
  symlinkSync(path.join(".real", "linked-base"), path.join(builtinDir, "linked-base"));
  const builtinSymState = builtinService.listSkills(project);
  const symBase = builtinSymState.skills.find((skill) => skill.name === "linked-base");
  assert(symBase && symBase.source === "builtin" && symBase.enabled === true, "symlinked builtin skill discovered enabled: " + JSON.stringify(symBase));
  const symBaseDisable = builtinService.setEnabled(project, symBase.path, false);
  assert(symBaseDisable.changed === true && !symBaseDisable.error, "disabling symlinked builtin succeeds: " + JSON.stringify(symBaseDisable));
  assert(symBaseDisable.state.skills.find((skill) => skill.name === "linked-base")?.enabled === false, "symlinked builtin disabled in state");
  const runtimeSymDisabled = skillsMod.builtinRuntimeSkillPaths({ builtinDir, agentDir });
  assert(!runtimeSymDisabled.some((skillPath) => path.basename(path.dirname(skillPath)) === "linked-base"), "runtime excludes disabled symlinked builtin: " + JSON.stringify(runtimeSymDisabled));
  const symBaseEnable = builtinService.setEnabled(project, symBase.path, true);
  assert(symBaseEnable.changed === true && symBaseEnable.state.skills.find((skill) => skill.name === "linked-base")?.enabled === true, "symlinked builtin re-enable works");

  // Even a stale manual exclusion cannot disable an always-on built-in in the Nook catalog or runtime.
  const staleSettings = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
  staleSettings.skills = [...(staleSettings.skills || []), `-${builtinAlways.path}`];
  writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify(staleSettings, null, 2) + "\n", "utf8");
  const afterStale = builtinService.listSkills(project);
  assert(afterStale.skills.find((skill) => skill.name === "nook-always-one")?.enabled === true, "always-on ignores manual settings exclusion");
  assert(skillsMod.builtinRuntimeSkillPaths({ builtinDir, agentDir }).includes(builtinAlways.path), "runtime still includes always-on despite manual exclusion");

  // Builtin readSkill + project trust separation: trusting the project adds project skills without affecting builtin trust.
  const builtinRead = builtinService.readSkill(project, builtinAlways.path);
  assert(builtinRead.content.includes("# Always one") && builtinRead.bytes > 0, "readSkill reads builtin skill content");
  trustMod.setProjectTrust(agentDir, project, true);
  const builtinTrusted = builtinService.listSkills(project);
  assert(builtinTrusted.projectTrusted === true && builtinTrusted.skills.some((skill) => skill.name === "proj-helper" && skill.scope === "project"), "trusting project adds project skills; builtin stays builtin scope");
  assert(builtinTrusted.skills.find((skill) => skill.name === "nook-always-one")?.scope === "builtin", "builtin scope unchanged by project trust");
  trustMod.setProjectTrust(agentDir, project, false);

  // User skill shadowing a builtin name: both listed, builtin gets conflict warning but remains enabled/always-on.
  writeSkill(path.join(agentDir, "skills", "nook-always-one"), "---\nname: nook-always-one\ndescription: User shadow of builtin name\n---\nShadow\n");
  const shadowState = builtinService.listSkills(project);
  const shadowBuiltin = shadowState.skills.find((skill) => skill.name === "nook-always-one" && skill.source === "builtin");
  const shadowUser = shadowState.skills.find((skill) => skill.name === "nook-always-one" && skill.source === "user");
  assert(shadowBuiltin && shadowUser && shadowBuiltin.enabled === true, "builtin always-on still enabled when user skill shares name");
  assert(shadowBuiltin.warnings.some((warning) => /Name conflicts/i.test(warning)), "duplicate builtin/user name produces conflict warning");

  // Real bundled skills catalog (repo agent/skills): valid frontmatter, unique names, required domains, >= 30 skills.
  const repoRoot = new URL("../..", import.meta.url).pathname;
  const realBuiltinDir = path.join(repoRoot, "agent", "skills");
  const realService = new SkillsService({ agentDir: path.join(tmp, "real-agent"), builtinSkillsDir: realBuiltinDir });
  const realState = realService.listSkills(project);
  const realBuiltin = realState.skills.filter((skill) => skill.source === "builtin");
  assert(realBuiltin.length >= 30, "bundled catalog has at least 30 skills (got " + realBuiltin.length + ")");
  const realAlways = realBuiltin.filter((skill) => skill.alwaysOn === true);
  const realBase = realBuiltin.filter((skill) => skill.alwaysOn !== true);
  assert(realAlways.length >= 13, "bundled always-on customization skills >= 13 (got " + realAlways.length + ")");
  assert(realBase.length >= 15, "bundled base work skills >= 15 (got " + realBase.length + ")");
  assert(realBuiltin.every((skill) => skill.status === "ok" && skill.errors.length === 0), "all bundled skills parse valid: " + JSON.stringify(realBuiltin.filter((skill) => skill.status !== "ok").map((skill) => [skill.name, skill.errors])));
  assert(realBuiltin.every((skill) => skill.warnings.length === 0), "all bundled skills have clean names/descriptions: " + JSON.stringify(realBuiltin.filter((skill) => skill.warnings.length > 0).map((skill) => [skill.name, skill.warnings])));
  assert(new Set(realBuiltin.map((skill) => skill.name)).size === realBuiltin.length, "bundled skill names are unique");
  const requiredAlways = [
    "nook-self-config",
    "nook-themes",
    "nook-routines",
    "nook-providers",
    "nook-permissions",
    "nook-plugins-skills",
    "nook-locales",
    "nook-settings-ui",
    "nook-backup-vault",
    "nook-remote-cli",
    "nook-voice-stt",
    "nook-ide-workspace",
    "nook-memory-profile",
  ];
  const alwaysNames = new Set(realAlways.map((skill) => skill.name));
  for (const name of requiredAlways) assert(alwaysNames.has(name), "always-on customization skill present: " + name);
  for (const name of ["codebase-exploration", "debugging", "testing", "code-review", "git-workflow", "refactoring", "security-review", "ui-ux-polish", "technical-docs", "performance"]) {
    assert(realBase.some((skill) => skill.name === name), "base work skill present: " + name);
  }
  const realPaths = skillsMod.builtinRuntimeSkillPaths({ builtinDir: realBuiltinDir, agentDir: path.join(tmp, "real-agent") });
  assert(realPaths.length === realBuiltin.length, "runtime helper returns every bundled skill when none disabled (" + realPaths.length + "/" + realBuiltin.length + ")");
  assert(realBuiltin.every((skill) => skill.description.length > 20), "bundled skill descriptions are meaningful");

  console.log("SKILLS_OK");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}
