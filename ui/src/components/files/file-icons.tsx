import type { ReactElement } from "react";
import type { IconType } from "react-icons";
import {
  SiC,
  SiCplusplus,
  SiCss,
  SiGnubash,
  SiGo,
  SiHtml5,
  SiJavascript,
  SiKotlin,
  SiLess,
  SiMarkdown,
  SiOpenjdk,
  SiPhp,
  SiPython,
  SiRuby,
  SiRust,
  SiSass,
  SiSwift,
  SiToml,
  SiTypescript,
  SiYaml,
} from "react-icons/si";
import {
  VscBeaker,
  VscFile,
  VscFileBinary,
  VscFileCode,
  VscFileMedia,
  VscFolder,
  VscFolderOpened,
  VscGitBranch,
  VscGithubInverted,
  VscJson,
  VscPackage,
  VscSettingsGear,
} from "react-icons/vsc";

interface IconSpec {
  key: string;
  Icon: IconType;
  /** CSS custom-property suffix; the color itself lives in styles.css per theme */
  token: string;
}

const spec = (key: string, Icon: IconType, token = key): IconSpec => ({ key, Icon, token });

const BY_LANGUAGE: Record<string, IconSpec> = {
  typescript: spec("typescript", SiTypescript),
  javascript: spec("javascript", SiJavascript),
  python: spec("python", SiPython),
  rust: spec("rust", SiRust),
  go: spec("go", SiGo),
  java: spec("java", SiOpenjdk),
  c: spec("c", SiC),
  cpp: spec("cpp", SiCplusplus),
  kotlin: spec("kotlin", SiKotlin),
  ruby: spec("ruby", SiRuby),
  php: spec("php", SiPhp),
  swift: spec("swift", SiSwift),
  protobuf: spec("protobuf", VscFileCode),
  markdown: spec("markdown", SiMarkdown),
  json: spec("json", VscJson),
  css: spec("css", SiCss),
  scss: spec("sass", SiSass),
  less: spec("less", SiLess),
  html: spec("html", SiHtml5),
  yaml: spec("yaml", SiYaml),
};

const BY_EXTENSION: Record<string, IconSpec> = {
  ts: BY_LANGUAGE.typescript,
  tsx: BY_LANGUAGE.typescript,
  mts: BY_LANGUAGE.typescript,
  cts: BY_LANGUAGE.typescript,
  js: BY_LANGUAGE.javascript,
  jsx: BY_LANGUAGE.javascript,
  mjs: BY_LANGUAGE.javascript,
  cjs: BY_LANGUAGE.javascript,
  py: BY_LANGUAGE.python,
  pyi: BY_LANGUAGE.python,
  rs: BY_LANGUAGE.rust,
  go: BY_LANGUAGE.go,
  java: BY_LANGUAGE.java,
  c: BY_LANGUAGE.c,
  h: BY_LANGUAGE.c,
  cc: BY_LANGUAGE.cpp,
  cpp: BY_LANGUAGE.cpp,
  cxx: BY_LANGUAGE.cpp,
  hpp: BY_LANGUAGE.cpp,
  hh: BY_LANGUAGE.cpp,
  hxx: BY_LANGUAGE.cpp,
  kt: BY_LANGUAGE.kotlin,
  kts: BY_LANGUAGE.kotlin,
  rb: BY_LANGUAGE.ruby,
  rake: BY_LANGUAGE.ruby,
  php: BY_LANGUAGE.php,
  swift: BY_LANGUAGE.swift,
  proto: BY_LANGUAGE.protobuf,
  md: BY_LANGUAGE.markdown,
  markdown: BY_LANGUAGE.markdown,
  mdx: BY_LANGUAGE.markdown,
  json: BY_LANGUAGE.json,
  jsonc: BY_LANGUAGE.json,
  yaml: BY_LANGUAGE.yaml,
  yml: BY_LANGUAGE.yaml,
  toml: spec("toml", SiToml),
  ini: spec("config", VscSettingsGear),
  conf: spec("config", VscSettingsGear),
  cfg: spec("config", VscSettingsGear),
  properties: spec("config", VscSettingsGear),
  env: spec("config", VscSettingsGear),
  sh: spec("shell", SiGnubash),
  bash: spec("shell", SiGnubash),
  zsh: spec("shell", SiGnubash),
  fish: spec("shell", SiGnubash),
  html: BY_LANGUAGE.html,
  htm: BY_LANGUAGE.html,
  css: BY_LANGUAGE.css,
  scss: BY_LANGUAGE.scss,
  sass: BY_LANGUAGE.scss,
  less: BY_LANGUAGE.less,
  png: spec("image", VscFileMedia),
  jpg: spec("image", VscFileMedia),
  jpeg: spec("image", VscFileMedia),
  gif: spec("image", VscFileMedia),
  svg: spec("image", VscFileMedia),
  webp: spec("image", VscFileMedia),
  ico: spec("image", VscFileMedia),
  bmp: spec("image", VscFileMedia),
  avif: spec("image", VscFileMedia),
  pdf: spec("binary", VscFileBinary),
  zip: spec("binary", VscFileBinary),
  gz: spec("binary", VscFileBinary),
  tar: spec("binary", VscFileBinary),
  "7z": spec("binary", VscFileBinary),
  bin: spec("binary", VscFileBinary),
  exe: spec("binary", VscFileBinary),
  wasm: spec("binary", VscFileBinary),
  dylib: spec("binary", VscFileBinary),
  so: spec("binary", VscFileBinary),
  class: spec("binary", VscFileBinary),
  jar: spec("binary", VscFileBinary),
};

const BY_FILENAME: Record<string, IconSpec> = {
  "package.json": spec("json", VscJson),
  "package-lock.json": spec("json", VscJson),
  "bun.lock": spec("config", VscSettingsGear),
  "bun.lockb": spec("config", VscSettingsGear),
  "yarn.lock": spec("config", VscSettingsGear),
  "pnpm-lock.yaml": spec("config", VscSettingsGear),
  "tsconfig.json": spec("json", VscJson),
  ".gitignore": spec("config", VscSettingsGear),
  ".gitattributes": spec("config", VscSettingsGear),
  ".editorconfig": spec("config", VscSettingsGear),
  ".npmrc": spec("config", VscSettingsGear),
  ".env": spec("config", VscSettingsGear),
  "dockerfile": spec("config", VscSettingsGear),
  "makefile": spec("config", VscSettingsGear),
  "go.mod": BY_LANGUAGE.go,
  "go.sum": BY_LANGUAGE.go,
  "cargo.toml": BY_LANGUAGE.rust,
  "cargo.lock": BY_LANGUAGE.rust,
  "requirements.txt": BY_LANGUAGE.python,
  "pyproject.toml": BY_LANGUAGE.python,
  "gemfile": BY_LANGUAGE.ruby,
  "composer.json": BY_LANGUAGE.php,
};

const DEFAULT_FILE = spec("default", VscFile);

const DIR_ICONS: Array<{ names: string[]; spec: IconSpec }> = [
  { names: ["node_modules"], spec: spec("special", VscPackage) },
  { names: [".git"], spec: spec("special", VscGitBranch) },
  { names: [".github"], spec: spec("special", VscGithubInverted) },
  { names: ["test", "tests", "__tests__", "spec", "specs"], spec: spec("special", VscBeaker) },
];

function extensionOf(name: string): string {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot <= 0 || dot === lower.length - 1) return "";
  return lower.slice(dot + 1);
}

const resolved = new Map<string, IconSpec>();

export function fileIconSpec(name: string, language?: string): IconSpec {
  const cacheKey = `${language ?? ""}\u0000${name}`;
  const hit = resolved.get(cacheKey);
  if (hit) return hit;

  const lower = name.toLowerCase();
  let found = BY_FILENAME[lower];
  if (!found && language) found = BY_LANGUAGE[language];
  if (!found) found = BY_EXTENSION[extensionOf(lower)];
  found ??= DEFAULT_FILE;

  resolved.set(cacheKey, found);
  return found;
}

export function dirIconSpec(name: string, expanded: boolean): IconSpec {
  const lower = name.toLowerCase();
  const special = DIR_ICONS.find((entry) => entry.names.includes(lower))?.spec;
  if (special) return special;
  return expanded ? spec("folder", VscFolderOpened) : spec("folder", VscFolder);
}

const rendered = new Map<string, ReactElement>();

function render({ key, Icon, token }: IconSpec, size: number): ReactElement {
  const cacheKey = `${key}:${size}`;
  const hit = rendered.get(cacheKey);
  if (hit) return hit;
  const element = (
    <Icon size={size} aria-hidden="true" style={{ color: `var(--fi-${token}, var(--fg-dim))` }} />
  );
  rendered.set(cacheKey, element);
  return element;
}

export function FileTypeIcon({
  name,
  language,
  size = 14,
}: {
  name: string;
  language?: string;
  size?: number;
}) {
  return <span className="file-icon">{render(fileIconSpec(name, language), size)}</span>;
}

export function DirTypeIcon({
  name,
  expanded,
  size = 14,
}: {
  name: string;
  expanded: boolean;
  size?: number;
}) {
  return <span className="file-icon">{render(dirIconSpec(name, expanded), size)}</span>;
}
