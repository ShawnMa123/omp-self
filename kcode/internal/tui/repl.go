package tui

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"github.com/ShawnMa123/kcode/internal/agent"
	"github.com/ShawnMa123/kcode/internal/compat"
	"github.com/ShawnMa123/kcode/internal/config"
	"github.com/ShawnMa123/kcode/internal/extbridge"
	"github.com/ShawnMa123/kcode/internal/mcp"
	"github.com/ShawnMa123/kcode/internal/session"
	"github.com/ShawnMa123/kcode/internal/tools"
)

// App bundles all runtime subsystems needed by the interactive REPL.
type App struct {
	Version    string
	Config     *config.Config
	Agent      *agent.Agent
	Registry   *tools.Registry
	Models     []config.ModelSpec
	Discovery  *compat.DiscoveryResult
	Bridge     *extbridge.Bridge
	MCPClients []*mcp.Client
	Renderer   *Renderer
	RebuildSys func() string
}

// RunREPL starts the interactive terminal loop.
func (app *App) RunREPL(in io.Reader, out io.Writer) error {
	r := app.Renderer
	fmt.Fprintf(out, "%s %s  %s\n", r.Bold(r.Cyan("kcode")), r.Dim("v"+app.Version), r.Dim("("+app.Config.Cwd+")"))
	m := app.Agent.Model()
	fmt.Fprintf(out, "%s %s (%s)  %s %s\n",
		r.Dim("model:"), r.Bold(m.ID), m.API,
		r.Dim("gateway:"), app.Config.BaseURL)
	if app.Agent.Store() != nil {
		fmt.Fprintf(out, "%s %s\n", r.Dim("session:"), app.Agent.Store().ID())
	}
	if app.Bridge != nil && len(app.Bridge.Loaded) > 0 {
		fmt.Fprintf(out, "%s %d plugin(s), %d tool(s), %d command(s)\n",
			r.Dim("plugins:"), len(app.Bridge.Loaded), len(app.Bridge.Tools), len(app.Bridge.Commands))
	}
	if app.Bridge != nil && len(app.Bridge.Errors) > 0 {
		for _, le := range app.Bridge.Errors {
			fmt.Fprintf(out, "%s plugin %s: %s\n", r.Yellow("!"), le.Name, le.Error)
		}
	}
	fmt.Fprintf(out, "%s\n\n", r.Dim("Type /help for commands, end a line with \\ for multiline, Ctrl+C to cancel a running turn."))

	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, os.Interrupt)
	defer signal.Stop(sigCh)

	var (
		cancelMu     sync.Mutex
		activeCancel context.CancelFunc
	)
	go func() {
		for range sigCh {
			cancelMu.Lock()
			fn := activeCancel
			cancelMu.Unlock()
			if fn != nil {
				fmt.Fprintf(out, "\n%s\n", r.Yellow("Interrupted current turn."))
				fn()
			} else {
				fmt.Fprintf(out, "\n%s\n", r.Dim("Use /exit or Ctrl+D to quit."))
			}
		}
	}()

	reader := bufio.NewReader(in)
	histFile := filepath.Join(app.Config.ConfigDir, "history")

	for {
		fmt.Fprintf(out, "%s ", r.Cyan("kcode>"))
		input, err := readMultilineInput(reader, out, r)
		if err != nil {
			if errors.Is(err, io.EOF) {
				fmt.Fprintln(out)
				return nil
			}
			return err
		}
		trimmed := strings.TrimSpace(input)
		if trimmed == "" {
			continue
		}
		appendHistory(histFile, trimmed)

		if strings.HasPrefix(trimmed, "/") {
			quit, promptToRun := app.handleSlashCommand(trimmed, out)
			if quit {
				return nil
			}
			if promptToRun == "" {
				continue
			}
			trimmed = promptToRun
		}

		ctx, cancel := context.WithCancel(context.Background())
		cancelMu.Lock()
		activeCancel = cancel
		cancelMu.Unlock()

		r.ResetTurn()
		_, runErr := app.Agent.Prompt(ctx, trimmed, r.Callbacks())
		r.FinishTurn()

		cancelMu.Lock()
		activeCancel = nil
		cancelMu.Unlock()
		cancel()

		if runErr != nil && !errors.Is(runErr, context.Canceled) {
			fmt.Fprintf(out, "%s %v\n", r.Red("Error:"), runErr)
		}
		fmt.Fprintln(out)
	}
}

func readMultilineInput(reader *bufio.Reader, out io.Writer, r *Renderer) (string, error) {
	var lines []string
	inFence := false
	for {
		line, err := reader.ReadString('\n')
		if err != nil && len(line) == 0 {
			return "", err
		}
		line = strings.TrimRight(line, "\r\n")
		if line == `"""` {
			inFence = !inFence
			if !inFence {
				break
			}
			fmt.Fprintf(out, "%s ", r.Dim("..."))
			continue
		}
		if inFence {
			lines = append(lines, line)
			fmt.Fprintf(out, "%s ", r.Dim("..."))
			continue
		}
		if strings.HasSuffix(line, `\`) {
			lines = append(lines, strings.TrimSuffix(line, `\`))
			fmt.Fprintf(out, "%s ", r.Dim("..."))
			continue
		}
		lines = append(lines, line)
		break
	}
	return strings.Join(lines, "\n"), nil
}

func (app *App) handleSlashCommand(line string, out io.Writer) (quit bool, expandedPrompt string) {
	r := app.Renderer
	fields := strings.SplitN(strings.TrimPrefix(line, "/"), " ", 2)
	cmd := strings.ToLower(strings.TrimSpace(fields[0]))
	arg := ""
	if len(fields) > 1 {
		arg = strings.TrimSpace(fields[1])
	}

	switch cmd {
	case "exit", "quit", "q":
		return true, ""

	case "help", "h":
		fmt.Fprintln(out, r.Bold("Built-in Commands:"))
		fmt.Fprintln(out, "  /help                 Show this help")
		fmt.Fprintln(out, "  /model [id|index]     List or switch active model")
		fmt.Fprintln(out, "  /effort [level]       Show or set reasoning effort (off|low|medium|high|xhigh)")
		fmt.Fprintln(out, "  /temp [val|reset]     Show or set sampling temperature (e.g. 0.2)")
		fmt.Fprintln(out, "  /prompt               Show active system prompt source and token estimate")
		fmt.Fprintln(out, "  /compact [focus]      Compact conversation history now")
		fmt.Fprintln(out, "  /clear                Start a fresh empty session")
		fmt.Fprintln(out, "  /sessions             List saved sessions in this workspace")
		fmt.Fprintln(out, "  /resume <id|index>    Resume a saved session")
		fmt.Fprintln(out, "  /tools                List active tools (built-in, MCP, plugin)")
		fmt.Fprintln(out, "  /skills               List discovered SKILL.md entries")
		fmt.Fprintln(out, "  /plugins              List loaded omp/pi extensions")
		fmt.Fprintln(out, "  /mcp                  List connected MCP servers and tools")
		fmt.Fprintln(out, "  /skill:<name> [args]  Invoke a discovered skill")
		fmt.Fprintln(out, "  /exit                 Quit kcode")
		if len(app.Discovery.Commands) > 0 {
			fmt.Fprintln(out, "\n"+r.Bold("Markdown Commands:"))
			for _, mc := range app.Discovery.Commands {
				fmt.Fprintf(out, "  /%-20s %s\n", mc.Name, r.Dim(mc.Description))
			}
		}
		if app.Bridge != nil && len(app.Bridge.Commands) > 0 {
			fmt.Fprintln(out, "\n"+r.Bold("Plugin Commands:"))
			for _, ec := range app.Bridge.Commands {
				fmt.Fprintf(out, "  /%-20s %s\n", ec.Name, r.Dim(ec.Description))
			}
		}
		return false, ""

	case "model":
		if arg == "" {
			cur := app.Agent.Model()
			fmt.Fprintf(out, "Active model: %s (%s)\n", r.Bold(cur.ID), formatModelMeta(cur))
			if len(app.Models) > 0 {
				fmt.Fprintln(out, "Available models:")
				for i, m := range app.Models {
					mark := "  "
					if m.ID == cur.ID {
						mark = r.Green("* ")
					}
					fmt.Fprintf(out, "%s[%d] %s (%s)\n", mark, i+1, m.ID, formatModelMeta(m))
				}
			}
			return false, ""
		}
		if idx, err := strconv.Atoi(arg); err == nil && idx >= 1 && idx <= len(app.Models) {
			app.Agent.SetModel(app.Models[idx-1])
			if app.RebuildSys != nil {
				app.Agent.SetSystemPrompt(app.RebuildSys())
			}
			fmt.Fprintf(out, "Switched model to %s\n", r.Bold(app.Models[idx-1].ID))
			return false, ""
		}
		for _, m := range app.Models {
			if strings.EqualFold(m.ID, arg) {
				app.Agent.SetModel(m)
				if app.RebuildSys != nil {
					app.Agent.SetSystemPrompt(app.RebuildSys())
				}
				fmt.Fprintf(out, "Switched model to %s\n", r.Bold(m.ID))
				return false, ""
			}
		}
		cur := app.Agent.Model()
		cur.ID = arg
		cur.Name = arg
		app.Agent.SetModel(cur)
		if app.RebuildSys != nil {
			app.Agent.SetSystemPrompt(app.RebuildSys())
		}
		fmt.Fprintf(out, "Switched model to %s\n", r.Bold(arg))
		return false, ""

	case "effort", "thinking":
		cur := app.Agent.Model()
		if arg == "" {
			eff := cur.ReasoningEffort
			if eff == "" {
				eff = "(gateway default)"
			}
			fmt.Fprintf(out, "Reasoning effort: %s (options: off, low, medium, high, xhigh)\n", r.Bold(eff))
			return false, ""
		}
		norm := config.NormalizeEffort(arg)
		if norm == "" {
			fmt.Fprintf(out, "%s invalid effort %q; use off, low, medium, high, or xhigh\n", r.Red("Error:"), arg)
			return false, ""
		}
		cur.ReasoningEffort = norm
		app.Agent.SetModel(cur)
		fmt.Fprintf(out, "%s Reasoning effort set to %s\n", r.Green("✓"), r.Bold(norm))
		return false, ""

	case "temp", "temperature":
		cur := app.Agent.Model()
		if arg == "" {
			if cur.Temperature == nil {
				fmt.Fprintln(out, "Temperature: (gateway default)")
			} else {
				fmt.Fprintf(out, "Temperature: %s\n", r.Bold(strconv.FormatFloat(*cur.Temperature, 'f', -1, 64)))
			}
			return false, ""
		}
		if strings.EqualFold(arg, "reset") || strings.EqualFold(arg, "default") {
			cur.Temperature = nil
			app.Agent.SetModel(cur)
			fmt.Fprintf(out, "%s Temperature reset to gateway default\n", r.Green("✓"))
			return false, ""
		}
		v, err := strconv.ParseFloat(arg, 64)
		if err != nil || v < 0 || v > 2 {
			fmt.Fprintf(out, "%s invalid temperature %q; use a number between 0 and 2 or 'reset'\n", r.Red("Error:"), arg)
			return false, ""
		}
		cur.Temperature = &v
		app.Agent.SetModel(cur)
		fmt.Fprintf(out, "%s Temperature set to %s\n", r.Green("✓"), r.Bold(strconv.FormatFloat(v, 'f', -1, 64)))
		return false, ""

	case "prompt":
		src := app.Config.SystemPromptSource
		if src == "" {
			src = "embedded default (internal/prompt/system.md)"
		}
		sys := app.Agent.SystemPrompt()
		toks := session.EstimateTokens(nil, sys)
		fmt.Fprintf(out, "Base prompt source: %s\n", r.Cyan(src))
		fmt.Fprintf(out, "Appended instructions: %v  |  Rules: %d  |  Skills: %d\n",
			strings.TrimSpace(app.Config.AppendSystemPrompt) != "", len(app.Discovery.Rules), len(app.Discovery.Skills))
		fmt.Fprintf(out, "Assembled system prompt: %d chars (~%d tokens)\n", len(sys), toks)
		return false, ""

	case "compact":
		fmt.Fprintln(out, r.Dim("Compacting conversation history..."))
		res, err := app.Agent.Compact(context.Background(), arg)
		if err != nil {
			fmt.Fprintf(out, "%s %v\n", r.Red("Compact failed:"), err)
			return false, ""
		}
		fmt.Fprintf(out, "%s Summarized %d messages, kept %d recent messages.\n", r.Green("✓"), res.DroppedCount, len(res.KeptMessages))
		return false, ""

	case "clear":
		st, err := session.Create(app.Config.SessionsDir, app.Config.Cwd, app.Agent.Model().ID)
		if err != nil {
			app.Agent.Clear()
		} else {
			app.Agent.SetStore(st)
		}
		if app.RebuildSys != nil {
			app.Agent.SetSystemPrompt(app.RebuildSys())
		}
		fmt.Fprintf(out, "%s Started fresh session %s\n", r.Green("✓"), app.Agent.Store().ID())
		return false, ""

	case "sessions":
		list, err := session.List(app.Config.SessionsDir)
		if err != nil || len(list) == 0 {
			fmt.Fprintln(out, "No saved sessions found for this workspace.")
			return false, ""
		}
		limit := min(len(list), 20)
		for i := 0; i < limit; i++ {
			s := list[i]
			fmt.Fprintf(out, "[%d] %s  (%d msgs, %s)  %s\n",
				i+1, r.Cyan(s.ID), s.MessageCount, s.UpdatedAt.Format("01-02 15:04"), r.Dim(s.Title))
		}
		return false, ""

	case "resume":
		if arg == "" {
			fmt.Fprintln(out, "Usage: /resume <session-id|index>")
			return false, ""
		}
		target := arg
		if idx, err := strconv.Atoi(arg); err == nil && idx >= 1 {
			if list, lerr := session.List(app.Config.SessionsDir); lerr == nil && idx <= len(list) {
				target = list[idx-1].Path
			}
		}
		st, err := session.Open(app.Config.SessionsDir, target)
		if err != nil {
			fmt.Fprintf(out, "%s %v\n", r.Red("Resume failed:"), err)
			return false, ""
		}
		app.Agent.SetStore(st)
		fmt.Fprintf(out, "%s Resumed session %s (%d active messages)\n", r.Green("✓"), st.ID(), len(app.Agent.Messages()))
		return false, ""

	case "tools":
		names := app.Registry.ActiveNames()
		fmt.Fprintf(out, "Active tools (%d): %s\n", len(names), strings.Join(names, ", "))
		return false, ""

	case "skills":
		if len(app.Discovery.Skills) == 0 {
			fmt.Fprintln(out, "No SKILL.md files discovered.")
			return false, ""
		}
		for _, sk := range app.Discovery.Skills {
			fmt.Fprintf(out, "  %s — %s %s\n", r.Cyan(sk.Name), sk.Description, r.Dim("("+sk.Path+")"))
		}
		return false, ""

	case "plugins":
		if app.Bridge == nil || (len(app.Bridge.Loaded) == 0 && len(app.Bridge.Errors) == 0) {
			fmt.Fprintln(out, "No dynamic omp/pi JS/TS plugins loaded.")
			return false, ""
		}
		for _, ext := range app.Bridge.Loaded {
			fmt.Fprintf(out, "  %s %s %s\n", r.Green("✓"), ext.Name, r.Dim("("+ext.Path+")"))
		}
		for _, le := range app.Bridge.Errors {
			fmt.Fprintf(out, "  %s %s: %s\n", r.Red("✗"), le.Name, le.Error)
		}
		return false, ""

	case "mcp":
		if len(app.MCPClients) == 0 {
			fmt.Fprintln(out, "No MCP servers connected.")
			return false, ""
		}
		for _, c := range app.MCPClients {
			var names []string
			for _, t := range c.Tools() {
				names = append(names, t.Name)
			}
			fmt.Fprintf(out, "  %s (%d tools): %s\n", r.Cyan(c.Name()), len(names), strings.Join(names, ", "))
		}
		return false, ""
	}

	// /skill:<name> invocation
	if strings.HasPrefix(cmd, "skill:") {
		skillName := strings.TrimPrefix(cmd, "skill:")
		if body, skillPath, ok := app.Discovery.SkillLookup(skillName); ok {
			prompt := fmt.Sprintf("Follow the skill %q (%s):\n\n%s", skillName, skillPath, body)
			if arg != "" {
				prompt += "\n\nUser request:\n" + arg
			}
			return false, prompt
		}
		fmt.Fprintf(out, "%s skill not found: %s\n", r.Red("Error:"), skillName)
		return false, ""
	}

	// Markdown custom commands
	for _, mc := range app.Discovery.Commands {
		if strings.EqualFold(mc.Name, cmd) {
			expanded := strings.ReplaceAll(mc.Template, "$ARGUMENTS", arg)
			if arg != "" && !strings.Contains(mc.Template, "$ARGUMENTS") {
				expanded += "\n\n" + arg
			}
			return false, expanded
		}
	}

	// Extension-registered commands
	if app.Bridge != nil {
		for _, ec := range app.Bridge.Commands {
			if strings.EqualFold(ec.Name, cmd) {
				output, err := app.Bridge.ExecuteCommand(context.Background(), ec.Name, arg)
				if err != nil {
					fmt.Fprintf(out, "%s %v\n", r.Red("Command failed:"), err)
				} else if output != "" {
					fmt.Fprintln(out, output)
				}
				return false, ""
			}
		}
	}

	fmt.Fprintf(out, "Unknown command: /%s (type /help)\n", cmd)
	return false, ""
}

func formatModelMeta(m config.ModelSpec) string {
	parts := []string{string(m.API), fmt.Sprintf("ctx=%d", m.ContextWindow)}
	if m.MaxTokens > 0 {
		parts = append(parts, fmt.Sprintf("max=%d", m.MaxTokens))
	}
	if m.Temperature != nil {
		parts = append(parts, fmt.Sprintf("temp=%g", *m.Temperature))
	}
	if m.ReasoningEffort != "" {
		parts = append(parts, "effort="+m.ReasoningEffort)
	}
	return strings.Join(parts, ", ")
}

func appendHistory(path, entry string) {
	_ = os.MkdirAll(filepath.Dir(path), 0o755)
	flat := strings.ReplaceAll(entry, "\n", "\\n")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return
	}
	_, _ = f.WriteString(flat + "\n")
	_ = f.Close()
}
