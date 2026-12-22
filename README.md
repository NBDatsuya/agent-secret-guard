# agent-secret-guard

在 AI Coding Agent 调用文件读写或终端工具之前，提前拦截对密钥、敏感配置文件、主目录凭据和 `.gitignore` 文件的访问，同时提供**跨 Agent 共享的密码临时解锁租约**。

- **零外部依赖、免构建**：直接基于 Node.js 22.18+ 原生运行 TypeScript。
- **统一策略 + 跨 Agent 适配**：目前内置 **Kilo**、**Hermes**、**Antigravity** 适配器，所有 Agent 共享同一份 `policy.json` 和临时解锁状态。
- **防误杀、可临时放行**：普通工程文件（`package.json`、`pnpm-lock.yaml`、`tsconfig.json`、`.env.example`）和普通 git 操作默认放行；确需 Agent 临时排查敏感配置时，真人可在交互式终端输入密码按**单文件 / 目录 / 全局**签发带自动过期时间（TTL）的签名租约。

规则表移植自 [cc-safety-net](https://github.com/kenryu42/cc-safety-net)（MIT，见 [NOTICE](./NOTICE)）；命令解析、gitignore 匹配、策略模型、临时解锁租约和各 Agent 适配层均为独立实现。

---

## 环境要求与安装

需要 **Node.js 22.18 及以上**（利用原生 TypeScript 类型剥离，无需 `npm install` 或编译）。

```bash
git clone git@github.com:NBDatsuya/agent-secret-guard.git
cd agent-secret-guard

node bin/agent-secret-guard.mjs install          # 安装到本机检测到的所有 Agent
node bin/agent-secret-guard.mjs install --kilo   # 仅安装指定 Agent（可选 --kilo / --hermes / --agy / --all）
```

安装后重启对应的 Agent。各 Agent 会直接引用当前仓库路径，移动仓库目录后重新运行一次 `install` 即可。

| Agent | 安装位置 |
| --- | --- |
| Kilo | `~/.config/kilo/plugin/agent-secret-guard.ts`（转发到本仓库适配器） |
| Hermes | `<Hermes 主目录>/plugins/agent-secret-guard/`，并自动执行 `hermes plugins enable` |
| Antigravity | `~/.gemini/config/hooks.json` 中的 `PreToolUse` 钩子 |

卸载使用 `uninstall`，参数与 `install` 一致。

### 推荐配置短命令别名

在 PowerShell `$PROFILE` 中加入：

```powershell
function guard { node "<你的路径>/agent-secret-guard/bin/agent-secret-guard.mjs" @args }
```

在 bash / zsh 中加入：

```bash
alias guard='node "<你的路径>/agent-secret-guard/bin/agent-secret-guard.mjs"'
```

---

## 拦截范围

1. **环境变量文件**：`.env`、`.env.*`、`*.env`（`.env.example`、`.env.sample`、`.env.template`、`.env.defaults` 等模板文件自动放行）。
2. **主目录凭据与私钥**：`~/.ssh`、`~/.aws`、`~/.gcp`、`~/.azure`、`~/.gnupg`、`~/.kube/config`、`~/.docker/config.json`、各 Coding Agent 登录凭据（Claude Code、Codex、Gemini、Kilo、Cursor、Copilot 等），以及 `.pem`、`.p12`、`.pfx`、`.key`、`.kdbx` 等密钥与证书扩展名。
3. **敏感命名配置文件**：文件名含 `secret`、`credential`、`password`、`api-key`、`oauth` 等关键词的 `yml/yaml/toml/ini/properties/json` 配置，以及 `*.local.*` 本地覆写配置。普通工程配置（如 `package.json`、`pnpm-workspace.yaml`、`tsconfig.json`）默认放行。
4. **`.gitignore` 命中的文件**：只拦截读取，不拦截写入；常见依赖、构建产物目录（`node_modules`、`dist`、`build`、`.nuxt`、`.next` 等）和 `*.log` 默认豁免。
5. **自保护红线（永久不可解锁）**：`~/.config/agent-secret-guard/` 目录禁止 Agent 任何读写；本仓库源码目录在 `protectSelf: true` 时禁止 Agent 写入。
6. **Shell 命令静态分析**：解析引号、`&&`、重定向、`$(...)`、heredoc、`bash -c`、`pwsh -Command`、`cmd /c`、`python -c`、`node -e`、`find -exec`，并展开 `cat .e*` 这类通配符。`ls`、`git status`、`git check-ignore`、`echo` 以及 commit message 里出现的 `.env` 字样不会误拦。

---

## 密码临时解锁与加锁（跨 Agent 共享）

当某个项目配置或被误拦的文件临时需要让 Agent 读取时，真人可在交互式终端签发一张带到期时间的签名租约；所有接入本项目的 Agent 会自动识别同一张租约，无需逐个配置。

### 1. 初始化密码（仅首次）

```bash
guard auth init
```

密码使用 `scrypt` + 随机盐存储于 `~/.config/agent-secret-guard/auth.json`，同时生成本地随机 `hmacKey`。`auth init` 与 `unlock` 均要求交互式 TTY，Agent 在非交互命令行下无法调用。

### 2. 解锁、查看状态与立刻上锁

```bash
# 解锁当前目录（默认 15 分钟），主目录凭据保持锁死
guard unlock

# 解锁指定目录或单个文件，自定义时长（分钟）
guard unlock -w /path/to/project -t 30
guard unlock -w /path/to/project/config.local.yml -t 10

# 全局解锁所有项目目录（主目录凭据仍然锁死）
guard unlock --global -t 15

# 显式解锁主目录凭据（慎用，仅在确有需要时附加）
guard unlock --global --allow-home -t 5

# 查看当前锁定状态与剩余时间
guard status

# 用完立刻重新上锁
guard lock
```

### 安全边界

- **防伪造与防篡改**：`lease.json` 内含 `expiresAt`、`scope`、`allowHome` 以及对 `v1|<expiresAt>|<scope>|<allowHome>` 的 `HMAC-SHA256` 签名；任何字段被篡改或已过期均 fail-closed 恢复拦截。
- **符号链接隔离**：校验会解析符号链接的真实目标路径；即使项目目录已解锁，指向外部目录或 `~/.ssh` 的符号链接仍会被拦截。
- **默认锁死主目录凭据**：未传 `--allow-home` 时，哪怕执行 `guard unlock --global`，`~/.ssh`、`~/.aws` 和各 Agent 凭据目录依旧保持锁定。
- **自保护不随 `unlock` 放开**：即便开启 `--global --allow-home`，Agent 也永远无法读取或修改 `~/.config/agent-secret-guard/` 下的 `auth.json` / `lease.json` / `policy.json`。本仓库自身源码的写入保护（`secret.guard.self`）同样不受 `guard unlock` 影响；如果开发维护期间需要让 Agent 修改本仓库代码，请人工临时在 `~/.config/agent-secret-guard/policy.json` 中设置 `"protectSelf": false`，改完后恢复为 `true`。

---

## 策略配置（`policy.json`）

运行以下命令生成默认策略文件 `~/.config/agent-secret-guard/policy.json`，之后由人工编辑：

```bash
guard policy init
```

支持的字段：

```jsonc
{
  "configFiles": { "mode": "sensitive", "allow": [] }, // "all" 会拦截所有 yml/yaml/toml，allow 列出例外 glob
  "gitignore": { "enabled": true, "exempt": [] },       // exempt 追加到默认豁免列表；exemptOnly 为整体替换
  "denyPaths": [],                                      // 强制拦截的 glob
  "allowPaths": [],                                     // 放行名称规则和 gitignore 规则（不影响主目录凭据与自保护）
  "rules": { "secret.cli.config": "off" },              // 设为 "on" 可额外保护 Kilo/Hermes/Claude/Gemini 等设置文件
  "protectSelf": true
}
```

> 注意：放行路径字段名为 **`allowPaths`**（不要误写成 `allowedPaths`）。

---

## 调试与测试

模拟检查某个路径或命令是否会被拦截（放行返回退出码 `0`，拦截返回 `2`）：

```bash
guard check --path .env --cwd <项目目录>
guard check --command "cat .e*" --cwd <项目目录>
```

每次拦截会追加记录到 `~/.local/state/agent-secret-guard/denials.jsonl`（仅记录时间、Agent、工具名、规则 ID 和路径，不记录文件内容）。内部异常默认 fail-closed；如需在排障时改为放行，可设置环境变量 `AGENT_SECRET_GUARD_FAIL_OPEN=1`。

运行全部单元测试：

```bash
node --test "test/*.test.ts"
```

---

## 已知局限

- 本工具是调用前静态拦截，而非操作系统级沙箱；无法阻止 `cat $(echo .e)nv` 这类运行时动态拼接路径。
- `grep`、`glob` 类工具仅检查传入路径和过滤参数，不过滤搜索返回内容。
- 位于 `.gitignore` 中但已被 git 跟踪的文件，在开启 `gitignore` 检查时仍按忽略规则处理（可通过 `allowPaths` 放行或关闭 `gitignore.enabled`）。
- 同一时间只保留一条生效中的 `lease.json`；重新执行 `guard unlock` 会覆盖上一条租约。
- `guard unlock` 仅针对普通项目目录生效，不会解除本仓库自身的源码写入保护（`secret.guard.self`）；开发本仓库时需通过 `policy.json` 中的 `"protectSelf": false` 临时放行。

---

## 协议与致谢

- 本项目采用 **MIT + NO CLAUDE License (MITNC-1.0)** 开源，版权归 **NBDatsuya** 所有，详见 [LICENSE](./LICENSE)。
- `src/rules.ts` 中的敏感规则目录衍生自 [cc-safety-net](https://github.com/kenryu42/cc-safety-net)（MIT License），完整上游版权说明见 [NOTICE](./NOTICE)。