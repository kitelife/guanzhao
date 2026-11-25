/**
 * 设置服务 —— language server 检测/安装引导、pi 配置状态（设计文档 5.8 / M3）。
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { LANGUAGES, type LanguageEntry } from "@guanzhao/lang-registry";

// 不能命名为 `require`：主进程产物是 ESM，Rolldown 会注入顶层 `const require`（CJS 互操作 shim），
// 同名声明会导致启动时报 "Identifier 'require' has already been declared"。
const nodeRequire = createRequire(import.meta.url);

/** 各 server 的推荐安装命令（空 = 需手动安装，仅展示） */
const INSTALL_COMMANDS: Record<string, string> = {
  "typescript-language-server": "npm i -g typescript-language-server typescript",
  "pyright-langserver": "npm i -g pyright",
  gopls: "go install golang.org/x/tools/gopls@latest",
  "rust-analyzer": "rustup component add rust-analyzer",
  "kotlin-language-server": "npm i -g kotlin-language-server",
  intelephense: "npm i -g intelephense",
};

export interface LspServerStatus {
  languageId: string;
  displayName: string;
  command: string;
  found: boolean;
  active: boolean;
  installCmd: string;
  /** 是否支持一键安装（npm/go/rustup） */
  autoInstallable: boolean;
}

function commandExists(cmd: string): boolean {
  const checker = process.platform === "win32" ? "where" : "which";
  const r = spawnSync(checker, [cmd], { stdio: "ignore" });
  return r.status === 0;
}

export function lspServerStatus(activeIds: string[]): LspServerStatus[] {
  const seen = new Set<string>();
  const out: LspServerStatus[] = [];
  for (const entry of LANGUAGES) {
    if (!entry.lsp || seen.has(entry.lsp.command)) continue;
    seen.add(entry.lsp.command);
    const installCmd = INSTALL_COMMANDS[entry.lsp.command] ?? "";
    out.push({
      languageId: entry.id,
      displayName: entry.displayName,
      command: entry.lsp.command,
      found: commandExists(entry.lsp.command),
      active: activeIds.includes(entry.id),
      installCmd,
      autoInstallable: installCmd.startsWith("npm ") || installCmd.startsWith("go ") || installCmd.startsWith("rustup "),
    });
  }
  return out;
}

/** 一键安装（执行推荐安装命令，返回输出摘要） */
export function installLsp(command: string): Promise<{ ok: boolean; output: string }> {
  const installCmd = INSTALL_COMMANDS[command];
  if (!installCmd) {
    return Promise.resolve({ ok: false, output: "该 server 无一键安装命令，请参照文档手动安装。" });
  }
  return new Promise((resolve) => {
    const child = spawn(installCmd, { shell: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const cap = (chunk: Buffer) => {
      out += chunk.toString();
      if (out.length > 8000) out = out.slice(-8000);
    };
    child.stdout?.on("data", cap);
    child.stderr?.on("data", cap);
    const timer = setTimeout(() => {
      child.kill();
      resolve({ ok: false, output: out + "\n（安装超时 120s，已中止）" });
    }, 120_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, output: out.slice(-4000) });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, output: String(err) });
    });
  });
}

export interface PiStatus {
  /** pi CLI 可用（pi-coding-agent 包内自带） */
  cliAvailable: boolean;
  /** ~/.pi/agent/mcp.json 已注册 guanzhao-code */
  mcpConfigured: boolean;
  /** ~/.pi/agent 存在（凭证目录） */
  agentDirExists: boolean;
  configDir: string;
}

export function piStatus(): PiStatus {
  const agentDir = path.join(os.homedir(), ".pi", "agent");
  let mcpConfigured = false;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(agentDir, "mcp.json"), "utf8"));
    mcpConfigured = Boolean(cfg.mcpServers?.["guanzhao-code"]);
  } catch {
    /* 无配置 */
  }
  let cliAvailable = false;
  try {
    nodeRequire.resolve("@earendil-works/pi-coding-agent/package.json");
    cliAvailable = true;
  } catch {
    /* 不应发生 */
  }
  return {
    cliAvailable,
    mcpConfigured,
    agentDirExists: fs.existsSync(agentDir),
    configDir: agentDir,
  };
}

export function languageEntriesWithLsp(): LanguageEntry[] {
  return LANGUAGES.filter((l) => l.lsp);
}
