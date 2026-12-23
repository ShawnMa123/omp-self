package main

import (
	"bufio"
	"context"
	"flag"
	"fmt"
	"os"
	"runtime"
	"strings"
	"time"

	"github.com/ShawnMa123/kcode/internal/agent"
	"github.com/ShawnMa123/kcode/internal/compat"
	"github.com/ShawnMa123/kcode/internal/config"
	"github.com/ShawnMa123/kcode/internal/extbridge"
	"github.com/ShawnMa123/kcode/internal/mcp"
	"github.com/ShawnMa123/kcode/internal/netguard"
	"github.com/ShawnMa123/kcode/internal/prompt"
	"github.com/ShawnMa123/kcode/internal/session"
	"github.com/ShawnMa123/kcode/internal/tools"
	"github.com/ShawnMa123/kcode/internal/tui"
	"github.com/ShawnMa123/kcode/internal/wire"
)

var version = "0.1.0-dev"

func main() {
	var (
		promptFlag           = flag.String("p", "", "Run a single non-interactive prompt and exit")
		modelFlag            = flag.String("model", "", "Model ID to use (overrides KCODE_MODEL)")
		apiFlag              = flag.String("api", "", "Gateway wire API: auto | chat | responses")
		cwdFlag              = flag.String("cwd", "", "Workspace working directory")
		contFlag             = flag.Bool("c", false, "Continue the most recent session in this workspace")
		resumeFlag           = flag.String("r", "", "Resume a specific session ID")
		noPlugins            = flag.Bool("no-plugins", false, "Disable Node.js kcode/pi dynamic extensions")
		systemPromptFlag     = flag.String("system-prompt", "", "Override base system prompt text")
		systemPromptFileFlag = flag.String("system-prompt-file", "", "Override base system prompt from file path")
		appendPromptFlag     = flag.String("append-system-prompt", "", "Append extra instructions to system prompt")
		effortFlag           = flag.String("effort", "", "Reasoning effort: off | low | medium | high | xhigh")
		tempFlag             = flag.Float64("temperature", -1, "Sampling temperature (0.0..2.0)")
		maxTokensFlag        = flag.Int("max-tokens", 0, "Max output tokens per turn")
		showVersion          = flag.Bool("version", false, "Print kcode version and exit")
	)
	flag.Parse()

	if *showVersion {
		fmt.Printf("kcode v%s (%s/%s, %s)\n", version, runtime.GOOS, runtime.GOARCH, runtime.Version())
		return
	}

	cfg, err := config.Load(*cwdFlag)
	if err != nil {
		fmt.Fprintf(os.Stderr, "kcode config error: %v\n", err)
		os.Exit(1)
	}
	if *modelFlag != "" {
		cfg.Model = *modelFlag
	}
	if *apiFlag != "" {
		switch strings.ToLower(strings.TrimSpace(*apiFlag)) {
		case "chat":
			cfg.API = config.APIChat
		case "responses":
			cfg.API = config.APIResponses
		default:
			cfg.API = config.APIAuto
		}
	}
	if *noPlugins {
		cfg.EnablePlugins = false
	}
	if *systemPromptFileFlag != "" {
		raw, rerr := os.ReadFile(*systemPromptFileFlag)
		if rerr != nil {
			fmt.Fprintf(os.Stderr, "failed to read --system-prompt-file %q: %v\n", *systemPromptFileFlag, rerr)
			os.Exit(1)
		}
		cfg.SystemPrompt = strings.TrimSpace(string(raw))
		cfg.SystemPromptSource = *systemPromptFileFlag
	}
	if strings.TrimSpace(*systemPromptFlag) != "" {
		cfg.SystemPrompt = strings.TrimSpace(*systemPromptFlag)
		cfg.SystemPromptSource = "--system-prompt"
	}
	if strings.TrimSpace(*appendPromptFlag) != "" {
		if cfg.AppendSystemPrompt != "" {
			cfg.AppendSystemPrompt += "\n\n" + strings.TrimSpace(*appendPromptFlag)
		} else {
			cfg.AppendSystemPrompt = strings.TrimSpace(*appendPromptFlag)
		}
	}
	if *effortFlag != "" {
		if norm := config.NormalizeEffort(*effortFlag); norm != "" {
			cfg.ReasoningEffort = norm
		}
	}
	if *tempFlag >= 0 {
		v := *tempFlag
		cfg.Temperature = &v
	}
	if *maxTokensFlag > 0 {
		cfg.MaxTokens = *maxTokensFlag
	}

	color := tui.InitTerminal()
	renderer := tui.NewRenderer(os.Stdout, color)

	// 1. Intranet egress firewall + gateway wire client
	guard := netguard.New(cfg.BaseURL)
	guard.AllowEntries(cfg.AllowedHosts...)
	client := wire.NewClient(cfg.BaseURL, cfg.APIKey, guard, cfg.Headers)

	// 2. Discover models (custom models.json + live gateway /v1/models)
	models := resolveModels(context.Background(), cfg, client)
	activeModel := pickActiveModel(cfg, models)

	// 3. Discover omp / pi / kcode rules, skills, markdown commands, extensions, and MCP servers
	disc := compat.Discover(cfg.HomeDir, cfg.ConfigDir, cfg.Cwd)

	// 4. Register core built-in tools
	locker := tools.NewFileLocker()
	reg := tools.NewRegistry()
	reg.Register(&tools.ReadTool{Cwd: cfg.Cwd, SkillLookup: disc.SkillLookup}, true)
	reg.Register(&tools.EditTool{Cwd: cfg.Cwd, Locker: locker}, true)
	reg.Register(&tools.WriteTool{Cwd: cfg.Cwd, Locker: locker}, true)
	reg.Register(&tools.GrepTool{Cwd: cfg.Cwd}, true)
	reg.Register(&tools.GlobTool{Cwd: cfg.Cwd}, true)
	reg.Register(&tools.ShellTool{Cwd: cfg.Cwd, PreferredShell: cfg.Shell}, true)
	reg.Register(&tools.TodoTool{}, true)

	// 5. Connect stdio MCP servers
	var mcpClients []*mcp.Client
	for _, srvCfg := range disc.MCPServers {
		mc, merr := mcp.Connect(context.Background(), srvCfg, cfg.Cwd)
		if merr != nil {
			fmt.Fprintf(os.Stderr, "warning: mcp %s: %v\n", srvCfg.Name, merr)
			continue
		}
		mc.RegisterTools(reg)
		mcpClients = append(mcpClients, mc)
	}
	defer func() {
		for _, mc := range mcpClients {
			_ = mc.Close()
		}
	}()

	// 6. Session store
	var st *session.Store
	switch {
	case *resumeFlag != "":
		st, err = session.Open(cfg.SessionsDir, *resumeFlag)
		if err != nil {
			fmt.Fprintf(os.Stderr, "failed to resume session %q: %v\n", *resumeFlag, err)
			os.Exit(1)
		}
	case *contFlag:
		st, err = session.Latest(cfg.SessionsDir)
		if err != nil {
			st, err = session.Create(cfg.SessionsDir, cfg.Cwd, activeModel.ID)
		}
	default:
		st, err = session.Create(cfg.SessionsDir, cfg.Cwd, activeModel.ID)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "warning: session persistence disabled: %v\n", err)
	}

	// 7. Lazily start Node.js 25 extension host ONLY if omp/pi JS/TS extensions were found
	var bridge *extbridge.Bridge
	var ag *agent.Agent
	if cfg.EnablePlugins && len(disc.Extensions) > 0 {
		stdinReader := bufio.NewReader(os.Stdin)
		bridge, err = extbridge.Start(context.Background(), cfg.NodeBinary, cfg.Cwd, disc.Extensions, extbridge.HostCallbacks{
			OnNotify: func(level, message string) {
				fmt.Fprintf(os.Stdout, "[%s] %s\n", level, message)
			},
			OnConfirm: func(title, message string) bool {
				fmt.Fprintf(os.Stdout, "%s %s [y/N]: ", title, message)
				line, _ := stdinReader.ReadString('\n')
				ans := strings.ToLower(strings.TrimSpace(line))
				return ans == "y" || ans == "yes"
			},
			OnInput: func(promptText, placeholder string) string {
				fmt.Fprintf(os.Stdout, "%s (%s): ", promptText, placeholder)
				line, _ := stdinReader.ReadString('\n')
				return strings.TrimSpace(line)
			},
			OnSelect: func(title string, options []string) string {
				fmt.Fprintln(os.Stdout, title)
				for i, o := range options {
					fmt.Fprintf(os.Stdout, "  [%d] %s\n", i+1, o)
				}
				fmt.Fprint(os.Stdout, "Select number: ")
				line, _ := stdinReader.ReadString('\n')
				line = strings.TrimSpace(line)
				for i, o := range options {
					if line == fmt.Sprintf("%d", i+1) || line == o {
						return o
					}
				}
				if len(options) > 0 {
					return options[0]
				}
				return ""
			},
			OnSendMessage: func(content string) {
				if ag != nil {
					ag.AppendSystemMessage(content)
				}
			},
			OnAppendEntry: func(customType string, data any) {
				if st != nil {
					_ = st.AppendCustom(customType, data)
				}
			},
			OnSetTools: func(names []string) {
				reg.SetActive(names)
			},
		})
		if err != nil {
			fmt.Fprintf(os.Stderr, "warning: extension host unavailable: %v\n", err)
		} else if bridge != nil {
			bridge.RegisterTools(reg)
			defer bridge.Close()
		}
	}

	shellHint := "bash"
	if runtime.GOOS == "windows" {
		shellHint = "PowerShell"
	}
	if cfg.Shell != "" {
		shellHint = cfg.Shell
	}

	buildSys := func() string {
		modelPrompt := activeModel.SystemPrompt
		if ag != nil {
			modelPrompt = ag.Model().SystemPrompt
		}
		return prompt.Build(prompt.BuildInput{
			BaseOverride: cfg.SystemPrompt,
			Cwd:          cfg.Cwd,
			ShellHint:    shellHint,
			ExtraPrompt:  cfg.AppendSystemPrompt,
			ModelPrompt:  modelPrompt,
			Rules:        disc.Rules,
			Skills:       disc.SkillSummaries(),
		})
	}

	var hooks agent.Hooks
	if bridge != nil {
		hooks = bridge
	}

	ag = agent.New(agent.Options{
		Client:       client,
		Registry:     reg,
		Store:        st,
		Model:        activeModel,
		SystemPrompt: buildSys(),
		MaxTurns:     cfg.MaxToolTurns,
		CompactRatio: cfg.AutoCompactRatio,
		Hooks:        hooks,
	})
	reg.Register(&tools.TaskTool{Runner: ag.MakeSubagentRunner(cfg.Cwd, locker, disc.SkillLookup)}, true)

	// 8. One-shot prompt mode (-p or positional args)
	oneShot := strings.TrimSpace(*promptFlag)
	if oneShot == "" && flag.NArg() > 0 {
		oneShot = strings.Join(flag.Args(), " ")
	}
	if oneShot != "" {
		renderer.ResetTurn()
		_, err := ag.Prompt(context.Background(), oneShot, renderer.Callbacks())
		renderer.FinishTurn()
		if err != nil {
			fmt.Fprintf(os.Stderr, "error: %v\n", err)
			os.Exit(1)
		}
		return
	}

	// 9. Interactive REPL
	app := &tui.App{
		Version:    version,
		Config:     cfg,
		Agent:      ag,
		Registry:   reg,
		Models:     models,
		Discovery:  disc,
		Bridge:     bridge,
		MCPClients: mcpClients,
		Renderer:   renderer,
		RebuildSys: buildSys,
	}
	if err := app.RunREPL(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
}

func resolveModels(ctx context.Context, cfg *config.Config, client *wire.Client) []config.ModelSpec {
	byID := make(map[string]config.ModelSpec)
	var order []string
	add := func(m config.ModelSpec) {
		if m.ID == "" {
			return
		}
		if _, ok := byID[m.ID]; !ok {
			order = append(order, m.ID)
		}
		byID[m.ID] = m
	}

	dctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	if discovered, err := client.DiscoverModels(dctx); err == nil {
		for _, m := range discovered {
			add(m)
		}
	}
	for _, m := range cfg.CustomModels {
		if m.API == "" {
			m.API = config.APIChat
		}
		if m.ContextWindow == 0 {
			m.ContextWindow = 128000
		}
		if m.MaxTokens == 0 {
			m.MaxTokens = 8192
		}
		add(cfg.ApplyDefaultsToModel(m))
	}
	out := make([]config.ModelSpec, 0, len(order))
	for _, id := range order {
		out = append(out, cfg.ApplyDefaultsToModel(byID[id]))
	}
	return out
}

func pickActiveModel(cfg *config.Config, models []config.ModelSpec) config.ModelSpec {
	if cfg.Model != "" {
		for _, m := range models {
			if strings.EqualFold(m.ID, cfg.Model) {
				if cfg.API != config.APIAuto {
					m.API = cfg.API
				}
				return cfg.ApplyDefaultsToModel(m)
			}
		}
		api := cfg.API
		if api == config.APIAuto {
			api = config.APIChat
		}
		return cfg.ApplyDefaultsToModel(config.ModelSpec{
			ID:            cfg.Model,
			Name:          cfg.Model,
			API:           api,
			BaseURL:       cfg.BaseURL,
			ContextWindow: 128000,
			MaxTokens:     8192,
		})
	}
	if len(models) > 0 {
		m := models[0]
		if cfg.API != config.APIAuto {
			m.API = cfg.API
		}
		return cfg.ApplyDefaultsToModel(m)
	}
	api := cfg.API
	if api == config.APIAuto {
		api = config.APIChat
	}
	return cfg.ApplyDefaultsToModel(config.ModelSpec{
		ID:            "default",
		Name:          "default",
		API:           api,
		BaseURL:       cfg.BaseURL,
		ContextWindow: 128000,
		MaxTokens:     8192,
	})
}
