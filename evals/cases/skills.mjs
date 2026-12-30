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
  const { SkillsService, parseFrontmatter } = skillsMod;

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

  // Cache: second scan reuses parsed skills by mtime+size.
  const cachedState = service.listSkills(project);
  assert(cachedState.cacheHits >= 1, "second scan reuses parsed cache: " + cachedState.cacheHits);

  // Trust project → project skills appear, duplicate name gets conflict warning.
  trustMod.setProjectTrust(agentDir, project, true);
  const trustedState = service.listSkills(project);
  assert(trustedState.projectTrusted === true && trustedState.hasUntrustedProjectSkills === false, "project trust reflected in state");
  const projHelper = trustedState.skills.find((skill) => skill.name === "proj-helper");
  assert(projHelper && projHelper.source === "project" && projHelper.scope === "project" && projHelper.enabled === true, "trusted project skill listed: " + JSON.stringify(projHelper));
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

  // Package skills are read-only in Pi Nook; unknown skills error cleanly.
  const packDisable = service.setEnabled(project, pack.path, false);
  assert(packDisable.changed === false && /read-only/i.test(packDisable.error || ""), "package skill disable blocked: " + JSON.stringify(packDisable));
  const missingSet = service.setEnabled(project, "nope.md", false);
  assert(missingSet.changed === false && /not found/i.test(missingSet.error || ""), "unknown skill enable/disable reports not found");

  // Trust revoke hides project skills again; cache clear rescans.
  trustMod.setProjectTrust(agentDir, project, false);
  const revoked = service.listSkills(project);
  assert(revoked.projectTrusted === false && !revoked.skills.some((skill) => skill.name === "proj-helper"), "project skills hidden after trust revoke");
  service.clearCache();
  const afterClear = service.listSkills(project);
  assert(afterClear.cacheHits === 0, "clearCache forces re-parse");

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
