# kcode

Zero-dependency Go 1.25 coding agent designed for offline/intranet compilation and execution, with an embedded zero-dependency Node.js 25 bridge for community `omp` / `pi` plugins.

## Build From Source (Offline, Zero External Dependencies)

### Windows (PowerShell)

```powershell
cd kcode
.\build.ps1
# or directly:
$env:GOPROXY="off"; go build -trimpath -ldflags="-s -w" -o kcode.exe ./cmd/kcode
```

### Linux / WSL

```bash
cd kcode
make build      # ./kcode
make build-win  # ./kcode.exe (cross-compile)
make test       # run all tests offline
```

## Configuration

### Environment Variables

```powershell
$env:KCODE_BASE_URL = "http://127.0.0.1:4000/v1"
$env:KCODE_API_KEY = "your-gateway-key"
$env:KCODE_MODEL = "deepseek-chat"          # optional; auto-discovered from /v1/models
$env:KCODE_API = "auto"                     # auto | chat | responses
$env:KCODE_ALLOWED_HOSTS = "gw.corp.local"  # optional extra intranet hosts (comma-separated, supports *.domain)
$env:KCODE_TEMPERATURE = "0.2"              # optional sampling temperature
$env:KCODE_TOP_P = "0.95"                   # optional top_p
$env:KCODE_REASONING_EFFORT = "medium"      # optional: off | low | medium | high | xhigh
$env:KCODE_MAX_TOKENS = "8192"              # optional max output tokens
$env:KCODE_SYSTEM_PROMPT_FILE = ""          # optional file path replacing default system prompt
```

### Persistent Settings (`~/.kcode/settings.json` or project `.kcode/settings.json`)

```json
{
  "baseUrl": "http://gw.corp.local/v1",
  "apiKey": "${CORP_LLM_KEY}",
  "model": "qwen3-coder",
  "allowedHosts": ["*.corp.local"],
  "temperature": 0.2,
  "reasoningEffort": "medium",
  "headers": {
    "X-Corp-App": "kcode",
    "X-User-Token": "${CORP_USER_TOKEN}"
  },
  "extraBody": {
    "enable_thinking": true
  },
  "appendSystemPrompt": "Always reply in concise Chinese."
}
```

### Per-Model Profiles (`~/.kcode/models.json` or project `.kcode/models.json`)

```json
{
  "models": [
    {
      "id": "qwen3-coder",
      "api": "chat",
      "contextWindow": 131072,
      "maxTokens": 8192,
      "temperature": 0.1,
      "topP": 0.9,
      "reasoningEffort": "high",
      "headers": { "X-Route-Group": "coding" },
      "extraBody": { "chat_template_kwargs": { "enable_thinking": true } },
      "systemPrompt": "Prefer Go standard library idioms."
    },
    {
      "id": "corp-responses-pro",
      "api": "responses",
      "contextWindow": 200000,
      "maxTokens": 16384,
      "reasoningEffort": "medium"
    }
  ]
}
```

### Custom System Prompts (No Recompile Needed)

- **Full override** (highest priority first): `--system-prompt` / `--system-prompt-file` → `KCODE_SYSTEM_PROMPT_FILE` → `.kcode/SYSTEM.md` → `~/.kcode/SYSTEM.md` → `settings.json` (`systemPromptFile` / `systemPrompt`) → embedded default.
- **Append instructions**: `~/.kcode/APPEND_SYSTEM.md`, `.kcode/APPEND_SYSTEM.md`, `settings.json` `appendSystemPrompt`, per-model `systemPrompt`, and `--append-system-prompt`.
- **Project rules**: `AGENTS.md`, `CLAUDE.md`, `.kcode/rules/*.md`, `.omp/rules/*.md`, `.pi/rules/*.md`.

## Usage

```powershell
.\kcode.exe                                     # Interactive REPL
.\kcode.exe -p "Explain main.go"                # One-shot headless prompt
.\kcode.exe -c                                  # Continue latest session in current directory
.\kcode.exe -r <session-id>                     # Resume specific session
.\kcode.exe --effort high --temperature 0.2     # Override inference params
.\kcode.exe --system-prompt-file .\my-sys.md    # Override base system prompt
.\kcode.exe --no-plugins                        # Skip dynamic TS/JS extension host
```

Interactive slash commands: `/help`, `/model`, `/effort`, `/temp`, `/prompt`, `/compact`, `/clear`, `/sessions`, `/resume`, `/tools`, `/skills`, `/plugins`, `/mcp`, `/skill:<name>`, `/exit`.

## OMP / Pi Compatibility

- **Native Go (zero Node required)**: `AGENTS.md`, `CLAUDE.md`, `.kcode/.omp/.pi/.claude` rules & `SKILL.md` skills, Markdown commands, `.mcp.json` stdio MCP servers.
- **Node.js 25 Extension Host (on-demand)**: `.ts`/`.js` extensions discovered in `~/.kcode/plugins`, `~/.omp/agent/plugins`, `~/.omp/agent/extensions`, `~/.pi/agent/extensions`, `.omp/extensions`, `.pi/extensions` (including `package.json` `omp`/`pi` manifests).
