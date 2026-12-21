package extbridge

import (
	"bufio"
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/ShawnMa123/kcode/internal/agent"
	"github.com/ShawnMa123/kcode/internal/compat"
	"github.com/ShawnMa123/kcode/internal/tools"
	"github.com/ShawnMa123/kcode/internal/wire"
)

//go:embed host.mjs
var hostScript string

// ExtensionCommand describes a slash command registered by a Node.js omp/pi extension.
type ExtensionCommand struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

// ExtensionToolMeta describes a tool registered by a Node.js omp/pi extension.
type ExtensionToolMeta struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Parameters  map[string]any `json:"parameters"`
}

// LoadError records a non-fatal plugin load failure surfaced to the user.
type LoadError struct {
	Name  string `json:"name"`
	Path  string `json:"path"`
	Error string `json:"error"`
}

// HostCallbacks connects Node -> Go reverse RPC calls (notifications, prompts, session entries).
type HostCallbacks struct {
	OnNotify      func(level, message string)
	OnConfirm     func(title, message string) bool
	OnInput       func(prompt, placeholder string) string
	OnSelect      func(title string, options []string) string
	OnSendMessage func(content string)
	OnAppendEntry func(customType string, data any)
	OnSetTools    func(names []string)
}

type rpcEnvelope struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      *int64          `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// Bridge manages the lazy-started zero-dependency Node.js 25 extension host process.
type Bridge struct {
	cmd        *exec.Cmd
	stdin      io.WriteCloser
	writeMu    sync.Mutex
	nextID     atomic.Int64
	pending    sync.Map // int64 -> chan rpcEnvelope
	closed     chan struct{}
	scriptPath string
	callbacks  HostCallbacks

	Loaded   []compat.ExtensionEntry
	Errors   []LoadError
	Tools    []ExtensionToolMeta
	Commands []ExtensionCommand
}

// Start launches the embedded Node.js 25 host and loads the discovered omp/pi extensions.
// If extensions is empty, returns (nil, nil) without spawning Node.
func Start(ctx context.Context, nodeBinary, cwd string, extensions []compat.ExtensionEntry, cb HostCallbacks) (*Bridge, error) {
	if len(extensions) == 0 {
		return nil, nil
	}
	if nodeBinary == "" {
		nodeBinary = "node"
	}
	nodePath, err := exec.LookPath(nodeBinary)
	if err != nil {
		return nil, fmt.Errorf("found %d omp/pi JS/TS extension(s), but %q was not found on PATH: %w", len(extensions), nodeBinary, err)
	}

	tmpDir, err := os.MkdirTemp("", "kcode-exthost-*")
	if err != nil {
		return nil, err
	}
	scriptPath := filepath.Join(tmpDir, "host.mjs")
	if err := os.WriteFile(scriptPath, []byte(hostScript), 0o600); err != nil {
		_ = os.RemoveAll(tmpDir)
		return nil, err
	}

	cmd := exec.Command(nodePath, "--no-warnings", scriptPath)
	cmd.Dir = cwd
	stdin, err := cmd.StdinPipe()
	if err != nil {
		_ = os.RemoveAll(tmpDir)
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = os.RemoveAll(tmpDir)
		return nil, err
	}
	cmd.Stderr = io.Discard

	if err := cmd.Start(); err != nil {
		_ = os.RemoveAll(tmpDir)
		return nil, fmt.Errorf("start node extension host: %w", err)
	}

	b := &Bridge{
		cmd:        cmd,
		stdin:      stdin,
		closed:     make(chan struct{}),
		scriptPath: scriptPath,
		callbacks:  cb,
	}
	go b.readLoop(stdout)

	loadCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	type loadItem struct {
		Name string `json:"name"`
		Path string `json:"path"`
	}
	items := make([]loadItem, 0, len(extensions))
	for _, e := range extensions {
		items = append(items, loadItem{Name: e.Name, Path: e.Path})
	}

	raw, err := b.call(loadCtx, "load", map[string]any{
		"cwd":        cwd,
		"extensions": items,
	})
	if err != nil {
		_ = b.Close()
		return nil, fmt.Errorf("load extensions: %w", err)
	}

	var loadRes struct {
		Loaded   []compat.ExtensionEntry `json:"loaded"`
		Errors   []LoadError             `json:"errors"`
		Tools    []ExtensionToolMeta     `json:"tools"`
		Commands []ExtensionCommand      `json:"commands"`
	}
	if err := json.Unmarshal(raw, &loadRes); err != nil {
		_ = b.Close()
		return nil, err
	}
	b.Loaded = loadRes.Loaded
	b.Errors = loadRes.Errors
	b.Tools = loadRes.Tools
	b.Commands = loadRes.Commands

	_, _ = b.call(loadCtx, "emit", map[string]any{"event": "session_start", "payload": map[string]any{"cwd": cwd}})
	return b, nil
}

// RegisterTools mounts all extension-registered tools into reg.
func (b *Bridge) RegisterTools(reg *tools.Registry) {
	if b == nil {
		return
	}
	for _, tm := range b.Tools {
		reg.Register(&extToolAdapter{bridge: b, meta: tm}, false)
	}
}

// ExecuteCommand invokes an extension-registered slash command.
func (b *Bridge) ExecuteCommand(ctx context.Context, name, args string) (string, error) {
	raw, err := b.call(ctx, "execute_command", map[string]any{"name": name, "args": args})
	if err != nil {
		return "", err
	}
	var res struct {
		Output string `json:"output"`
	}
	_ = json.Unmarshal(raw, &res)
	return res.Output, nil
}

// Close shuts down the Node.js host cleanly and deletes the temporary host script.
func (b *Bridge) Close() error {
	if b == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	_, _ = b.call(ctx, "shutdown", nil)
	cancel()
	_ = b.stdin.Close()
	if b.cmd != nil && b.cmd.Process != nil {
		_ = b.cmd.Process.Kill()
		_, _ = b.cmd.Process.Wait()
	}
	if b.scriptPath != "" {
		_ = os.RemoveAll(filepath.Dir(b.scriptPath))
	}
	return nil
}

// --- agent.Hooks implementation ---

func (b *Bridge) BeforeAgentStart(ctx context.Context, userPrompt string) (string, error) {
	if b == nil {
		return "", nil
	}
	raw, err := b.call(ctx, "emit", map[string]any{
		"event":   "before_agent_start",
		"payload": map[string]any{"prompt": userPrompt},
	})
	if err != nil {
		return "", err
	}
	var res struct {
		SystemPrompt string `json:"systemPrompt"`
	}
	_ = json.Unmarshal(raw, &res)
	return res.SystemPrompt, nil
}

func (b *Bridge) BeforeToolCall(ctx context.Context, toolName string, rawArgs json.RawMessage) (agent.ToolCallDecision, error) {
	if b == nil {
		return agent.ToolCallDecision{}, nil
	}
	var parsed any = map[string]any{}
	if len(rawArgs) > 0 {
		_ = json.Unmarshal(rawArgs, &parsed)
	}
	raw, err := b.call(ctx, "emit", map[string]any{
		"event": "tool_call",
		"payload": map[string]any{
			"toolName": toolName,
			"input":    parsed,
		},
	})
	if err != nil {
		return agent.ToolCallDecision{}, err
	}
	var res struct {
		Block  bool            `json:"block"`
		Reason string          `json:"reason"`
		Input  json.RawMessage `json:"input"`
	}
	_ = json.Unmarshal(raw, &res)
	return agent.ToolCallDecision{
		Block:  res.Block,
		Reason: res.Reason,
		Args:   res.Input,
	}, nil
}

func (b *Bridge) AfterToolResult(ctx context.Context, toolName string, res tools.Result) (agent.ToolResultOverride, error) {
	if b == nil {
		return agent.ToolResultOverride{}, nil
	}
	raw, err := b.call(ctx, "emit", map[string]any{
		"event": "tool_result",
		"payload": map[string]any{
			"toolName": toolName,
			"content":  res.Content,
			"isError":  res.IsError,
		},
	})
	if err != nil {
		return agent.ToolResultOverride{}, err
	}
	var out struct {
		Content *string `json:"content"`
		IsError *bool   `json:"isError"`
	}
	_ = json.Unmarshal(raw, &out)
	if out.Content == nil && out.IsError == nil {
		return agent.ToolResultOverride{}, nil
	}
	ov := agent.ToolResultOverride{Override: true, Content: res.Content, IsError: res.IsError}
	if out.Content != nil {
		ov.Content = *out.Content
	}
	if out.IsError != nil {
		ov.IsError = *out.IsError
	}
	return ov, nil
}

func (b *Bridge) OnTurnStart(ctx context.Context, turn int) {
	if b == nil {
		return
	}
	_, _ = b.call(ctx, "emit", map[string]any{"event": "turn_start", "payload": map[string]any{"turn": turn}})
}

func (b *Bridge) OnTurnEnd(ctx context.Context, turn int, msg wire.Message) {
	if b == nil {
		return
	}
	_, _ = b.call(ctx, "emit", map[string]any{"event": "turn_end", "payload": map[string]any{"turn": turn, "content": msg.Content}})
}

func (b *Bridge) OnAgentEnd(ctx context.Context, finalMsg wire.Message) {
	if b == nil {
		return
	}
	_, _ = b.call(ctx, "emit", map[string]any{"event": "agent_end", "payload": map[string]any{"content": finalMsg.Content}})
}

// --- Tool adapter ---

type extToolAdapter struct {
	bridge *Bridge
	meta   ExtensionToolMeta
}

func (a *extToolAdapter) Name() string        { return a.meta.Name }
func (a *extToolAdapter) Description() string { return a.meta.Description }
func (a *extToolAdapter) ReadOnly() bool      { return false }
func (a *extToolAdapter) Parameters() map[string]any {
	if a.meta.Parameters != nil {
		return a.meta.Parameters
	}
	return map[string]any{"type": "object", "properties": map[string]any{}}
}

func (a *extToolAdapter) Execute(ctx context.Context, rawArgs json.RawMessage) (tools.Result, error) {
	var parsed any = map[string]any{}
	if len(rawArgs) > 0 {
		_ = json.Unmarshal(rawArgs, &parsed)
	}
	raw, err := a.bridge.call(ctx, "execute_tool", map[string]any{
		"name": a.meta.Name,
		"args": parsed,
	})
	if err != nil {
		return tools.Result{Content: err.Error(), IsError: true}, nil
	}
	var res struct {
		Content string `json:"content"`
		IsError bool   `json:"isError"`
	}
	_ = json.Unmarshal(raw, &res)
	bounded, _ := tools.TruncateOutput(res.Content, 40*1024)
	return tools.Result{
		Content: bounded,
		Summary: "ext:" + a.meta.Name,
		IsError: res.IsError,
	}, nil
}

// --- JSON-RPC plumbing ---

func (b *Bridge) readLoop(r io.Reader) {
	defer close(b.closed)
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var env rpcEnvelope
		if err := json.Unmarshal([]byte(line), &env); err != nil {
			continue
		}
		if env.Method != "" {
			go b.handleHostCallback(env)
			continue
		}
		if env.ID != nil {
			if chAny, ok := b.pending.LoadAndDelete(*env.ID); ok {
				ch := chAny.(chan rpcEnvelope)
				ch <- env
				close(ch)
			}
		}
	}
}

func (b *Bridge) handleHostCallback(env rpcEnvelope) {
	var result any = map[string]any{"ok": true}
	switch env.Method {
	case "ui_notify":
		var p struct {
			Message string `json:"message"`
			Level   string `json:"level"`
		}
		_ = json.Unmarshal(env.Params, &p)
		if b.callbacks.OnNotify != nil {
			b.callbacks.OnNotify(p.Level, p.Message)
		}
	case "ui_confirm":
		var p struct {
			Title   string `json:"title"`
			Message string `json:"message"`
		}
		_ = json.Unmarshal(env.Params, &p)
		confirmed := false
		if b.callbacks.OnConfirm != nil {
			confirmed = b.callbacks.OnConfirm(p.Title, p.Message)
		}
		result = map[string]any{"confirmed": confirmed}
	case "ui_input":
		var p struct {
			Prompt      string `json:"prompt"`
			Placeholder string `json:"placeholder"`
		}
		_ = json.Unmarshal(env.Params, &p)
		val := ""
		if b.callbacks.OnInput != nil {
			val = b.callbacks.OnInput(p.Prompt, p.Placeholder)
		}
		result = map[string]any{"value": val}
	case "ui_select":
		var p struct {
			Title   string   `json:"title"`
			Options []string `json:"options"`
		}
		_ = json.Unmarshal(env.Params, &p)
		sel := ""
		if b.callbacks.OnSelect != nil {
			sel = b.callbacks.OnSelect(p.Title, p.Options)
		}
		result = map[string]any{"selected": sel}
	case "send_message":
		var p struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		}
		_ = json.Unmarshal(env.Params, &p)
		if b.callbacks.OnSendMessage != nil && p.Message.Content != "" {
			b.callbacks.OnSendMessage(p.Message.Content)
		}
	case "append_entry":
		var p struct {
			CustomType string `json:"customType"`
			Data       any    `json:"data"`
		}
		_ = json.Unmarshal(env.Params, &p)
		if b.callbacks.OnAppendEntry != nil {
			b.callbacks.OnAppendEntry(p.CustomType, p.Data)
		}
	case "set_active_tools":
		var p struct {
			Names []string `json:"names"`
		}
		_ = json.Unmarshal(env.Params, &p)
		if b.callbacks.OnSetTools != nil {
			b.callbacks.OnSetTools(p.Names)
		}
	}

	if env.ID != nil {
		raw, _ := json.Marshal(result)
		_ = b.writeJSON(rpcEnvelope{JSONRPC: "2.0", ID: env.ID, Result: raw})
	}
}

func (b *Bridge) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	id := b.nextID.Add(1)
	ch := make(chan rpcEnvelope, 1)
	b.pending.Store(id, ch)
	defer b.pending.Delete(id)

	var rawParams json.RawMessage
	if params != nil {
		var err error
		rawParams, err = json.Marshal(params)
		if err != nil {
			return nil, err
		}
	}
	if err := b.writeJSON(rpcEnvelope{JSONRPC: "2.0", ID: &id, Method: method, Params: rawParams}); err != nil {
		return nil, err
	}

	select {
	case env, ok := <-ch:
		if !ok {
			return nil, fmt.Errorf("extension host closed")
		}
		if env.Error != nil {
			return nil, fmt.Errorf("extension host error: %s", env.Error.Message)
		}
		return env.Result, nil
	case <-b.closed:
		return nil, fmt.Errorf("extension host exited")
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (b *Bridge) writeJSON(v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	b.writeMu.Lock()
	defer b.writeMu.Unlock()
	_, err = b.stdin.Write(raw)
	return err
}
