/**
 * 回答规范（system prompt 追加段）—— 写入文件后经 pi 的 --append-system-prompt 注入
 * （设计文档 5.7"提示模板随应用分发"的落地形式；pi 的 APPEND_SYSTEM 机制）。
 */
import fs from "node:fs";
import path from "node:path";

export const SYSTEM_PROMPT = `# 回答规范（代码阅读助手）

你正在帮助用户理解一个代码库，回答时严格遵守：

1. 结论先行，必要时给出代码依据；不确定时明确说"不确定"，不要编造。
2. 引用代码时使用 [相对路径:起始行-结束行] 格式（例如 [src/main.ts:10-25]），便于用户点击跳转；只引用上下文中真实存在的代码。
3. 用用户提问的语言回答（默认中文）。
4. 上下文段可能被截断并标注"省略 N 行"，此时基于已有信息作答并说明。
5. 需要更多代码时，优先使用 mcp__guanzhao-code__ 工具（search_code 检索、get_symbols 结构、read_scope 精读），工具均为只读。`;

/** 把规范写入 userData，返回文件路径（幂等覆盖） */
export function writePromptSpec(userDataDir: string): string {
  const dir = path.join(userDataDir, "prompt");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "answer-spec.md");
  fs.writeFileSync(file, SYSTEM_PROMPT);
  return file;
}
