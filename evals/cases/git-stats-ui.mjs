/**
 * git-stats-ui — v0.4.0 step 14 Git panel diff stats:
 * clean state hides zero totals, staged/unstaged/untracked stats render exact
 * per-file +N -N badges (binary as "-"), accessible summary totals, 1440/1024
 * fit without overflow, Forest Terminal recolor via theme vars and RTL sanity.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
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
const { ok, finish } = createReporter("git-stats-ui");
const temp = makeTempEnv("pi-nook-git-stats-ui-");
const logs = [];
let mock;
let app;

const git = (cwd, args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
  });

const write = (dir, file, content) => {
  const full = path.join(dir, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
};

const initRepo = (dir) => {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.name", "Eval"]);
  git(dir, ["config", "user.email", "eval@example.com"]);
};

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

const shot = async (name) => {
  const file = artifactPath(name);
  await app.screenshot(file);
  console.log("ARTIFACT", file);
  return file;
};

const readPanel = () =>
  app.evaluate(`(() => {
    const groups = [...document.querySelectorAll('.git-group')].map((group) => ({
      label: group.querySelector('.git-group-head > span:first-child')?.textContent?.trim() || '',
      count: group.querySelector('.git-group-count')?.textContent?.trim() || '',
      rows: [...group.querySelectorAll('.git-file-row')].map((row) => {
        const stats = row.querySelector('.git-file-stats');
        const add = row.querySelector('.git-stat-add');
        const del = row.querySelector('.git-stat-del');
        const bin = row.querySelector('.git-stat-bin');
        return {
          path: row.getAttribute('title') || '',
          name: row.querySelector('.git-file-name')?.textContent?.trim() || '',
          stats: stats?.innerText?.replace(/\\s+/g, ' ').trim() || '',
          aria: stats?.getAttribute('aria-label') || '',
          add: add?.textContent?.trim() || null,
          del: del?.textContent?.trim() || null,
          bin: bin?.textContent?.trim() || null,
        };
      }),
    }));
    const total = document.querySelector('.git-total-stats');
    const pill = document.querySelector('.git-worktree-pill');
    const probe = (name) => {
      const el = document.createElement('span');
      el.style.color = 'var(' + name + ')';
      document.body.appendChild(el);
      const color = getComputedStyle(el).color;
      el.remove();
      return color;
    };
    const addNode = total?.querySelector('.git-stat-add');
    const delNode = total?.querySelector('.git-stat-del');
    const rowAdd = document.querySelector('.git-file-stats .git-stat-add');
    const rowDel = document.querySelector('.git-file-stats .git-stat-del');
    return {
      groups,
      pillText: pill?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      pillClass: pill?.className || '',
      totalText: total?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      totalAria: total?.getAttribute('aria-label') || '',
      totalRole: total?.getAttribute('role') || '',
      cards: [...document.querySelectorAll('.git-stat-card')].map((card) => ({
        label: card.querySelector('.git-stat-label')?.textContent?.trim() || '',
        value: card.querySelector('.git-stat-value')?.textContent?.trim() || '',
      })),
      addColor: addNode ? getComputedStyle(addNode).color : '',
      delColor: delNode ? getComputedStyle(delNode).color : '',
      successColor: probe('--success'),
      errorColor: probe('--error'),
      rowAddBg: rowAdd ? getComputedStyle(rowAdd).backgroundColor : '',
      rowDelBg: rowDel ? getComputedStyle(rowDel).backgroundColor : '',
      statBadges: {
        add: document.querySelectorAll('.git-stat-add').length,
        del: document.querySelectorAll('.git-stat-del').length,
      },
    };
  })()`);

try {
  const workspace = temp.workspace;
  initRepo(workspace);
  write(workspace, ".gitignore", "ignored.log\n");
  write(workspace, "staged.txt", "s1\ns2\ns3\n");
  write(workspace, "both.txt", "b1\nb2\nb3\nb4\nb5\n");
  write(workspace, "unstaged.txt", "u1\nu2\nu3\nu4\n");
  write(workspace, "delete.txt", "d1\nd2\nd3\n");
  write(workspace, "staged-delete.txt", "sd1\nsd2\n");
  write(workspace, "old-name.txt", "r1\nr2\nr3\nr4\n");
  write(workspace, "bin.dat", Buffer.concat([Buffer.from("bin"), Buffer.from([0]), Buffer.from("data\n")]));
  git(workspace, ["add", "-A"]);
  git(workspace, ["commit", "-qm", "init"]);

  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_GIT_STATS_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace,
    sessionId: "a1a1a1a1-1111-4111-8111-a1a1a1a1a1a1",
    prefix: "2026-02-13T00-00-00-000Z",
    turns: [{ text: "Git stats fixture prompt", replyText: "Git stats fixture reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: fixture.file, workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await metrics(1440, 920);
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);
  await waitFor(() => app.evaluate(`!document.getElementById('boot-splash')`), 6000).catch(() => {});
  await sleep(200);

  // Open the Git modal (Ctrl+5).
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '5', code: 'Digit5', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.git-panel'))`), 8000);
  await waitFor(() => app.evaluate(`document.querySelector('.modal-title')?.textContent?.trim() === 'Git'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.git-worktree-pill.is-clean'))`), 10000);

  // 1. Clean repository hides zero totals and shows only the clean state.
  const clean = await app.evaluate(`(() => ({
    pillClass: document.querySelector('.git-worktree-pill')?.className || '',
    pillText: document.querySelector('.git-worktree-pill')?.innerText?.replace(/\\s+/g, ' ').trim() || '',
    total: Boolean(document.querySelector('.git-total-stats')),
    rows: document.querySelectorAll('.git-file-row').length,
    empty: document.querySelector('.git-pane-empty')?.innerText?.replace(/\\s+/g, ' ').trim() || '',
    statAdd: document.querySelectorAll('.git-stat-add').length,
    statDel: document.querySelectorAll('.git-stat-del').length,
    statBin: document.querySelectorAll('.git-stat-bin').length,
    topbarStats: Boolean(document.querySelector('.topbar-git-stats')),
    topbarCount: Boolean(document.querySelector('.topbar-git-count')),
  }))()`);
  ok(clean.pillClass.includes("is-clean") && clean.pillText === "Working tree clean", "clean state shows Working tree clean pill: " + clean.pillText);
  ok(!clean.total && clean.rows === 0 && clean.empty === "Working tree clean", "clean state hides file rows and total badges");
  ok(clean.statAdd === 0 && clean.statDel === 0 && clean.statBin === 0, "clean state renders no +N -N badges or zero totals");
  ok(!clean.topbarStats && !clean.topbarCount, "clean state hides TopBar git line totals and count badge");

  // 2. Create the full stats fixture and refresh the Git panel.
  write(workspace, "staged.txt", "S1\ns2\ns3\ns4\ns5\n"); // +3 -1
  write(workspace, "both.txt", "b1\nB2\nb3\nb4\nb5\nb6\n"); // staged +2 -1
  git(workspace, ["add", "staged.txt", "both.txt"]);
  write(workspace, "added.txt", "a1\na2\na3\na4\n"); // +4 -0
  git(workspace, ["add", "added.txt"]);
  git(workspace, ["rm", "-q", "staged-delete.txt"]); // +0 -2
  write(workspace, "bin.dat", Buffer.concat([Buffer.from("bin2"), Buffer.from([0]), Buffer.from("more\n")]));
  git(workspace, ["add", "bin.dat"]);
  git(workspace, ["mv", "old-name.txt", "renamed.txt"]);
  write(workspace, "renamed.txt", "r1\nR2\nr3\nr4\nr5\n"); // rename +2 -1
  git(workspace, ["add", "renamed.txt"]);
  write(workspace, "both.txt", "b1\nB2\nB3\nb4\nb5\nb6\nb7\n"); // worktree +2 -1
  write(workspace, "unstaged.txt", "u1\nU2\nu3\nu4\nu5\n"); // +2 -1
  rmSync(path.join(workspace, "delete.txt")); // unstaged deletion +0 -3
  write(workspace, "untracked.txt", "n1\nn2\nn3\n"); // +3
  write(workspace, "untracked-no-newline.txt", "n1\nn2"); // +2
  write(workspace, "untracked-empty.txt", ""); // +0
  write(workspace, "dir/nested-untracked.md", "m1\nm2\nm3\nm4\n"); // +4
  write(workspace, "untracked space.txt", "sp\n"); // +1
  write(workspace, "untracked-binary.bin", Buffer.concat([Buffer.from("x"), Buffer.from([0]), Buffer.from("y\n")]));
  write(workspace, "ignored.log", "ignored\nignored\n");

  await app.evaluate(`document.querySelector('.git-hero-actions button[title="Refresh repository status"]')?.click()`);
  // 15 DOM rows: 6 staged + 3 changes + 6 untracked (both.txt appears in Staged and Changes).
  await waitFor(() => app.evaluate(`document.querySelectorAll('.git-file-row').length === 15`), 10000);
  await waitFor(() => app.evaluate(`document.querySelector('.git-total-stats .git-stat-add')?.textContent?.trim() === '+25'`), 8000);
  await waitFor(() => app.evaluate(`document.querySelector('.git-total-stats .git-stat-del')?.textContent?.trim() === '-10'`), 8000);
  await sleep(220);

  const panel = await readPanel();
  const rowOf = (groupLabel, filePath) => panel.groups.find((group) => group.label === groupLabel)?.rows.find((row) => row.path === filePath);
  const statsOf = (groupLabel, filePath) => rowOf(groupLabel, filePath)?.stats;

  // Group structure and summary cards.
  ok(panel.groups.map((group) => group.label).join("|") === "Staged|Changes|Untracked", "groups render Staged, Changes, Untracked in order: " + panel.groups.map((g) => g.label).join("|"));
  ok(panel.groups.map((group) => group.count).join("|") === "6|3|6", "group counts are 6/3/6: " + panel.groups.map((g) => g.count).join("|"));
  const cards = Object.fromEntries(panel.cards.map((card) => [card.label, card.value]));
  ok(cards.Staged === "6" && cards.Changes === "3" && cards.Untracked === "6" && cards.Conflicts === "0", "summary cards show counts: " + JSON.stringify(cards));

  // Summary totals, colors, aria.
  ok(panel.pillText.includes("14 changed files") && panel.pillText.includes("+25") && panel.pillText.includes("-10"), "hero summary shows 14 changed files +25 -10: " + panel.pillText);
  ok(panel.totalText === "+25 -10" && panel.totalRole === "group", "summary total group renders +25 -10 with group role: " + panel.totalText);
  ok(panel.totalAria === "Total diff: 25 additions, 10 deletions", "summary total has accessible label: " + panel.totalAria);
  ok(panel.addColor === panel.successColor && panel.delColor === panel.errorColor && panel.addColor !== panel.delColor, `totals use success/error theme colors (${panel.addColor} / ${panel.delColor})`);
  ok(panel.rowAddBg !== "rgba(0, 0, 0, 0)" && panel.rowAddBg !== panel.rowDelBg, "per-file +N/-N badges have theme-derived tints: " + panel.rowAddBg + " / " + panel.rowDelBg);

  const topbarGit = await app.evaluate(`(() => {
    const chip = document.querySelector('.topbar-git');
    const stats = chip?.querySelector('.topbar-git-stats');
    const add = stats?.querySelector('.topbar-git-add');
    const del = stats?.querySelector('.topbar-git-del');
    const probe = (name) => {
      const el = document.createElement('span');
      el.style.color = 'var(' + name + ')';
      document.body.appendChild(el);
      const color = getComputedStyle(el).color;
      el.remove();
      return color;
    };
    return {
      text: chip?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      label: chip?.querySelector('.topbar-git-label')?.textContent?.trim() || '',
      statsText: stats?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      aria: stats?.getAttribute('aria-label') || '',
      role: stats?.getAttribute('role') || '',
      addText: add?.textContent?.trim() || '',
      delText: del?.textContent?.trim() || '',
      addColor: add ? getComputedStyle(add).color : '',
      delColor: del ? getComputedStyle(del).color : '',
      accentStrong: probe('--accent-strong'),
      successColor: probe('--success'),
      errorColor: probe('--error'),
      hasCountBadge: Boolean(chip?.querySelector('.topbar-git-count')),
    };
  })()`);
  ok(Boolean(topbarGit.label) && topbarGit.label !== "Git" && topbarGit.statsText === "+25 -10" && topbarGit.text.includes("+25 -10"), "TopBar shows branch + line totals main-style: " + topbarGit.text);
  ok(topbarGit.addText === "+25" && topbarGit.delText === "-10" && topbarGit.role === "group" && topbarGit.aria === "Total diff: 25 additions, 10 deletions", "TopBar line totals expose accessible group/label: " + JSON.stringify(topbarGit));
  ok(topbarGit.addColor === topbarGit.accentStrong && topbarGit.delColor === topbarGit.accentStrong && topbarGit.addColor !== topbarGit.successColor && topbarGit.addColor !== topbarGit.errorColor, `TopBar +N/-N both use blue accent-strong (${topbarGit.addColor})`);
  ok(!topbarGit.hasCountBadge, "TopBar replaces the changed-count badge with +N -N when line totals exist");

  // Per-file stats: staged, unstaged, combined, rename, binary, untracked.
  ok(statsOf("Staged", "staged.txt") === "+3 -1", "staged.txt row +3 -1: " + statsOf("Staged", "staged.txt"));
  ok(statsOf("Staged", "both.txt") === "+2 -1" && statsOf("Changes", "both.txt") === "+2 -1", "both.txt shows staged and worktree side stats: " + statsOf("Staged", "both.txt") + " / " + statsOf("Changes", "both.txt"));
  ok(statsOf("Staged", "added.txt") === "+4 -0", "added.txt +4 -0: " + statsOf("Staged", "added.txt"));
  ok(statsOf("Staged", "staged-delete.txt") === "+0 -2", "staged-delete.txt +0 -2: " + statsOf("Staged", "staged-delete.txt"));
  const renamedRow = rowOf("Staged", "renamed.txt");
  ok(renamedRow && statsOf("Staged", "renamed.txt") === "+2 -1" && renamedRow.name.includes("old-name.txt") && renamedRow.name.includes("renamed.txt"), "renamed row shows old → new and +2 -1: " + JSON.stringify(renamedRow));
  ok(statsOf("Changes", "unstaged.txt") === "+2 -1", "unstaged.txt +2 -1: " + statsOf("Changes", "unstaged.txt"));
  ok(statsOf("Changes", "delete.txt") === "+0 -3", "delete.txt +0 -3: " + statsOf("Changes", "delete.txt"));
  ok(statsOf("Untracked", "untracked.txt") === "+3 -0", "untracked.txt +3 -0: " + statsOf("Untracked", "untracked.txt"));
  ok(statsOf("Untracked", "untracked-no-newline.txt") === "+2 -0", "untracked-no-newline.txt +2 -0: " + statsOf("Untracked", "untracked-no-newline.txt"));
  ok(statsOf("Untracked", "untracked-empty.txt") === "+0 -0", "untracked-empty.txt +0 -0: " + statsOf("Untracked", "untracked-empty.txt"));
  ok(statsOf("Untracked", "dir/nested-untracked.md") === "+4 -0", "nested untracked file +4 -0: " + statsOf("Untracked", "dir/nested-untracked.md"));
  ok(statsOf("Untracked", "untracked space.txt") === "+1 -0", "space-path untracked file +1 -0: " + statsOf("Untracked", "untracked space.txt"));

  for (const [groupLabel, filePath] of [["Staged", "bin.dat"], ["Untracked", "untracked-binary.bin"]]) {
    const row = rowOf(groupLabel, filePath);
    ok(row && row.stats === "-" && row.bin === "-" && row.add === null && row.del === null && row.aria === "Binary file", `${filePath} renders "-" with Binary file aria: ${JSON.stringify(row)}`);
  }
  const stagedTextRow = rowOf("Staged", "staged.txt");
  ok(stagedTextRow?.aria === "3 lines added, 1 line deleted", "per-file stats expose accessible label: " + stagedTextRow?.aria);
  const bothRows = panel.groups.find((g) => g.label === "Staged")?.rows.filter((r) => r.path === "both.txt").length || 0;
  ok(bothRows === 1 && (panel.groups.find((g) => g.label === "Changes")?.rows || []).some((r) => r.path === "both.txt"), "both.txt appears once in Staged and once in Changes");
  ok(!panel.groups.some((group) => group.rows.some((row) => row.path === "ignored.log")), "ignored file does not render in Git panel");

  // 3. Commit list remains intact.
  await app.evaluate(`[...document.querySelectorAll('.git-tab')].find((el) => el.textContent.includes('Commits'))?.click()`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.git-commit-row').length > 0`), 5000);
  const commitText = await app.evaluate(`document.querySelector('.git-commit-row')?.innerText?.replace(/\\s+/g, ' ').trim() || ''`);
  ok(/init/.test(commitText), "commit list still renders latest commit: " + commitText);
  await app.evaluate(`[...document.querySelectorAll('.git-tab')].find((el) => el.textContent.includes('Changes'))?.click()`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.git-file-row').length === 15`), 5000);
  await sleep(260);

  // 4. 1440x920 screenshot and fit.
  const wideFit = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-card')?.getBoundingClientRect();
    const panel = document.querySelector('.git-panel');
    return {
      card: card ? { w: Math.round(card.width), h: Math.round(card.height), left: Math.round(card.left), top: Math.round(card.top) } : null,
      panelOverflow: panel ? panel.scrollWidth - panel.clientWidth : -1,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(wideFit.card && wideFit.card.w <= 1440 && wideFit.card.h <= 920 && wideFit.card.left >= 0 && wideFit.card.top >= 0, "Git modal fits 1440x920: " + JSON.stringify(wideFit.card));
  ok(wideFit.panelOverflow <= 1 && wideFit.docOverflow <= 0 && wideFit.bodyOverflow <= 0, "Git panel has no horizontal overflow at 1440x920");
  await shot("git-stats-1440.png");

  // 5. 1024x600 fit / zero overflow / screenshot.
  await metrics(1024, 600);
  await sleep(280);
  const compactFit = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-card')?.getBoundingClientRect();
    const panel = document.querySelector('.git-panel');
    const hero = document.querySelector('.git-hero');
    const stats = document.querySelector('.git-stats');
    const split = document.querySelector('.git-split');
    const pane = document.querySelector('.git-files-pane');
    const paneRect = pane?.getBoundingClientRect();
    const rows = [...document.querySelectorAll('.git-file-row')];
    const statsNodes = [...document.querySelectorAll('.git-file-stats')];
    const outside = statsNodes.filter((node) => {
      const rect = node.getBoundingClientRect();
      return paneRect ? rect.right > paneRect.right + 1 || rect.left < paneRect.left - 1 : false;
    }).length;
    return {
      card: card ? { w: Math.round(card.width), h: Math.round(card.height), left: Math.round(card.left), top: Math.round(card.top), bottom: Math.round(card.bottom), right: Math.round(card.right) } : null,
      panelOverflow: panel ? panel.scrollWidth - panel.clientWidth : -1,
      heroOverflow: hero ? hero.scrollWidth - hero.clientWidth : -1,
      statsOverflow: stats ? stats.scrollWidth - stats.clientWidth : -1,
      splitOverflow: split ? split.scrollWidth - split.clientWidth : -1,
      paneOverflow: pane ? pane.scrollWidth - pane.clientWidth : -1,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      rowsOutside: rows.filter((row) => {
        const rect = row.getBoundingClientRect();
        return paneRect ? rect.right > paneRect.right + 1 || rect.left < paneRect.left - 1 : false;
      }).length,
      statsOutside: outside,
      visibleRows: rows.filter((row) => row.getClientRects().length > 0).length,
    };
  })()`);
  ok(compactFit.card && compactFit.card.w <= 1024 && compactFit.card.h <= 600 && compactFit.card.left >= 0 && compactFit.card.top >= 0 && compactFit.card.right <= 1024 && compactFit.card.bottom <= 600, "Git modal fits 1024x600: " + JSON.stringify(compactFit.card));
  ok(compactFit.panelOverflow <= 1 && compactFit.heroOverflow <= 1 && compactFit.statsOverflow <= 1 && compactFit.splitOverflow <= 1 && compactFit.paneOverflow <= 1, `Git panel has zero horizontal overflow at 1024x600 (${compactFit.panelOverflow}/${compactFit.heroOverflow}/${compactFit.statsOverflow}/${compactFit.splitOverflow}/${compactFit.paneOverflow})`);
  ok(compactFit.docOverflow <= 0 && compactFit.bodyOverflow <= 0 && compactFit.rowsOutside === 0 && compactFit.statsOutside === 0, "Git panel rows and stats stay inside the pane at 1024x600: " + JSON.stringify(compactFit));
  ok(compactFit.visibleRows > 0, "Git file rows are visible at 1024x600");
  await shot("git-stats-1024.png");
  await metrics(1440, 920);
  await sleep(240);

  // 6. Forest Terminal recolor via theme variables/color-mix.
  const nocturne = await app.evaluate(`(() => {
    const hero = document.querySelector('.git-hero');
    const card = document.querySelector('.git-stat-card');
    const activeRow = document.querySelector('.git-file-row.is-active');
    return {
      heroBg: hero ? getComputedStyle(hero).backgroundImage : '',
      cardBg: card ? getComputedStyle(card).backgroundColor : '',
      activeRowBg: activeRow ? getComputedStyle(activeRow).backgroundColor : '',
      stage: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase(),
    };
  })()`);
  const forestTheme = await app.evaluate(`(async () => {
    const list = await window.piDesktop.themes.list();
    const forest = list.themes.find((theme) => theme.id === 'forest-terminal');
    await window.piDesktop.themes.setActive('forest-terminal');
    return forest ? { bg: forest.tokens.bg.toLowerCase() } : null;
  })()`);
  ok(Boolean(forestTheme), "Forest Terminal theme available for Git recolor check");
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'forest-terminal'`), 5000);
  await waitFor(() => app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim().toLowerCase() === ${JSON.stringify(forestTheme?.bg || "")}`), 4000);
  await sleep(200);
  const forest = await app.evaluate(`(() => {
    const hero = document.querySelector('.git-hero');
    const card = document.querySelector('.git-stat-card');
    const activeRow = document.querySelector('.git-file-row.is-active');
    const probe = (name) => {
      const el = document.createElement('span');
      el.style.color = 'var(' + name + ')';
      document.body.appendChild(el);
      const color = getComputedStyle(el).color;
      el.remove();
      return color;
    };
    const add = document.querySelector('.git-total-stats .git-stat-add');
    const del = document.querySelector('.git-total-stats .git-stat-del');
    return {
      heroBg: hero ? getComputedStyle(hero).backgroundImage : '',
      cardBg: card ? getComputedStyle(card).backgroundColor : '',
      activeRowBg: activeRow ? getComputedStyle(activeRow).backgroundColor : '',
      stage: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase(),
      addColor: add ? getComputedStyle(add).color : '',
      delColor: del ? getComputedStyle(del).color : '',
      successColor: probe('--success'),
      errorColor: probe('--error'),
      topbarAddColor: document.querySelector('.topbar-git-stats .topbar-git-add') ? getComputedStyle(document.querySelector('.topbar-git-stats .topbar-git-add')).color : '',
      topbarDelColor: document.querySelector('.topbar-git-stats .topbar-git-del') ? getComputedStyle(document.querySelector('.topbar-git-stats .topbar-git-del')).color : '',
      topbarAccentStrong: probe('--accent-strong'),
    };
  })()`);
  ok(forest.stage === forestTheme.bg && forest.cardBg !== nocturne.cardBg && forest.heroBg !== nocturne.heroBg && forest.activeRowBg !== nocturne.activeRowBg, "Git hero/cards/active row recolor under Forest Terminal via theme variables");
  ok(forest.addColor === forest.successColor && forest.delColor === forest.errorColor, "Git +N/-N stats still resolve theme success/error vars under Forest Terminal");
  ok(forest.topbarAddColor === forest.topbarAccentStrong && forest.topbarDelColor === forest.topbarAccentStrong, "TopBar +N/-N line totals recolor via accent-strong under Forest Terminal");
  await app.evaluate(`window.piDesktop.themes.setActive('nocturne')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await sleep(140);

  // 7. RTL sanity: layout mirrors, stats stay LTR, no overflow.
  const rtl = await app.evaluate(`(() => {
    document.documentElement.dir = 'rtl';
    document.documentElement.lang = 'ar';
    const panel = document.querySelector('.git-panel');
    const total = document.querySelector('.git-total-stats');
    const fileStats = document.querySelector('.git-file-stats');
    const topbarStats = document.querySelector('.topbar-git-stats');
    const row = document.querySelector('.git-file-row');
    const split = document.querySelector('.git-split');
    const result = {
      panelDir: getComputedStyle(panel).direction,
      totalDir: getComputedStyle(total).direction,
      fileStatsDir: getComputedStyle(fileStats).direction,
      topbarStatsDir: getComputedStyle(topbarStats).direction,
      rowAlign: getComputedStyle(row).textAlign,
      splitOverflow: split.scrollWidth - split.clientWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
    document.documentElement.dir = 'ltr';
    document.documentElement.lang = 'en';
    return result;
  })()`);
  ok(rtl.panelDir === "rtl" && rtl.totalDir === "ltr" && rtl.fileStatsDir === "ltr" && rtl.topbarStatsDir === "ltr", "Git panel mirrors in RTL while +N/-N stats (and TopBar stats) stay LTR");
  ok((rtl.rowAlign === "start" || rtl.rowAlign === "right") && rtl.splitOverflow <= 1 && rtl.docOverflow <= 0, "Git file rows align with RTL logical properties and do not overflow: " + JSON.stringify(rtl));

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during Git stats UI flow: " + JSON.stringify(badConsole.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-1800));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    mock?.server?.closeAllConnections?.();
    mock?.server?.close?.();
  } catch {}
  try {
    temp.cleanup();
  } catch {}
  const passed = finish();
  process.exit(passed ? 0 : 1);
}
