#!/usr/bin/env node
/**
 * LUCAS 定制版安装脚本
 *
 * 把 pi 的「用户级」配置装到 agent 目录（默认 ~/.pi/agent）：
 *   APPEND_SYSTEM.md       全局追加规则（五阶段流程等）
 *   agents/review.md       自动复查用的 review profile（缺了它自动复查会静默失效）
 *   agents/audit.md        一轮结束后的全量复查 profile
 *   agents/settings.json   builtInEnabled / maxConcurrent（缺了 pi 认为内置子代理被关掉，
 *                          review 和 audit 都不派，Agent 工具也不出现）
 *   settings.json          合并 defaultTools（只补齐，不改写）
 *
 * 安装到：PI_CODING_AGENT_DIR / LUCAS_AGENT_DIR（没设就是 ~/.pi/agent）。
 * 桌面客户端（lucas-agent）不需要跑这个脚本：它启动时自动播种到自己的 agent 目录
 * （源码跑是 <app>/runtime/agent，安装版是 %APPDATA%\LUCAS\agent）。这里只用于
 * 想把同一套配置装进已有 agent 目录的场景。
 *
 * 用法：
 *   node scripts/setup-lucas.mjs           安装 / 更新
 *   node scripts/setup-lucas.mjs --dry-run 只看会做什么，不写盘
 *
 * 行为保证：
 *   - 只增不删：被覆盖的旧文件先备份成 <文件名>.bak-<时间戳>
 *   - 幂等：内容已经一样就跳过
 *   - settings.json 只补 defaultTools 里缺的工具；packages / 模型 / 其他键一律不碰
 *   - 尊重用户的选择：已经写了 `-edit` 这种禁用修饰符的工具，不会被重新打开
 *   - pi-web 同时在跑时尽量安全：能拿到 proper-lockfile 就按 pi 的方式加锁写
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ownsAgentDir, runtimeAgentDir } from "../lib/agent-dir.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const SRC = join(REPO, "lucas-setup");

const dryRun = process.argv.slice(2).includes("--dry-run");

// Same rule the app uses for the two override variables, imported rather than
// copied: a second copy would drift, and drifting means these files land
// somewhere the app never reads. The *default* differs on purpose — the app seeds
// its own agent directory itself (see lib/agent-dir.mjs), while this script exists
// for a pi agent directory, which is ~/.pi/agent unless one of the variables says
// otherwise.
const configured = !ownsAgentDir();
const agentDir = configured ? runtimeAgentDir() : join(homedir(), ".pi", "agent");

const done = [];
const skipped = [];
const failed = [];

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

/** 备份到一个没被占用的名字：同一毫秒跑两次也不会互相覆盖。 */
function backup(target) {
  const base = `${target}.bak-${stamp()}`;
  let candidate = base;
  for (let n = 2; existsSync(candidate); n += 1) candidate = `${base}-${n}`;
  if (!dryRun) copyFileSync(target, candidate);
  return candidate;
}

/** 读 JSON，容忍 BOM；空文件按 pi 的习惯当 `{}`（除非要求必须非空）。 */
function readJson(path, label, { allowEmpty = false } = {}) {
  const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "").trim();
  if (!text) {
    if (allowEmpty) return {};
    throw new Error(`${label} 是空文件`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} 不是合法 JSON（${error.message}）`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    const actual = parsed === null ? "null" : Array.isArray(parsed) ? "数组" : typeof parsed;
    throw new Error(`${label} 顶层必须是对象，实际是 ${actual}`);
  }
  return parsed;
}

/** 原样安装一个文件（内容相同则跳过，不同则备份后覆盖）。 */
function installFile(rel, target) {
  try {
    installFileUnsafe(rel, target);
  } catch (error) {
    failed.push(`${rel}：写入失败（${error.message}），原文件未动`);
  }
}

/**
 * `agents/settings.json` holds the subagent switch. A file that exists is the
 * operator's — `builtInEnabled: false` in it is a decision, not a missing default.
 */
function installSubagentSwitch(target) {
  const rel = join("agents", "settings.json");
  if (existsSync(target)) {
    skipped.push(`${rel}：已存在，未改动`);
    return;
  }
  try {
    if (!dryRun) {
      mkdirSync(dirname(target), { recursive: true });
      // The agent dir holds credentials and this file decides what may run: private, as
      // pi-web writes it.
      writeFileSync(target, `${JSON.stringify({ version: 1, builtInEnabled: true, maxConcurrent: 10 }, null, 2)}\n`, {
        mode: 0o600,
      });
    }
    done.push(`${rel}：${dryRun ? "将新建" : "已新建"}（打开子 agent，复查/审计才可用）`);
  } catch (error) {
    failed.push(`${rel}：写入失败（${error.message}），原文件未动`);
  }
}

function installFileUnsafe(rel, target) {
  const source = join(SRC, rel);
  if (!existsSync(source)) {
    failed.push(`${rel}：仓库里缺这个模板文件（${source}）`);
    return;
  }
  const next = readFileSync(source);
  if (existsSync(target)) {
    if (readFileSync(target).equals(next)) {
      skipped.push(`${rel}：已是最新`);
      return;
    }
    const bak = backup(target);
    if (!dryRun) writeFileSync(target, next);
    const bakName = bak.split(/[\\/]/).pop();
    done.push(`${rel}：${dryRun ? `将备份旧文件为 ${bakName}，然后` : `已更新（旧文件备份为 ${bakName}）`}${dryRun ? "更新" : ""}`);
    return;
  }
  if (!dryRun) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, next);
  }
  done.push(dryRun ? `${rel}：将新建` : `${rel}：已新建`);
}

/**
 * 对 settings.json 做加锁的「读-改-写」：和 pi-web 的 lib/global-settings-file.ts 同一把锁。
 * 读和写都在锁内完成，否则 pi-web 在此期间存一次设置就会被这边覆盖。
 * 拿不到 proper-lockfile（没装依赖）时退回无锁，并明确提醒。
 */
async function updateSettingsLocked(path, mutate) {
  let lockfile;
  try {
    ({ default: lockfile } = await import("proper-lockfile"));
  } catch {
    lockfile = undefined;
  }
  if (!dryRun) {
    mkdirSync(dirname(path), { recursive: true });
    try {
      writeFileSync(path, "{}", { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  // dry-run 连锁都不拿：锁会在磁盘上留下 .lock 条目，那就不是「不写盘」了
  if (dryRun) {
    mutate();
    return;
  }
  const write = () => {
    const next = mutate();
    // `undefined` = 什么都不用改；不能无条件重写，否则「跳过」的那次也会重排格式
    if (!next || dryRun) return;
    writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    try {
      chmodSync(path, 0o600);
    } catch {
      // 只读盘 / 权限不足：内容已写对，权限交给系统默认
    }
  };
  if (!lockfile) {
    skipped.push("settings.json：没找到 proper-lockfile（先 npm install），本次无锁写入");
    write();
    return;
  }
  let release;
  try {
    release = await lockfile.lock(path, { realpath: false, retries: 10 });
  } catch (error) {
    throw new Error(`拿不到 settings.json 的锁，可能 pi-web 正在写（${error.message}）`);
  }
  try {
    write();
  } finally {
    await release();
  }
}

/**
 * 合并 settings.json 的 defaultTools。
 * 条目可能是 `name`、`+name`（显式启用）、`-name`（显式禁用）；
 * 已经显式禁用的工具不重新加回——那是用户自己在设置页关掉的。
 */
async function mergeSettings(target) {
  let required;
  const existedBefore = existsSync(target);
  try {
    required = readJson(join(SRC, "settings.json"), "模板 settings.json").defaultTools;
  } catch (error) {
    failed.push(`settings.json：${error.message}，跳过合并`);
    return;
  }
  // 模板里写 `+powershell` 是为了表明「这是增量」；合并逻辑自己决定修饰符，
  // 所以这里先校验、再归一成裸名字，否则会编出 `++powershell`。
  if (!Array.isArray(required) || required.some((tool) => typeof tool !== "string")) {
    failed.push("settings.json：模板里的 defaultTools 不是字符串数组，跳过合并");
    return;
  }
  required = required.map((tool) => tool.replace(/^[+-]/, ""));

  let planned;
  let backupName;
  const noteBackup = () => {
    // 本次才建出来的文件没有「旧内容」可备份
    if (!existedBefore || !existsSync(target)) return;
    backupName = backup(target).split(/[\\/]/).pop();
  };
  try {
    await updateSettingsLocked(target, () => {
      let current = {};
      if (existsSync(target)) current = readJson(target, "现有 settings.json", { allowEmpty: true });
      const entries = current.defaultTools;
      if (entries !== undefined && (!Array.isArray(entries) || entries.some((name) => typeof name !== "string"))) {
        throw new Error("现有 defaultTools 不是字符串数组，跳过合并（文件未改动）");
      }
      const list = entries ?? [];
      const active = new Set(list.map((entry) => entry.replace(/^[+-]/, "")));
      const disabled = new Set(list.filter((entry) => entry.startsWith("-")).map((entry) => entry.slice(1)));
      // The template carries `+powershell` because it is written on Windows; pi only has
      // a usable powershell tool there, so elsewhere it would enable something that
      // cannot run. One filter, before the two lists below read it.
      const wanted = process.platform === "win32" ? required : required.filter((tool) => tool !== "powershell");

      const missing = wanted.filter((tool) => !active.has(tool) && !disabled.has(tool));
      const keptOff = wanted.filter((tool) => disabled.has(tool));
      if (keptOff.length > 0) {
        skipped.push(`settings.json：${keptOff.join(", ")} 已被显式禁用（-name），保持原样`);
      }
      if (missing.length === 0) {
        skipped.push("settings.json：defaultTools 已包含所需工具");
        return undefined;
      }
      // 上游情况一：根本没有 defaultTools（新装）。写差值形式，保留 pi 的默认工具集
      // （read/edit/write/bash），只多一个 powershell。写成纯名字就是整份替换，
      // 在 Linux/macOS 上会连 shell 都没了。
      // Windows 上 bash 走 wsl.exe，而 WSL 常常起不来（默认启动项里 hypervisor 关着）。
      // 与作者环境保持一致：Windows 把 bash 关掉，其他系统保留（那是它们唯一的 shell）。
      const dropBash = process.platform === "win32" && !disabled.has("bash");
      const extra = dropBash ? ["-bash"] : [];
      if (dropBash) {
        skipped.push("settings.json：Windows 上加 -bash（bash 走 WSL，用不了）");
      }
      if (entries === undefined) {
        noteBackup();
        planned = missing;
        return { ...current, defaultTools: [...extra, ...missing.map((tool) => `+${tool}`)] };
      }
      // 上游情况二：已经是 +name / -name 差值形式。继续用 +name 补。
      if (list.some((entry) => entry.startsWith("+") || entry.startsWith("-"))) {
        const deltaMissing = missing.filter((tool) => !list.includes(`+${tool}`));
        if (deltaMissing.length === 0) {
          skipped.push("settings.json：defaultTools 已包含所需工具");
          return undefined;
        }
        if (existsSync(target)) noteBackup();
        planned = deltaMissing;
        return { ...current, defaultTools: [...extra, ...list, ...deltaMissing.map((tool) => `+${tool}`)] };
      }
      // 上游情况三：纯名字列表 = 用户自己收敛过的整份允许集（如只读预设）。
      // 自动往里加工具等于放宽了用户的限制，不代改，只报告。
      skipped.push(`settings.json：现有 defaultTools 是整份允许列表，需手动加上 ${missing.join(", ")}（直接写名字，不要 + 号），未自动改动`);
      return undefined;
    });
  } catch (error) {
    failed.push(`settings.json：${error.message}`);
    return;
  }
  if (planned) {
    const where = backupName ? (dryRun ? `（将备份旧文件为 ${backupName}）` : `（旧文件已备份为 ${backupName}）`) : "";
    done.push(`settings.json：defaultTools 补上 ${planned.join(", ")}${where}`);
  }
}

console.log(`LUCAS setup${dryRun ? "（--dry-run，不会写盘）" : ""}`);
console.log(`  模板: ${SRC}`);
console.log(`  安装到: ${agentDir}\n`);

installFile("APPEND_SYSTEM.md", join(agentDir, "APPEND_SYSTEM.md"));
installFile(join("agents", "review.md"), join(agentDir, "agents", "review.md"));
installFile(join("agents", "audit.md"), join(agentDir, "agents", "audit.md"));
// The profiles above are only offered when pi's subagent switch is on; without this
// file the automatic review/audit loop never fires. `lib/lucas-runtime.ts` seeds the
// same file for the desktop app — this is the same rule outside the app.
installSubagentSwitch(join(agentDir, "agents", "settings.json"));
await mergeSettings(join(agentDir, "settings.json"));

for (const line of done) console.log(`  ✓ ${line}`);
for (const line of skipped) console.log(`  · ${line}`);
for (const line of failed) console.log(`  ✗ ${line}`);

if (failed.length > 0) {
  console.log("\n有项目没装成功，见上面的 ✗。");
  process.exitCode = 1;
} else if (done.length === 0) {
  console.log("\n没有需要改的，环境已经是 LUCAS 配置。");
} else if (dryRun) {
  console.log("\n以上是 --dry-run 预览，去掉参数重跑一次即真正写入。");
} else {
  if (configured) {
    console.log("\n下一步：重启 pi-web 或桌面客户端（或 reload 一次），让新 profile 被读到。");
    console.log("验证自动复查：让 agent 改一个文件，Agents 面板应出现一个 review 子会话。");
  }
}

// Said on every run that installed into an unconfigured directory, including a
// second run with nothing to do: the desktop client points PI_CODING_AGENT_DIR at
// its own agent directory and never reads this one, so silence here would let the
// operator believe it is in effect.
if (!configured && failed.length === 0) {
  console.log(`\n注意：${dryRun ? "将装到" : "已装到"} ${agentDir}，而桌面客户端默认读自己的 agent 目录（安装版是 %APPDATA%\\LUCAS\\agent）。`);
  console.log("要让客户端用这份配置：启动前设 PI_CODING_AGENT_DIR 指向同一个目录。");
}
