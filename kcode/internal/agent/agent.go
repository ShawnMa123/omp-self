package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/ShawnMa123/kcode/internal/config"
	"github.com/ShawnMa123/kcode/internal/session"
	"github.com/ShawnMa123/kcode/internal/tools"
	"github.com/ShawnMa123/kcode/internal/wire"
)

// ToolCallDecision allows extension hooks to block or rewrite tool arguments before execution.
type ToolCallDecision struct {
	Block  bool
	Reason string
	Args   json.RawMessage
}

// ToolResultOverride allows extension hooks to rewrite tool output after execution.
type ToolResultOverride struct {
	Override bool
	Content  string
	IsError  bool
}

// Hooks connects lifecycle events (e.g. from omp/pi plugins) to the agent loop.
type Hooks interface {
	BeforeAgentStart(ctx context.Context, userPrompt string) (extraSystemPrompt string, err error)
	BeforeToolCall(ctx context.Context, toolName string, rawArgs json.RawMessage) (ToolCallDecision, error)
	AfterToolResult(ctx context.Context, toolName string, res tools.Result) (ToolResultOverride, error)
	OnTurnStart(ctx context.Context, turn int)
	OnTurnEnd(ctx context.Context, turn int, msg wire.Message)
	OnAgentEnd(ctx context.Context, finalMsg wire.Message)
}

// Callbacks receive live UI / observability events during an agent run.
type Callbacks struct {
	OnReasoningDelta func(delta string)
	OnTextDelta      func(delta string)
	OnToolStart      func(callID, name string, args json.RawMessage)
	OnToolEnd        func(callID, name string, res tools.Result, elapsed time.Duration)
	OnUsage          func(usage wire.Usage)
	OnAutoCompact    func(dropped int)
	OnNotice         func(text string)
}

// Agent orchestrates streaming LLM turns, parallel tool execution, session persistence, and compaction.
type Agent struct {
	client       *wire.Client
	registry     *tools.Registry
	store        *session.Store
	model        config.ModelSpec
	systemPrompt string
	maxTurns     int
	compactRatio float64
	hooks        Hooks
	depth        int

	mu        sync.RWMutex
	messages  []wire.Message
	lastUsage wire.Usage
}

// Options configures a new Agent instance.
type Options struct {
	Client       *wire.Client
	Registry     *tools.Registry
	Store        *session.Store
	Model        config.ModelSpec
	SystemPrompt string
	MaxTurns     int
	CompactRatio float64
	Hooks        Hooks
	Depth        int
}

// New creates an Agent preloaded with any active messages from Store.
func New(opts Options) *Agent {
	maxTurns := opts.MaxTurns
	if maxTurns <= 0 {
		maxTurns = 64
	}
	ratio := opts.CompactRatio
	if ratio <= 0 || ratio >= 1 {
		ratio = 0.80
	}
	var initial []wire.Message
	if opts.Store != nil {
		initial = opts.Store.ActiveMessages()
	}
	return &Agent{
		client:       opts.Client,
		registry:     opts.Registry,
		store:        opts.Store,
		model:        opts.Model,
		systemPrompt: opts.SystemPrompt,
		maxTurns:     maxTurns,
		compactRatio: ratio,
		hooks:        opts.Hooks,
		depth:        opts.Depth,
		messages:     initial,
	}
}

func (a *Agent) Model() config.ModelSpec {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.model
}

func (a *Agent) SetModel(m config.ModelSpec) {
	a.mu.Lock()
	a.model = m
	a.mu.Unlock()
}

func (a *Agent) SystemPrompt() string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.systemPrompt
}

func (a *Agent) SetSystemPrompt(p string) {
	a.mu.Lock()
	a.systemPrompt = p
	a.mu.Unlock()
}

func (a *Agent) Store() *session.Store { return a.store }

func (a *Agent) SetStore(st *session.Store) {
	a.mu.Lock()
	a.store = st
	if st != nil {
		a.messages = st.ActiveMessages()
	} else {
		a.messages = nil
	}
	a.mu.Unlock()
}

func (a *Agent) Messages() []wire.Message {
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := make([]wire.Message, len(a.messages))
	copy(out, a.messages)
	return out
}

func (a *Agent) Clear() {
	a.mu.Lock()
	a.messages = nil
	a.lastUsage = wire.Usage{}
	a.mu.Unlock()
}

func (a *Agent) LastUsage() wire.Usage {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.lastUsage
}

func (a *Agent) AppendSystemMessage(content string) {
	msg := wire.Message{Role: wire.RoleUser, Content: content, Timestamp: time.Now().UTC()}
	a.appendMessage(msg)
}

func (a *Agent) appendMessage(m wire.Message) {
	a.mu.Lock()
	a.messages = append(a.messages, m)
	st := a.store
	a.mu.Unlock()
	if st != nil {
		_ = st.AppendMessage(m)
	}
}

// Compact manually triggers conversation compaction and updates both memory and JSONL store.
func (a *Agent) Compact(ctx context.Context, instruction string) (*session.CompactResult, error) {
	a.mu.RLock()
	msgs := make([]wire.Message, len(a.messages))
	copy(msgs, a.messages)
	model := a.model
	st := a.store
	a.mu.RUnlock()

	res, err := session.Compact(ctx, a.client, model, msgs, instruction)
	if err != nil {
		return nil, err
	}

	next := make([]wire.Message, 0, len(res.KeptMessages)+1)
	next = append(next, wire.Message{
		Role:      wire.RoleUser,
		Content:   "[Conversation Summary from Previous Compaction]\n\n" + res.Summary,
		Timestamp: time.Now().UTC(),
	})
	next = append(next, res.KeptMessages...)

	a.mu.Lock()
	a.messages = next
	a.mu.Unlock()
	if st != nil {
		_ = st.AppendCompaction(res.Summary, res.KeptMessages)
	}
	return res, nil
}

// Prompt executes a complete multi-turn user interaction until the model finishes without tool calls.
func (a *Agent) Prompt(ctx context.Context, userText string, cb Callbacks) (*wire.Message, error) {
	extraSys := ""
	if a.hooks != nil {
		if add, err := a.hooks.BeforeAgentStart(ctx, userText); err == nil {
			extraSys = add
		}
	}

	a.appendMessage(wire.Message{
		Role:      wire.RoleUser,
		Content:   userText,
		Timestamp: time.Now().UTC(),
	})

	var finalMsg wire.Message
	for turn := 1; turn <= a.maxTurns; turn++ {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}

		a.mu.RLock()
		model := a.model
		sysPrompt := a.systemPrompt
		if extraSys != "" {
			sysPrompt = sysPrompt + "\n\n" + extraSys
		}
		msgs := make([]wire.Message, len(a.messages))
		copy(msgs, a.messages)
		a.mu.RUnlock()

		// Auto-compact before hitting context window ceiling.
		if session.NeedsAutoCompact(msgs, sysPrompt, model.ContextWindow, a.compactRatio) {
			if cres, err := a.Compact(ctx, ""); err == nil {
				if cb.OnAutoCompact != nil {
					cb.OnAutoCompact(cres.DroppedCount)
				}
				msgs = a.Messages()
			}
		}

		if a.hooks != nil {
			a.hooks.OnTurnStart(ctx, turn)
		}

		resp, err := a.client.Stream(ctx, model, wire.StreamRequest{
			Model:        model.ID,
			SystemPrompt: sysPrompt,
			Messages:     msgs,
			Tools:        a.registry.Definitions(),
			MaxTokens:    model.MaxTokens,
		}, func(ev wire.StreamEvent) {
			switch ev.Type {
			case wire.EventReasoningDelta:
				if cb.OnReasoningDelta != nil {
					cb.OnReasoningDelta(ev.Text)
				}
			case wire.EventTextDelta:
				if cb.OnTextDelta != nil {
					cb.OnTextDelta(ev.Text)
				}
			case wire.EventUsage:
				if ev.Usage != nil {
					a.mu.Lock()
					a.lastUsage = *ev.Usage
					a.mu.Unlock()
					if cb.OnUsage != nil {
						cb.OnUsage(*ev.Usage)
					}
				}
			}
		})
		if err != nil {
			return nil, err
		}

		assistantMsg := resp.Message
		a.appendMessage(assistantMsg)
		finalMsg = assistantMsg

		if a.hooks != nil {
			a.hooks.OnTurnEnd(ctx, turn, assistantMsg)
		}

		if len(assistantMsg.ToolCalls) == 0 {
			if a.hooks != nil {
				a.hooks.OnAgentEnd(ctx, finalMsg)
			}
			return &finalMsg, nil
		}

		results := a.executeToolBatch(ctx, assistantMsg.ToolCalls, cb)
		for i, tc := range assistantMsg.ToolCalls {
			res := results[i]
			a.appendMessage(wire.Message{
				Role:       wire.RoleTool,
				ToolCallID: tc.ID,
				ToolName:   tc.Name,
				Content:    res.Content,
				IsError:    res.IsError,
				Timestamp:  time.Now().UTC(),
			})
		}
	}

	return &finalMsg, fmt.Errorf("reached maximum tool turns (%d)", a.maxTurns)
}

func (a *Agent) executeToolBatch(ctx context.Context, calls []wire.ToolCall, cb Callbacks) []tools.Result {
	results := make([]tools.Result, len(calls))

	// Check if all tool calls in this batch are read-only; if so, run them concurrently.
	allReadOnly := len(calls) > 1
	for _, tc := range calls {
		t, ok := a.registry.Get(tc.Name)
		if !ok || !t.ReadOnly() {
			allReadOnly = false
			break
		}
	}

	runOne := func(idx int, tc wire.ToolCall) {
		start := time.Now()
		args := tc.Arguments
		if a.hooks != nil {
			dec, err := a.hooks.BeforeToolCall(ctx, tc.Name, args)
			if err == nil && dec.Block {
				reason := dec.Reason
				if reason == "" {
					reason = "blocked by extension hook"
				}
				res := tools.Result{Content: "Tool call blocked: " + reason, Summary: "blocked", IsError: true}
				results[idx] = res
				if cb.OnToolEnd != nil {
					cb.OnToolEnd(tc.ID, tc.Name, res, time.Since(start))
				}
				return
			}
			if err == nil && len(dec.Args) > 0 {
				args = dec.Args
			}
		}

		if cb.OnToolStart != nil {
			cb.OnToolStart(tc.ID, tc.Name, args)
		}

		t, ok := a.registry.Get(tc.Name)
		var res tools.Result
		if !ok {
			res = tools.Result{
				Content: fmt.Sprintf("unknown tool %q; available tools: %s", tc.Name, strings.Join(a.registry.ActiveNames(), ", ")),
				Summary: "unknown tool",
				IsError: true,
			}
		} else {
			var err error
			res, err = t.Execute(ctx, args)
			if err != nil {
				res = tools.Result{Content: fmt.Sprintf("tool %s error: %v", tc.Name, err), Summary: "error", IsError: true}
			}
		}

		if a.hooks != nil {
			if ov, err := a.hooks.AfterToolResult(ctx, tc.Name, res); err == nil && ov.Override {
				res.Content = ov.Content
				res.IsError = ov.IsError
			}
		}

		results[idx] = res
		if cb.OnToolEnd != nil {
			cb.OnToolEnd(tc.ID, tc.Name, res, time.Since(start))
		}
	}

	if allReadOnly {
		var wg sync.WaitGroup
		for i, tc := range calls {
			wg.Add(1)
			go func(idx int, call wire.ToolCall) {
				defer wg.Done()
				runOne(idx, call)
			}(i, tc)
		}
		wg.Wait()
		return results
	}

	for i, tc := range calls {
		if ctx.Err() != nil {
			results[i] = tools.Result{Content: "cancelled", Summary: "cancelled", IsError: true}
			continue
		}
		runOne(i, tc)
	}
	return results
}

// MakeSubagentRunner returns a tools.SubagentRunner backed by isolated child Agent instances.
func (a *Agent) MakeSubagentRunner(cwd string, locker *tools.FileLocker, skillLookup tools.SkillLookup) tools.SubagentRunner {
	return func(ctx context.Context, req tools.SubagentRequest) (string, error) {
		if a.depth >= 2 {
			return "", fmt.Errorf("maximum subagent nesting depth (2) reached")
		}
		subReg := tools.NewRegistry()
		subReg.Register(&tools.ReadTool{Cwd: cwd, SkillLookup: skillLookup}, true)
		subReg.Register(&tools.GrepTool{Cwd: cwd}, true)
		subReg.Register(&tools.GlobTool{Cwd: cwd}, true)
		if !req.ReadOnly {
			subReg.Register(&tools.WriteTool{Cwd: cwd, Locker: locker}, true)
			subReg.Register(&tools.EditTool{Cwd: cwd, Locker: locker}, true)
			subReg.Register(&tools.ShellTool{Cwd: cwd}, true)
		}

		subSys := fmt.Sprintf("You are a focused subagent acting as %q. Working directory: %s. Complete the assigned task concisely and return factual findings with file paths.", req.Role, cwd)
		sub := New(Options{
			Client:       a.client,
			Registry:     subReg,
			Model:        a.Model(),
			SystemPrompt: subSys,
			MaxTurns:     20,
			Depth:        a.depth + 1,
		})
		msg, err := sub.Prompt(ctx, req.Prompt, Callbacks{})
		if err != nil {
			return "", err
		}
		return msg.Content, nil
	}
}
