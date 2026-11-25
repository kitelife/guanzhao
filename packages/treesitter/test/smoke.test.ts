import { describe, expect, it } from "vitest";
import { TreeSitterService } from "../src/index";

describe("TreeSitterService", () => {
  it("提取 TypeScript 类/方法/函数符号", async () => {
    const src = ["class Foo {", "  bar() { return 1; }", "}", "function baz() {}", ""].join("\n");
    const r = await TreeSitterService.parse("a.ts", src, 1);
    expect(r).not.toBeNull();
    const names = r!.symbols.map((s) => s.name);
    expect(names).toContain("Foo");
    expect(names).toContain("baz");
    const foo = r!.symbols.find((s) => s.name === "Foo")!;
    expect(foo.kind).toBe("class");
    expect(foo.children.map((c) => c.name)).toContain("bar");
    expect(foo.children.find((c) => c.name === "bar")!.kind).toBe("method");
  });

  it("提取 Python 函数（类内函数归为 method）", async () => {
    const src = ["class A:", "    def m(self):", "        pass", "", "def f():", "    pass", ""].join("\n");
    const r = await TreeSitterService.parse("a.py", src, 1);
    expect(r).not.toBeNull();
    const top = r!.symbols;
    const cls = top.find((s) => s.name === "A")!;
    expect(cls.kind).toBe("class");
    expect(cls.children.find((c) => c.name === "m")!.kind).toBe("method");
    expect(top.find((s) => s.name === "f")!.kind).toBe("function");
  });

  it("symbolAtPosition 返回最小包含符号", async () => {
    const src = ["function outer() {", "  const x = 1;", "}", ""].join("\n");
    const sym = await TreeSitterService.symbolAtPosition("a.ts", src, 1, {
      line: 1,
      column: 2,
    });
    expect(sym?.name).toBe("outer");
    expect(sym?.kind).toBe("function");
  });

  it("语法文件缺失时降级返回 null（不抛错，索引可继续）", async () => {
    // tree-sitter-wasms 0.1.13 未提供 markdown 语法；此前会抛
    // "Cannot find module 'tree-sitter-wasms/package.json'" 并中断整个索引构建
    await expect(TreeSitterService.parse("README.markdown", "# 标题", 1)).resolves.toBeNull();
    // 同一进程内其它语言不受影响
    const ok = await TreeSitterService.parse("b.ts", "function b() {}", 2);
    expect(ok?.symbols.map((s) => s.name)).toContain("b");
  });

  it("未知扩展名返回 null", async () => {
    const r = await TreeSitterService.parse("a.unknownext", "hello", 1);
    expect(r).toBeNull();
  });
});
