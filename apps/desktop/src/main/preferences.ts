/**
 * 应用偏好（M4）—— 目前承载 ContextProvider 启停配置。
 * 存储于 userData/preferences.json；与项目数据（笔记/索引）分离。
 */
import fs from "node:fs";
import path from "node:path";

export interface AppPreferences {
  /** 被用户关闭的 ContextProvider id */
  disabledContextProviders: string[];
}

const DEFAULTS: AppPreferences = { disabledContextProviders: [] };

export class PreferencesStore {
  private data: AppPreferences = { ...DEFAULTS };
  private readonly filePath: string;

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, "preferences.json");
    this.load();
  }

  get disabledContextProviders(): string[] {
    return [...this.data.disabledContextProviders];
  }

  setProviderEnabled(id: string, enabled: boolean): void {
    const set = new Set(this.data.disabledContextProviders);
    if (enabled) set.delete(id);
    else set.add(id);
    this.data.disabledContextProviders = [...set];
    this.save();
  }

  private load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<AppPreferences>;
      this.data = {
        disabledContextProviders: Array.isArray(raw.disabledContextProviders)
          ? raw.disabledContextProviders.filter((v): v is string => typeof v === "string")
          : [],
      };
    } catch {
      /* 首次运行或文件损坏：使用默认值 */
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, this.filePath);
  }
}
