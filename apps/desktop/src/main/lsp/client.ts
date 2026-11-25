/**
 * LspSession —— 单个 language server 进程的 JSON-RPC 会话（设计文档 5.3）。
 * 纯 Node，不依赖 electron（便于集成测试）。
 */
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
  type MessageConnection,
} from "vscode-jsonrpc/node";
import {
  DefinitionRequest,
  DidOpenTextDocumentNotification,
  DocumentSymbolRequest,
  ExitNotification,
  HoverRequest,
  InitializeRequest,
  InitializedNotification,
  PublishDiagnosticsNotification,
  ReferencesRequest,
  ShutdownRequest,
  type DocumentSymbol,
  type SymbolInformation,
} from "vscode-languageserver-protocol";
import type {
  DiagnosticInfo,
  HoverInfo,
  LocationRef,
  Position,
  Range,
  SymbolKind,
  SymbolNode,
} from "@guanzhao/protocol";
import { symbolId } from "@guanzhao/shared";

const REQUEST_TIMEOUT = 10_000;

export function pathToUri(absPath: string): string {
  return "file://" + absPath.split(path.sep).join("/");
}

export function uriToPath(uri: string): string {
  return decodeURIComponent(uri.replace(/^file:\/\//, ""));
}

function toRange(r: { start: { line: number; character: number }; end: { line: number; character: number } }): Range {
  return {
    start: { line: r.start.line, column: r.start.character },
    end: { line: r.end.line, column: r.end.character },
  };
}

/** LSP SymbolKind 数值 → 我们的 SymbolKind */
function mapSymbolKind(k: number): SymbolKind {
  switch (k) {
    case 5:
      return "class";
    case 10:
      return "enum";
    case 11:
      return "interface";
    case 23:
      return "struct";
    case 6:
    case 9: // constructor
      return "method";
    case 12:
      return "function";
    default:
      return "block";
  }
}

function toSymbolNode(
  s: DocumentSymbol | SymbolInformation,
  relPath: string,
  language: string,
): SymbolNode {
  if ("location" in s) {
    // SymbolInformation（扁平）
    return {
      id: symbolId(relPath, s.location.range.start.line, s.location.range.end.line),
      kind: mapSymbolKind(s.kind),
      name: s.name,
      signature: s.name,
      range: toRange(s.location.range),
      fullRange: toRange(s.location.range),
      children: [],
      language,
    };
  }
  // DocumentSymbol（层级）
  return {
    id: symbolId(relPath, s.range.start.line, s.range.end.line),
    kind: mapSymbolKind(s.kind),
    name: s.name,
    signature: s.detail ? `${s.name} — ${s.detail}` : s.name,
    range: toRange(s.selectionRange),
    fullRange: toRange(s.range),
    children: (s.children ?? []).map((c) => toSymbolNode(c, relPath, language)),
    language,
  };
}

export interface LspSessionOptions {
  languageId: string;
  command: string;
  args: string[];
  /** 项目根（绝对路径） */
  rootPath: string;
  /** 诊断推送回调（server publishDiagnostics） */
  onDiagnostics?: (relPath: string, diagnostics: DiagnosticInfo[]) => void;
}

export class LspSession {
  private connection: MessageConnection | null = null;
  private proc: ChildProcess | null = null;
  private openedDocs = new Map<string, number>(); // uri -> version
  private settled = false;
  dead = false;
  supportsSymbols = false;

  constructor(private opts: LspSessionOptions) {}

  get languageId(): string {
    return this.opts.languageId;
  }

  async start(): Promise<void> {
    const proc = spawn(this.opts.command, this.opts.args, {
      cwd: this.opts.rootPath,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env },
    });
    proc.on("exit", () => {
      this.dead = true;
    });
    proc.stderr?.on("data", () => {
      /* server 日志暂不处理，M3 接日志面板 */
    });

    const connection = createMessageConnection(
      new StreamMessageReader(proc.stdout!),
      new StreamMessageWriter(proc.stdin!),
    );
    connection.onClose(() => {
      this.dead = true;
    });
    connection.onError(() => {
      /* 请求级错误由各请求 Promise 处理 */
    });
    connection.onNotification(PublishDiagnosticsNotification.type, (params) => {
      if (!this.opts.onDiagnostics) return;
      const rel = path.relative(this.opts.rootPath, uriToPath(params.uri)).split(path.sep).join("/");
      const diags: DiagnosticInfo[] = (params.diagnostics ?? []).map((d) => ({
        path: rel,
        range: toRange(d.range),
        severity: d.severity ?? 1,
        message: typeof d.message === "string" ? d.message : d.message.value,
        source: d.source,
        code: d.code !== undefined ? String(d.code) : undefined,
      }));
      this.opts.onDiagnostics(rel, diags);
    });
    connection.listen();

    const initResult = await this.withTimeout(
      connection.sendRequest(InitializeRequest.type, {
        processId: process.pid,
        rootUri: pathToUri(this.opts.rootPath),
        workspaceFolders: [{ uri: pathToUri(this.opts.rootPath), name: path.basename(this.opts.rootPath) }],
        capabilities: {
          textDocument: {
            hover: { contentFormat: ["markdown", "plaintext"] },
            definition: { linkSupport: true },
            references: {},
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            synchronization: {},
            // 部分 server（如 typescript-language-server）检查该能力声明后才推送诊断
            publishDiagnostics: { relatedInformation: true, versionSupport: false },
          },
          workspace: { workspaceFolders: true },
        },
      }),
      15_000,
      "initialize",
    );

    this.supportsSymbols = Boolean(
      (initResult as { capabilities?: { documentSymbolProvider?: unknown } }).capabilities
        ?.documentSymbolProvider,
    );
    await connection.sendNotification(InitializedNotification.type, {});
    this.connection = connection;
    this.proc = proc;
  }

  private withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
    return Promise.race([
      p,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`LSP ${label} 超时（${ms}ms）`)), ms),
      ),
    ]);
  }

  private get conn(): MessageConnection {
    if (this.dead || !this.connection) throw new Error("LSP 会话已断开");
    return this.connection;
  }

  /**
   * 工程加载竞态防护：tsserver 等 server 启动后异步扫描工作区建立模块图，
   * 首个请求过早发出会导致别名解析不完整（定义跳到 import 绑定而非真实声明）。
   * 会话内只等一次；配合 definition() 的自跳重试兜底。
   */
  private async settle(): Promise<void> {
    if (this.settled) return;
    this.settled = true;
    await new Promise((r) => setTimeout(r, 1200));
  }

  /** 只读工具无需同步变更：首次使用 didOpen，版本不变不重发 */
  private async ensureOpen(relPath: string, text: string): Promise<string> {
    const abs = path.resolve(this.opts.rootPath, relPath);
    const uri = pathToUri(abs);
    if (!this.openedDocs.has(uri)) {
      const version = 1;
      await this.conn.sendNotification(DidOpenTextDocumentNotification.type, {
        textDocument: { uri, languageId: this.opts.languageId, version, text },
      });
      this.openedDocs.set(uri, version);
    }
    return uri;
  }

  async hover(relPath: string, text: string, pos: Position): Promise<HoverInfo | null> {
    await this.settle();
    const uri = await this.ensureOpen(relPath, text);
    const result = await this.withTimeout(
      this.conn.sendRequest(HoverRequest.type, {
        textDocument: { uri },
        position: { line: pos.line, character: pos.column },
      }),
      REQUEST_TIMEOUT,
      "hover",
    );
    if (!result) return null;
    const h = result as { contents: unknown; range?: unknown };
    const contents = typeof h.contents === "string"
      ? h.contents
      : (h.contents as { value?: string })?.value ?? JSON.stringify(h.contents);
    return {
      contents,
      range: h.range ? toRange(h.range as Parameters<typeof toRange>[0]) : undefined,
    };
  }

  async definition(relPath: string, text: string, pos: Position): Promise<LocationRef[]> {
    await this.settle();
    const uri = await this.ensureOpen(relPath, text);
    const ask = async () => {
      const result = await this.withTimeout(
        this.conn.sendRequest(DefinitionRequest.type, {
          textDocument: { uri },
          position: { line: pos.line, character: pos.column },
        }),
        REQUEST_TIMEOUT,
        "definition",
      );
      return this.normalizeLocations(result);
    };
    let refs = await ask();
    // 自跳重试：全部结果落在源文件内的别名跳（import 绑定）= 模块图未就绪，稍候重试一次
    const selfHopOnly =
      refs.length > 0 &&
      refs.every(
        (r) => r.path === relPath && (r.range.start.line !== pos.line || r.range.start.column !== pos.column),
      );
    if (selfHopOnly) {
      await new Promise((r) => setTimeout(r, 800));
      refs = await ask();
    }
    return refs;
  }

  async references(relPath: string, text: string, pos: Position): Promise<LocationRef[]> {
    await this.settle();
    const uri = await this.ensureOpen(relPath, text);
    const result = await this.withTimeout(
      this.conn.sendRequest(ReferencesRequest.type, {
        textDocument: { uri },
        position: { line: pos.line, character: pos.column },
        context: { includeDeclaration: true },
      }),
      REQUEST_TIMEOUT,
      "references",
    );
    return this.normalizeLocations(result);
  }

  async documentSymbols(relPath: string, text: string): Promise<SymbolNode[]> {
    await this.settle();
    const uri = await this.ensureOpen(relPath, text);
    const result = await this.withTimeout(
      this.conn.sendRequest(DocumentSymbolRequest.type, { textDocument: { uri } }),
      REQUEST_TIMEOUT,
      "documentSymbol",
    );
    if (!Array.isArray(result)) return [];
    return result.map((s) => toSymbolNode(s, relPath, this.opts.languageId));
  }

  private normalizeLocations(result: unknown): LocationRef[] {
    if (!result) return [];
    const arr = Array.isArray(result) ? result : [result];
    return arr.flatMap((item) => {
      const loc = item as {
        uri?: string;
        range?: Parameters<typeof toRange>[0];
        targetUri?: string;
        targetSelectionRange?: Parameters<typeof toRange>[0];
      };
      const uri = loc.uri ?? loc.targetUri;
      const range = loc.range ?? loc.targetSelectionRange;
      if (!uri || !range) return [];
      const abs = uriToPath(uri);
      return [
        {
          path: path.relative(this.opts.rootPath, abs).split(path.sep).join("/"),
          range: toRange(range),
        },
      ];
    });
  }

  async dispose(): Promise<void> {
    if (this.connection && !this.dead) {
      try {
        await this.withTimeout(this.connection.sendRequest(ShutdownRequest.type), 3_000, "shutdown");
        await this.connection.sendNotification(ExitNotification.type);
      } catch {
        /* 尽力而为 */
      }
    }
    this.dead = true;
    this.connection?.dispose();
    this.proc?.kill();
  }
}
