# `kcode`（基于 `oh-my-pi` 精简二次开发）企业内网 Windows 11 完备开发指南

> **文档定位**：本指南是一份可直接交给下游开发 Agent 照单执行的**零占位符端到端工程规范**。基于 `oh-my-pi` v19.7.0（当前 fork 仓库 `ShawnMa123/omp-self`）真实源码结构核对编写，所有文件路径、符号名与关键行号均已验证。
> **核心目标**：将当前仓库二次开发为一个名为 **`kcode`** 的**极致精简、彻底去品牌化、纯内网零公网外连、原生接入本地 LiteLLM（Chat Completions + Responses 双协议）、通过 `npm install -g @shawnma123/kcode` 在 Windows 11 一键安装（零 `sh` / 零 `postinstall` / 零 Bun 依赖）**的核心 Coding Agent。

---

## 0. 已锁定配置参数（开发 Agent 直接按此执行）

| 参数项 | 锁定值 | 说明 |
|---|---|---|
| CLI 命令名 | `kcode` | 彻底去 `omp` 品牌，无常见系统命令冲突 |
| 配置根目录 | `.kcode` | Windows: `%USERPROFILE%\.kcode`，Linux: `~/.kcode` |
| 环境变量前缀 | `KCODE_` | 如 `KCODE_PROFILE`、`KCODE_BASE_URL`、`KCODE_ALLOWED_HOSTS` |
| npm 主包名 | `@shawnma123/kcode` | 主包仅含 `bin/cli.cjs` + `optionalDependencies`，零 `postinstall` |
| npm 平台叶子包 | `@shawnma123/kcode-win32-x64`（主）<br>`@shawnma123/kcode-linux-x64`（辅） | `win32-x64` 供公司 Windows 11 安装；`linux-x64` 供本地 WSL2 跑通完整安装与冒烟闭环 |
| Windows PE 发布者 | `ShawnMa123` | 写入 `kcode.exe` 的 `CompanyName` / `LegalCopyright` |
| 初始发布版本号 | `0.1.0` | 主包、叶子包与内置 native 版本戳保持一致 |
| 目标 npm 源 | 默认 `https://registry.npmjs.org`（脚本支持 `--registry <url>` 切私服，且支持仅打本地 `.tgz`） | 兼容公网 npmjs、GitHub Packages 或公司内网 Nexus/Artifactory/Verdaccio |
| 编译构建路线 | **双轨制（WSL2 本地交叉编译 + GitHub Actions `windows-latest` CI）** | 本地 WSL2 可通过 `cargo-xwin` + `bun build --compile` 闭环构建与测试；CI 推送 tag 或手动触发原生编 Windows 包 |
| 默认 LiteLLM 地址 | `http://127.0.0.1:4000/v1` | 同时支持通过 `LITELLM_BASE_URL` / `KCODE_BASE_URL` / `~/.kcode/agent/models.yml` 覆盖为任意本地或内网地址 |

---

## 1. 总体架构与硬性约束

### 1.1 为什么采用“Bun 单文件编译 + npm 二进制壳包”

1. `oh-my-pi` 深度绑定 **Bun (`>=1.4.4`)** API（`Bun.file`、`Bun.spawn`、`bun:sqlite`、`Bun.stringWidth`、`Bun.wrapAnsi`、`Bun.JSON5`、`Bun.JSONL`、`Bun.zstdDecompressSync` 等）及 Rust N-API 原生插件 `crates/natives`，**不可迁移为纯 Node.js，也不可用 Go/Rust 源码重编 TS 业务层**。
2. `packages/coding-agent/scripts/compile-binary.ts` 原生支持 `bun build --compile --target=bun-windows-x64-baseline`，可将 Bun 运行时 + 精简 TS 代码 + zstd-19 压缩后的 Rust `.node` 插件打包为单个 `kcode.exe`。
3. 为绕过公司对 `sh` 脚本、`curl | sh` 与 `postinstall` 下载的阻断，采用业界标准的 **npm 主包 + 平台 `optionalDependencies` 叶子包** 模式（同 `esbuild` / `biome` / `oxlint`）：
   - 公司电脑只需已装 Node.js + npm，执行 `npm install -g @shawnma123/kcode --ignore-scripts` 即可完成安装。
   - 极薄的 35 行纯 Node CommonJS 壳 `bin/cli.cjs` 通过 `require.resolve` 定位叶子包内的 `kcode.exe` 并 `spawnSync` 透传参数与 stdio。

```mermaid
flowchart LR
    subgraph Build["构建端 (WSL2 / GitHub Actions Windows)"]
        RS["crates/natives\n--no-default-features --features lite"] --> NODE["pi_natives.win32-x64.node\n(静态 CRT + 版本戳)"]
        TS["packages/ai + catalog + coding-agent\n仅留 LiteLLM + Chat/Responses + 核心工具"] --> COMPILE["bun build --compile\n--target=bun-windows-x64-baseline\nbytecode=false"]
        NODE --> COMPILE
        COMPILE --> PE["windows-branding.ts\n重写 PE 图标/名称/版本"]
        PE --> EXE["kcode.exe"]
        EXE --> PACK["scripts/build-npm-dist.ts"]
    end

    subgraph Registry["npm 源 (npmjs / 公司私服)"]
        MAIN["@shawnma123/kcode\nbin/cli.cjs (零 postinstall)\noptionalDependencies"]
        LEAF["@shawnma123/kcode-win32-x64\nbin/kcode.exe\nos:[win32], cpu:[x64]"]
    end

    PACK --> MAIN
    PACK --> LEAF

    subgraph CorpWin11["公司 Windows 11 (纯内网)"]
        NPM["npm install -g @shawnma123/kcode"] --> CLI["执行 kcode"]
        CLI --> GUARD["进程级 Egress Guard\n仅放行 localhost / RFC1918 / LITELLM_BASE_URL"]
        GUARD --> LITELLM["本地/内网 LiteLLM 网关\n/v1/models + /v1/chat/completions + /v1/responses"]
        CLI --> EXTRACT["首次运行解压 .node 至\n%USERPROFILE%\\.kcode\\natives\\"]
    end

    MAIN --> NPM
    LEAF --> NPM
```

### 1.2 开发 Agent 必须遵守的仓库铁律（继承自 `AGENTS.md`）

1. **禁止 `tsc` / `npx tsc`**：类型检查统一用 `bun run check:ts`（底层调用 `bun check` / `oxlint` / `oxfmt`）。
2. **禁止 `cargo test` 直跑全仓测试**：Rust 测试用 `bun run test:rs`（或针对单 crate 使用 `cargo check -p omp-natives ...` / `cargo nextest`）。
3. **代码规范**：
   - 禁止 `any`（除非必要）、禁止 `ReturnType<>`、禁止动态/内联 `import("pkg").Type`（`cli.ts` 与 `register-builtins.ts` 已标注的延迟加载边界除外）。
   - 类私有成员使用 ES `#private`，不要用 `private`/`protected`/`public`（构造参数属性除外）。
   - 异步等待优先 `Promise.withResolvers()` 与 `Bun.sleep()`；文件 I/O 优先 `Bun.file()` / `Bun.write()`；`node:fs/promises`、`node:path`、`node:os` 使用命名空间导入 `import * as fs from "node:fs/promises"`。
   - 非 standalone CLI 代码禁止 `console.log`/`warn`/`error`，统一使用 `logger`（`@oh-my-pi/pi-utils`）。
4. **Worker 重入约束**：所有保留的 Worker（`subagent`、`session-lease`、`transcript-index`、`parent-watchdog`、`daemon`）必须继续通过 `cli.ts` 隐藏 argv selector 重入单入口，切勿拆分为独立 worker 入口脚本。

---

## 2. 七大高危踩坑预警（执行前必读）

> [!CAUTION]
> 以下 7 个耦合点均来自源码实测，漏掉任意一处都会导致编译失败、体积暴涨、或偷偷产生公网外连：

1. **`legacy-pi-virtual-module.ts` 会把已删模块重新拖进打包图**
   - 位置：`packages/coding-agent/scripts/legacy-pi-virtual-module.ts`
   - 原因：该插件扫描 `packages/coding-agent/package.json#exports` 与相关 workspace 包的所有子路径，生成虚拟动态 `import()` 表。若只删业务引用不清理 `exports`，编译会报模块不存在或把重型依赖重新打进二进制。
   - 对策：同步清理 `packages/coding-agent/package.json#exports`，并在精简构建中将 `legacy-pi-virtual-module.ts` 裁剪为仅包含保留模块（或空映射表）。
2. **`compile-binary.ts` 的 `bytecode: true` 会凭空增加 ~52 MB 体积**
   - 位置：`packages/coding-agent/scripts/compile-binary.ts:81`（源码注释明确写明 `+52 MB binary`）。
   - 对策：改为 `bytecode: Bun.env.KCODE_COMPILE_BYTECODE === "1"`（默认 `false`），冷启动仅多约 150ms，直接省下 ~52 MB，确保 npm `.tgz` 轻松满足企业私服上限。
3. **`packages/natives/native/loader-state.js` 硬编码了 `.omp` 与 GitHub 下载链接**
   - 位置：`loader-state.js:57-71`（`getNativesDir`）、`loader-state.js:761-776`（`buildHelpMessage`）、`loader-state.js:795-798`（Windows `LOCALAPPDATA\omp`）。
   - 原因：`loader-state.js` 刻意不依赖 `pi-utils`，因此只改 `dirs.ts` 不会同步影响 `.node` 的解压缓存目录！必须单独修改 `loader-state.js`。
4. **`litellmModelManagerOptions` 内部暗藏 `models.dev` 公网请求**
   - 位置：`packages/catalog/src/provider-models/openai-compat.ts:4410`（`await loadModelsDevReferences<Api>(config?.fetch)`）及 `packages/coding-agent/src/config/model-registry.ts:85-86`（`modelsDevCatalogFallback`）。
   - 对策：让 `loadModelsDevReferences()` 返回空 `Map`，禁用 `modelsDevCatalogFallback`，只使用本地 KDL 规则 + LiteLLM 自身 `/v1/models` 和 `/model/info` 响应。
5. **`utils/grammars.ts` 会在遇到冷门语言文件时自动连 GitHub 下载 WASM**
   - 位置：`packages/coding-agent/src/utils/grammars.ts:20`（`https://github.com/stencil-hq/wasm-grammars/releases/download`）。
   - 对策：将 `installGrammar()` 改为直接返回 `Promise.resolve(false)`，删除 `DEFAULT_GRAMMARS_URL` 与 `fetchGrammar()`（Rust 内置主流语言语法树解析继续离线可用）。
6. **`cli.ts` 的 `runSmokeTest()` 强依赖即将被删除的 Worker**
   - 位置：`packages/coding-agent/src/cli.ts:170-227`（测试 `omp-stats`、`stt`、`tts`、`computer`、`mnemopi`、`tiny`）。
   - 对策：裁剪这些模块时，必须同步精简 `runSmokeTest()`，仅保留核心 worker 冒烟（`daemon`、`session-lease`、`transcript-index`、`subagent`）并新增 `egress-guard` 探针。
7. **Windows 必须保留 `omp_install_tokio_runtime` 与静态 CRT**
   - 位置：`crates/natives/src/lib.rs:107-272, 370-383`、`packages/natives/scripts/build-bindings.ts:74-85`。
   - 原因：Windows 内存受限环境下 napi-rs 默认 Tokio/Rayon 线程池可能因 `os error 1455` 直接崩溃；且必须带 `-C target-feature=+crt-static`，否则未装 VC++ Redistributable 的公司 Win11 电脑无法加载 `.node`。裁剪 `crates/natives` 时**严禁删除这两段逻辑**。

---

## 3. Phase 0：分支隔离与构建环境准备

### 3.1 分支初始化
```bash
git checkout -b feat/kcode-lite-win
```

### 3.2 WSL2 / Linux 本地交叉编译工具链检查与安装
先检查本机已有工具（`bun`、`node`、`npm`、`rustc`、`cargo-xwin`）：
1. 确保 Bun `>=1.4.4` 与 Node.js `>=20` 可用（如未安装，安装之并确保在 `PATH`）。
2. 确保 Rust 工具链遵循根目录 `rust-toolchain.toml` 且已安装目标：
   ```bash
   rustup target add x86_64-pc-windows-msvc x86_64-unknown-linux-gnu
   ```
3. 安装 `cargo-xwin`（用于在 WSL2/Linux 上无 Bazel 直接交叉编译 Windows MSVC `.node`）：
   ```bash
   cargo install cargo-xwin
   ```
4. 安装 JS 依赖（禁止 `--ignore-scripts`；若后续删掉了 `collab-web`/`browser-relay`，同步调整根 `package.json` 的 `prepare` 脚本后再跑 `bun install`）：
   ```bash
   bun install --frozen-lockfile
   ```

---

## 4. 分阶段开发实施清单（Phase 1 – Phase 6）

### Phase 1：品牌中心化与彻底去品牌化

**目标**：消灭所有运行期可见的 `omp`、`.omp`、`omp.sh`、`stencil.so` 品牌字样与外连默认地址。

1. **新建集中品牌配置** — `[NEW] packages/utils/src/brand.ts`
   ```ts
   export const BRAND = {
   	appName: "kcode",
   	configDirName: ".kcode",
   	npmPackageName: "@shawnma123/kcode",
   	userAgentPrefix: "kcode",
   	appUrl: "",
   	publisher: "ShawnMa123",
   	description: "kcode coding agent",
   } as const;
   ```
   并在 `packages/utils/src/index.ts` 中 `export * from "./brand";`。

2. **替换核心目录与常量** — `[MODIFY] packages/utils/src/dirs.ts`
   - L24：`APP_NAME = BRAND.appName`
   - L27：`APP_URL = BRAND.appUrl`（置空，彻底移除 `https://omp.sh/`）
   - L30：`CONFIG_DIR_NAME = BRAND.configDirName`
   - L39：`USER_AGENT = `${BRAND.userAgentPrefix}/${VERSION}``
   - L45：`PROFILE_ENV_KEYS` 改为 `["KCODE_PROFILE", "PI_PROFILE"] as const`（优先读 `KCODE_PROFILE`）。

3. **同步原生加载器路径与报错文案** — `[MODIFY] packages/natives/native/loader-state.js`
   - L66–L70：将 `path.join(xdgDataHome, "omp")` 和 `path.join(os.homedir(), ".omp", "natives")` 替换为 `"kcode"` 与 `".kcode"`。
   - L797：将 Windows `userDataDir` 中的 `"omp"` 替换为 `"kcode"`。
   - L583–L594 & L761–L776：移除 `https://github.com/can1357/oh-my-pi/...` 与 `omp` 文案，改为提示重新运行 `npm install -g @shawnma123/kcode`。

4. **移除推理请求归因头中的 `omp.sh`** — `[MODIFY] packages/ai/src/providers/inference-headers.ts`、`packages/ai/src/utils/openrouter-headers.ts`
   - 仅当 `APP_URL.length > 0` 时附加 `HTTP-Referer`；默认不发送 `https://omp.sh/`。

5. **Windows PE 品牌化** — `[MODIFY] packages/coding-agent/scripts/compile-binary.ts`
   - 更新 `OMP_WINDOWS_BRANDING`（L44–L52）：`name`、`title`、`publisher`、`description`、`copyright` 全部读自 `BRAND`（`kcode` / `ShawnMa123`）；用极简自定义 `.ico` 替换 `assets/omp.ico`。
   - 更新 `packages/coding-agent/src/cli/help-extra.ts`、`packages/coding-agent/src/commands/launch-help.ts` 等帮助文本中的硬编码 `omp` 为 `APP_NAME`。

---

### Phase 2：Rust 原生层裁剪 (`crates/natives`)

**目标**：通过 Cargo `lite` feature 裁掉所有非核心、高体积、高安全敏感度（录屏/UI自动化/语音/PDF/本地ML）的原生模块，使 Windows `.node` 体积大幅缩小且无需 CMake/Opus。

#### 2.1 模块保留/门控矩阵

| 模块组 | `crates/natives/src/*.rs` 模块列表 | 决策 | 理由 |
|---|---|---|---|
| **终端与 Shell（核心）** | `shell`, `pty`, `rawproc`, `ps`, `console_input`, `console_threads`, `altgr`, `keys`, `power`, `crash_handler` | **保留** | Windows 终端输入、PTY、Bash 及内置 coreutils |
| **搜索与文件（核心）** | `grep`, `fd`, `glob`, `workspace`, `line_match`, `dir_watch`, `held_files`, `file_lock`, `ipc` | **保留** | 代码检索、文件发现、文件锁、本地 IPC |
| **编辑与 AST（核心）** | `edit`, `diff`, `ast`, `grammars`, `highlight`, `block`, `summary` | **保留** | Hashline 编辑、Diff、Tree-sitter AST、语法高亮 |
| **VCS 与文本（核心）** | `vcs`, `text`, `tokens`, `utok`, `transcripts`, `memory`, `task`, `prof`, `clipboard`, `utils` | **保留** | Git 集成、ANSI 文本宽度/换行、Token 计数、剪贴板 |
| **语音/音频** | `audio`, `tts`, `live`（依赖 `omp-voice`, `ptts`） | **`#[cfg(feature = "full")]` 关闭** | 体积大且拉入 `opusic-sys`（强制依赖 CMake/Ninja） |
| **桌面自动化/录屏** | `desktop`（依赖 `uiautomation`, `xcap`, WinRT `Graphics_Capture`/`Direct3D11`/`UI_Accessibility`） | **`#[cfg(feature = "full")]` 关闭** | 易触发公司 EDR/杀软对录屏和键鼠注入的拦截 |
| **Web/PDF/SVG 渲染** | `web`, `pdf`, `svg`, `sixel`, `snapcompact`, `mermaid`（依赖 `omp-web`, `pdf-inspector`, `resvg`, `fontdue`, `ttf-parser`） | **`#[cfg(feature = "full")]` 关闭** | 去除字体/PDF/SVG 渲染栈，显著减重 |
| **本地 ML/预测/向量** | `predict`, `vectors`（依赖 `omp-predict`, `tokenizers`） | **`#[cfg(feature = "full")]` 关闭** | 无需本地分词预测与向量检索 |
| **杂项与更新** | `iso`, `chromium`, `hpatch`, `oauth_callback`, `applefm`, `appearance`, `devicecheck`, `spelling` | **`#[cfg(feature = "full")]` 关闭** | 无需沙箱 VM、自动更新差分补丁、Chromium 探测与 macOS 专用模块 |

#### 2.2 `crates/natives/Cargo.toml` 改造
- 新增 `[features]`：
  ```toml
  [features]
  default = ["lite"]
  lite = []
  full = [
    "dep:omp-voice",
    "dep:ptts",
    "dep:omp-web",
    "dep:pdf-inspector",
    "dep:resvg",
    "dep:fontdue",
    "dep:ttf-parser",
    "dep:omp-predict",
    "dep:tokenizers",
    "dep:omp-iso",
    "dep:xcap",
    "dep:uiautomation",
    "dep:pulldown-cmark",
    "dep:image",
    "dep:png",
    "dep:zune-jpeg",
  ]
  ```
  > 注意：先核查 `clipboard.rs` 在 Windows 上是否引用 `image`/`png`；若剪贴板图片需要保留，将 `image`/`png` 保持为必选依赖，否则一并门控关闭剪贴板图片分支。
- 收窄 `[target.'cfg(windows)'.dependencies]`：删除 `Graphics_Capture`、`Direct3D11`、`UI_Accessibility`、`Graphics_Dxgi_Common` 等仅 `desktop` 使用的 `windows` crate feature，减少 Windows 系统 DLL 导入表。

#### 2.3 `crates/natives/src/lib.rs` 改造
- 对关闭表中的每个 `pub mod <name>;` 加上 `#[cfg(feature = "full")]`。
- **严禁删除** `VERSION_STAMP`、`pi_natives_build_version`、`install_native_crash_handler`、`omp_install_tokio_runtime`、`configure_rayon_pool`。
- 确认 `packages/natives/native/desktop-adapter.js` 在 `nativeBindings.DesktopSession` 为 `undefined` 时安全降级不抛异常。

#### 2.4 `packages/natives/scripts/build-bindings.ts` 增加交叉编译支持
- 支持 `--target <triple>`（如 `x86_64-pc-windows-msvc`）与 `--xwin` 参数：
  - 当传入 `--target x86_64-pc-windows-msvc --xwin` 时：
    - 使用 `OMP_NATIVE_CARGO_PROFILE=ci`（thin LTO + strip symbols）。
    - 设置 `RUSTFLAGS="-C target-feature=+crt-static -C target-cpu=x86-64-v2 -Z tune-cpu=generic"`。
    - 用 `cargo xwin build --manifest-path crates/natives/Cargo.toml --profile ci --target x86_64-pc-windows-msvc --no-default-features --features lite`（或 `@napi-rs/cli --xwin`）产出 `pi_natives.dll`，复制到 `packages/natives/native/pi_natives.win32-x64.node`。
    - **必须调用 `stampNativeVersion(destPath, version)` 打版本戳**（`embed-native.ts` 会严格校验版本戳）。
  - 同时支持 host（`linux-x64`）以 `--no-default-features --features lite` 编译产出 `pi_natives.linux-x64.node`，用于本地 WSL2 完整运行与测试。

---

### Phase 3：纯内网 LiteLLM 优先适配与零公网外连加固

**目标**：代码级剥离所有云端第三方 Provider、切断所有隐蔽外连，并在进程最早期安装硬性网络出口白名单防火墙，同时确保公司本地 LiteLLM 网关（Chat Completions + Responses + `/v1/models`）开箱即用。

#### 3.1 `packages/ai` 仅保留两种协议
- **`[MODIFY] packages/ai/src/providers/register-builtins.ts`**
  - **完整保留**：
    - `streamOpenAICompletions`（`./openai-completions` — `/v1/chat/completions`）
    - `streamOpenAIResponses`（`./openai-responses` — `/v1/responses`）
  - **其余全部改为离线阻断桩**（删除动态 `import("./anthropic")` 等，避免被 `Bun.build` 打包）：
    ```ts
    function disabledCloudProvider(name: string) {
    	return (model: Model<Api>) => {
    		const stream = new EventStreamImpl();
    		const msg = createProviderStreamError(
    			model,
    			new Error(
    				`Provider "${name}" is disabled in kcode offline/intranet build. Use LiteLLM (openai-completions or openai-responses).`,
    			),
    		);
    		stream.push({ type: "error", reason: "error", error: msg });
    		stream.end(msg);
    		return stream;
    	};
    }
    ```
  - 将 `streamAnthropic`、`streamGoogle`、`streamGoogleVertex`、`streamGoogleInteractions`、`streamBedrock`、`streamAzureOpenAIResponses`、`streamOpenAICodexResponses`、`streamCursor`、`streamDevin`、`streamKiro`、`streamAntigravityCli`、`streamAppleFoundationModels`、`streamOllama` 全部指向上述离线桩。
- **`[MODIFY] packages/ai/src/stream.ts`**
  - 移除静态导入的第三方云端流实现（`streamFactoryDroid`、`streamGitLabDuo`、`streamGitLabDuoWorkflow`、`streamKimi`、`streamSynthetic`、`getVertexAccessToken` 等），对应分支统一抛出离线禁用错误。

#### 3.2 `packages/catalog` 保留 LiteLLM + 切断 `models.dev`
- **`[MODIFY] packages/catalog/src/provider-models/openai-compat.ts`**
  - L1728–L1730：`loadModelsDevReferences()` 直接返回 `new Map()`（彻底切断对 `models.dev` 的隐蔽公网拉取）。
  - 完整保留 `litellmModelManagerOptions`（L4400–L4455）、`fetchOpenAICompatibleModels`、`fetchLiteLLMRichModelsInternal`、`resolveLiteLLMApi`（L3951–L3958，自动区分 `openai-completions` 与 `openai-responses`）。
- **`[MODIFY] packages/catalog/src/provider-models/descriptors.ts`**
  - `MODEL_MANAGER_FACTORIES`（L107–L190）仅保留：
    - `litellm: config => litellmModelManagerOptions(config)`
    - `local: () => localModelManagerOptions()`
  - 其余 70+ 个云端 Provider 工厂全部移除。
- **`[MODIFY] packages/coding-agent/src/config/model-registry.ts`**
  - 禁用加载 `getBundledModels()` 中的第三方云端模型（仅保留 `litellm` 与用户 `models.yml` 中配置的 Provider），禁用 `modelsDevCatalogFallback`。
  - 移除对 `@oh-my-pi/snapcompact`（L38）和 `../live/attestation`（L101）的引用。
  - **保留** `litellmUsageProvider`（L30）以及 `discoverLiteLLMModels` / `discoverOpenAIModelsList`（`model-discovery.ts`）。
  - **保留**本地离线 KDL 规则（`packages/catalog/src/compat/rules.json`），让 LiteLLM 后面挂载的任何模型家族都能在完全离线的情况下命中正确的 tool-call / thinking / context-window 兼容策略。

#### 3.3 新增进程级网络出口防火墙 (`egress-guard.ts`)
- **`[NEW] packages/ai/src/utils/egress-guard.ts`**
  - 维护内存级允许主机集合 `allowedHosts: Set<string>`，导出：
    - `EgressBlockedError`
    - `registerAllowedEgressUrl(url: string): void`
    - `registerAllowedEgressHosts(hosts: readonly string[]): void`
    - `isEgressAllowed(url: URL): boolean`
    - `wrapFetchWithEgressGuard(fetchImpl: FetchImpl): FetchImpl`
    - `__resetAllowedEgressHosts(): void`（供单测用）
  - **默认放行规则**：
    1. 本机回环：`localhost`、`*.localhost`、`127.0.0.0/8`、`::1`
    2. RFC1918 内网 IP：`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、IPv6 ULA (`fc00::/7`)
    3. 显式注册主机：启动时自动从 `LITELLM_BASE_URL`、`KCODE_BASE_URL`、`KCODE_ALLOWED_HOSTS`（逗号分隔）、以及 `~/.kcode/agent/models.yml` 中所有 `baseUrl` 提取 hostname 加入白名单（支持公司内网域名如 `litellm.corp.internal`）。
  - **默认硬阻断**：任何不在上述白名单内的域名或公网 IP（如 `api.openai.com`、`api.anthropic.com`、`generativelanguage.googleapis.com`、`github.com`、`huggingface.co`、`models.dev`、`build.stencil.so`、`omp.sh`、`registry.npmjs.org`），在发起 TCP/DNS 前立即抛出 `EgressBlockedError(url.href)` 并记录 `logger.warn`。
- **`[MODIFY] packages/ai/src/utils/proxy.ts` (`installGlobalProxyFetch`)**
  - 在 `installGlobalProxyFetch()` 最外层应用 `wrapFetchWithEgressGuard(...)` 包装 `globalThis.fetch`。
  - 在 `packages/coding-agent/src/cli.ts` 的 `installNetworkBootstrap()` 中，先从环境变量与 `~/.kcode/agent/models.yml` 注册允许的 LiteLLM/内网 host，再调用 `installGlobalProxyFetch()`。

#### 3.4 切断其余隐蔽外网触发点

| 文件路径 | 隐蔽外连行为 | 改造方案 |
|---|---|---|
| `packages/coding-agent/src/utils/grammars.ts` | 从 `github.com/stencil-hq/wasm-grammars` 下载 `.wasm.zst` | `installGrammar()` 直接返回 `Promise.resolve(false)`，删除 `DEFAULT_GRAMMARS_URL` 与 `fetchGrammar()` |
| `packages/coding-agent/src/cli/build-service.ts` & `auto-update.ts` & `update-cli.ts` | 访问 `https://build.stencil.so` 检查/下载更新 | 彻底移除自动更新触发与 `update` 子命令；残留接口改为返回 `{ available: false }` 离线桩 |
| `packages/coding-agent/src/downloads/pinned-hub-files.ts` | 下载 HuggingFace 等远端模型资产 | 改为抛出离线禁用错误 |
| `packages/coding-agent/src/blob-broker/*` | 上传文件至匿名图床/云盘/Discord/OpenAI/Anthropic/Gemini Files API | 禁用所有外部 uploader，仅保留本地路径引用 |
| `packages/coding-agent/src/cli/npm-registry.ts` & `plugin-cli.ts` | 查询 `registry.npmjs.org` 或 GitHub 插件市场 | 禁用在线查询与远程插件安装（仅允许本地路径扩展） |
| `packages/coding-agent/src/cli/login-cli.ts` & OAuth 模块 | 拉起 OpenAI/Anthropic/Google/Copilot OAuth 登录页 | 移除云端 OAuth 流程；仅支持本地 LiteLLM API Key 配置 |

---

### Phase 4：TypeScript 核心 Coding Agent 功能裁剪 (`packages/coding-agent`)

#### 4.1 内置工具裁剪清单（`src/tools/registry.ts` & `src/tools/index.ts`）

- **保留（核心编码闭环）**：
  `read`, `write`, `edit`, `ast_grep`, `ast_edit`, `grep`, `glob`, `find`, `bash`, `lsp`, `task`, `wait`, `yield`, `todo`, `ask`, `think`, `checkpoint`, `rewind`, `context_notes`, `new_context`, `manage_skill` + MCP 工具 + Plan Mode。
- **裁剪移除**：
  - 浏览器与联网：`browser`（`src/tools/browser/`）、`web_search`（`src/web/`、`src/exa/`）、`github`（`src/tools/gh.ts`）、`gitlab`（`src/tools/gl.ts`）
  - 桌面与音视频：`computer`（`src/tools/computer/`）、`tts`（`src/tts/`、`src/tools/tts.ts`）、`stt`（`src/stt/`）、`video_read`（`src/tools/video-read.ts`）、`image-gen`（`src/tools/image-gen.ts`）、`vibe`（`src/tools/vibe.ts`）
  - 逆向工程：`src/ghidra/`、`src/ida/`、`src/binja/`、`src/disasm/`、`src/daemon/modules/disasm.ts`
  - 重型记忆/本地推理：`src/mnemopi/`、`src/hindsight/`、`src/tiny/`、`memory_edit`/`retain`/`recall`/`reflect`、`learn`
  - 协作/看板/评测：`src/collab/`、`src/stats/`、`src/autoresearch/`、`src/if-bench/`、`src/wm-bench/`、`src/size-bench/`、`src/cli/gallery-*`、`security_scan`、`debug`

#### 4.2 CLI 子命令裁剪清单（`src/cli-commands.ts`）

- **保留**：`launch`（默认）、`acp`、`auth`、`models`、`config`、`session`、`skill`、`agents`、`commit`、`git`、`worktree`/`wt`、`grep`、`find`、`read`、`shell`、`bash`/`sh`/`zsh`、`secrets`、`completions`、`__complete`、`gc`、`ps`。
- **移除**：`update`、`install`、`login`、`browser-relay`、`collab`、`join`、`share`、`stats`、`say`、`play`、`clip`、`bench`、`if-bench`、`wm-bench`、`size-bench`、`gallery`、`grievances`、`predict`、`tiny-models`、`spot`、`search`/`q`/`web-search`、`auth-broker`、`auth-gateway`、`anonymize`、`cleanse`、`dry-balance`、`images`、`ttsr`、`plugin`。

#### 4.3 `src/cli.ts` Worker 分发与 `--smoke-test` 清理
- 在 `runWorkerEntrypoint()`（L238–L365）中：
  - **保留**：`SUBAGENT_WORKER_ARG`、`SESSION_LEASE_WORKER_ARG`、`TRANSCRIPT_INDEX_WORKER_ARG`、`PARENT_WATCHDOG_WORKER_ARG`、`DAEMON_WORKER_ARG`、`JUDGMENT_CACHE_WORKER_ARG`（按需保留 `JS_EVAL_*`）。
  - **删除**：`TINY_WORKER_ARG`、`STATS_SYNC_WORKER_ARG`、`STATS_SPOTLIGHT_WORKER_ARG`、`STATS_ACTIVITY_WORKER_ARG`、`TAB_WORKER_ARG`、`COMPUTER_WORKER_ARG`、`STT_WORKER_ARG`、`TTS_WORKER_ARG`、`MNEMOPI_EMBED_WORKER_ARG`、`MNEMOPI_STORE_WORKER_ARG`、`AUTO_UPDATE_WORKER_ARG`。
- 同步精简 `runSmokeTest()`（L170–L227），只测试保留的核心 worker，并新增 `egress-guard` 断言（确认公网 URL 被拦截抛出 `EgressBlockedError`）。

#### 4.4 遥测彻底置空（移除全部 `@opentelemetry/*`）
- **`[MODIFY] packages/coding-agent/src/telemetry-export.ts`**
  - 将 `initTelemetryExport`、`flushTelemetryExport` 改为纯 no-op，`isTelemetryExportEnabled()` 恒返 `false`，`createTelemetryExportConfig()` 原样透传 `config`，删除 `telemetry-export-otlp.ts`。
- **`[MODIFY] packages/coding-agent/package.json` & 根 `package.json`**
  - 删除全部 8 个 `@opentelemetry/*` 依赖，以及 `puppeteer-core`、`axe-core`、`@oh-my-pi/omp-stats`、`@oh-my-pi/pi-mnemopi`、`@oh-my-pi/snapcompact`。
  - 清理 `packages/coding-agent/package.json#exports` 中所有已删模块的子路径导出。
  - 更新根 `package.json` 的 `prepare` 脚本，去掉 `gen:export-viewer` 与 `gen:relay-extension`。

> **断耦原则**：对于在 `sdk.ts`、`agent-session.ts`、`config/all-settings.ts`、`modes/controllers/*` 中存在跨文件耦合的小范围配置项，优先删除调用点；若设置项 schema 牵扯面过大，可保留默认关闭的空壳类型定义，但必须彻底切断重型实现代码与第三方包依赖，确保 `bun run check:ts` 零报错。

---

### Phase 5：Windows 与 Linux 单文件编译改造

1. **`[MODIFY] packages/coding-agent/scripts/compile-binary.ts`**
   - 移除 `embeddedRelayExtensionFiles()` 导入与 `files` 展开。
   - 默认关闭字节码嵌入：`bytecode: Bun.env.KCODE_COMPILE_BYTECODE === "1"`（省 ~52 MB）。
   - 精简 `createLegacyPiVirtualModulePlugin()`（只保留核心未删路径或返回空注册表）。
   - `define` 注入 `"process.env.PI_OFFLINE_LITE": JSON.stringify("true")`。
2. **`[MODIFY] packages/coding-agent/scripts/build-binary.ts`**
   - 移除 `gen:stats`、`gen:stats:reset`、`gen:export-viewer` 的前置子进程调用。
   - 输出路径：Windows 目标输出 `dist/kcode-win32-x64.exe`；Linux 目标输出 `dist/kcode-linux-x64`。
3. **执行编译**：
   ```bash
   # 1) 编译 Windows x64 原生 .node 与独立 .exe
   OMP_NATIVE_CARGO_PROFILE=ci bun packages/natives/scripts/build-bindings.ts --target x86_64-pc-windows-msvc --xwin
   CROSS_TARGET=win32-x64 bun packages/coding-agent/scripts/build-binary.ts

   # 2) 编译 Linux x64 原生 .node 与独立二进制（用于本地 WSL2 完整安装与端到端实测）
   OMP_NATIVE_CARGO_PROFILE=ci bun packages/natives/scripts/build-bindings.ts
   CROSS_TARGET=linux-x64 bun packages/coding-agent/scripts/build-binary.ts
   ```

---

### Phase 6：npm 二进制壳包组装与 CI 发布流水线

#### 6.1 目标产物目录（`dist-npm/`）

```text
dist-npm/
├── kcode/                        # 主包 (@shawnma123/kcode)
│   ├── package.json
│   ├── bin/cli.cjs               # 极薄 Node.js 启动器（零依赖、零 postinstall）
│   ├── README.md                 # 含 Windows 11 安装与 LiteLLM 接入说明
│   └── LICENSE
├── kcode-win32-x64/              # Windows 叶子包 (@shawnma123/kcode-win32-x64)
│   ├── package.json              # "os": ["win32"], "cpu": ["x64"]
│   ├── bin/kcode.exe
│   └── LICENSE
└── kcode-linux-x64/              # Linux 叶子包 (@shawnma123/kcode-linux-x64)
    ├── package.json              # "os": ["linux"], "cpu": ["x64"]
    ├── bin/kcode
    └── LICENSE
```

#### 6.2 `bin/cli.cjs` 参考实现（零依赖、兼容 CMD/PowerShell/Git Bash/WSL）

```js
#!/usr/bin/env node
"use strict";

const { spawnSync } = require("node:child_process");
const path = require("node:path");

const PLATFORMS = {
	"win32-x64": { pkg: "@shawnma123/kcode-win32-x64", bin: "bin/kcode.exe" },
	"linux-x64": { pkg: "@shawnma123/kcode-linux-x64", bin: "bin/kcode" },
};

const key = `${process.platform}-${process.arch}`;
const target = PLATFORMS[key];
if (!target) {
	console.error(`Unsupported platform: ${key}`);
	process.exit(1);
}

let binPath;
try {
	const pkgDir = path.dirname(require.resolve(`${target.pkg}/package.json`));
	binPath = path.join(pkgDir, target.bin);
} catch {
	console.error(
		`Platform binary package "${target.pkg}" is not installed.\n` +
			`Try reinstalling: npm install -g @shawnma123/kcode`,
	);
	process.exit(1);
}

const result = spawnSync(binPath, process.argv.slice(2), {
	stdio: "inherit",
	windowsHide: false,
});

if (result.error) {
	console.error(`Failed to launch ${binPath}: ${result.error.message}`);
	process.exit(1);
}
process.exit(result.status ?? 1);
```

#### 6.3 `[NEW] scripts/build-npm-dist.ts`
完成以下自动化动作：
1. 读取版本号（`--version 0.1.0`，默认 `0.1.0`）。
2. 检查已编译产物（`dist/kcode-win32-x64.exe`、以及可选的 `dist/kcode-linux-x64`），复制到对应叶子包 `bin/` 目录并设置可执行权限。
3. 生成主包与叶子包 `package.json`（均**不含**任何 `postinstall`/`install`/`preinstall` 脚本）、`bin/cli.cjs`、`README.md`、`LICENSE`。
4. 调用 `npm pack` 在 `dist-npm/` 下产出 `.tgz` 归档，并打印完整体积对照表（`.node` / `.exe` / `.tgz`）。
5. 支持 `--publish [--registry <url>] [--access public]`：严格**先发叶子包，再发主包**。

#### 6.4 `[NEW] .github/workflows/release-lite-win.yml`
```yaml
name: Build & Publish kcode (Windows x64 npm)
on:
  push:
    tags: ["v*"]
  workflow_dispatch:
    inputs:
      publish:
        description: "Publish packages to npm"
        type: boolean
        default: false

jobs:
  build-win-x64:
    runs-on: windows-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: "latest"
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
          registry-url: "https://registry.npmjs.org"
      - uses: dtolnay/rust-toolchain@master
      - name: Install workspace dependencies
        run: bun install --frozen-lockfile
      - name: Build lite native addon (win32-x64)
        env:
          OMP_NATIVE_CARGO_PROFILE: ci
        run: bun packages/natives/scripts/build-bindings.ts --no-default-features --features lite
      - name: Build standalone kcode.exe
        env:
          CROSS_TARGET: win32-x64
        run: bun packages/coding-agent/scripts/build-binary.ts
      - name: Assemble npm wrapper & leaf tarballs
        run: bun scripts/build-npm-dist.ts
      - name: Upload npm tarballs
        uses: actions/upload-artifact@v4
        with:
          name: kcode-npm-win32-x64
          path: dist-npm/*.tgz
      - name: Publish to npm (optional)
        if: inputs.publish == true
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
        run: bun scripts/build-npm-dist.ts --publish --access public
```

---

## 5. Phase 7：验收标准与自动化测试清单（Definition of Done）

开发 Agent 在宣布完成前，**必须全部通过以下验证并在最终汇报中附上实测输出**：

### 5.1 静态检查与编译产物
- [ ] `bun run check:ts` 零报错。
- [ ] `cargo check -p omp-natives --no-default-features --features lite` 及 `x86_64-pc-windows-msvc` 编译零报错。
- [ ] 生成 `packages/natives/native/pi_natives.win32-x64.node`（带版本戳）与 `packages/coding-agent/dist/kcode-win32-x64.exe`。
- [ ] 生成 `dist-npm/` 主包与叶子包 `.tgz`，并输出体积报表（目标 `kcode-win32-x64.tgz` ≤ 45 MB）。

### 5.2 零外连与去品牌化安全审计
- [ ] 静态扫描运行期源码与产物，确认不含：`build.stencil.so`、`stencil-hq/wasm-grammars`、`@opentelemetry/`、`puppeteer-core`、`https://omp.sh`。
- [ ] **Egress Guard 单元测试**（`packages/ai/test/egress-guard.test.ts`）：
  - 放行：`http://127.0.0.1:4000/v1/chat/completions`、`http://localhost:4000/v1/responses`、`http://10.1.2.3:4000/v1/models`、`http://192.168.1.10:4000/v1/chat/completions`、以及已注册白名单域名 `https://litellm.corp.internal/v1/chat/completions`。
  - 阻断（抛出 `EgressBlockedError`）：`https://api.openai.com/v1/models`、`https://api.anthropic.com/v1/messages`、`https://generativelanguage.googleapis.com/...`、`https://github.com/...`、`https://models.dev/api.json`、`https://build.stencil.so/...`。
- [ ] **本地 Mock LiteLLM 端到端测试**（`packages/coding-agent/test/litellm-offline-e2e.test.ts`）：
  - 使用本地 `Bun.serve` 模拟 LiteLLM 网关（实现 `GET /v1/models`、`POST /v1/chat/completions` 流式 SSE + tool_calls、`POST /v1/responses` 流式 SSE + function_call）。
  - 验证自动模型发现不产生对 `models.dev` 的请求。
  - 验证 Chat Completions 与 Responses 两条链路均可正常流式输出并触发核心工具（如 `read` / `grep`）。

### 5.3 本地 npm 安装与运行闭环测试（WSL2 `linux-x64`）
- [ ] 验证 `dist-npm/` 中所有 `package.json` 均无 `postinstall`/`install`/`preinstall`。
- [ ] 在临时目录执行 `npm install --ignore-scripts ./dist-npm/shawnma123-kcode-linux-x64-*.tgz ./dist-npm/shawnma123-kcode-0.1.0.tgz`。
- [ ] 执行 `./node_modules/.bin/kcode --version`、`--help`、`--smoke-test` 全部退出码 `0`。
- [ ] 确认仅在 `~/.kcode` 创建目录，不生成 `~/.omp`。

### 5.4 公司 Windows 11 实机验收（PowerShell 7）

```powershell
# 1. 零脚本安装
npm install -g @shawnma123/kcode --ignore-scripts

# 2. 基础验证
Get-Command kcode
kcode --version
kcode --help

# 3. 接入本地 LiteLLM（方式一：环境变量直连）
$env:LITELLM_BASE_URL = "http://127.0.0.1:4000/v1"
$env:LITELLM_API_KEY  = "sk-your-litellm-key"
kcode models list
kcode -p "列出当前目录文件并用一句话总结"
```

```yaml
# 方式二：显式配置 %USERPROFILE%\.kcode\agent\models.yml（同时配置 Chat 与 Responses 协议）
providers:
  litellm:
    baseUrl: http://127.0.0.1:4000/v1
    apiKey: sk-your-litellm-key
    api: openai-completions
    models:
      - id: my-chat-model
        api: openai-completions
        contextWindow: 128000
        maxTokens: 8192
        supportsTools: true
      - id: my-responses-model
        api: openai-responses
        contextWindow: 128000
        maxTokens: 8192
        supportsTools: true
```
