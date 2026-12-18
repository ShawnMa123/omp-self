package tui

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/ShawnMa123/kcode/internal/agent"
	"github.com/ShawnMa123/kcode/internal/tools"
	"github.com/ShawnMa123/kcode/internal/wire"
)

// Renderer streams model reasoning, assistant text, tool status, and diffs cleanly to stdout.
type Renderer struct {
	out   io.Writer
	color bool

	mu          sync.Mutex
	inReasoning bool
	inText      bool
	lastUsage   wire.Usage
}

func NewRenderer(out io.Writer, color bool) *Renderer {
	return &Renderer{out: out, color: color}
}

func (r *Renderer) style(code, text string) string {
	if !r.color {
		return text
	}
	return "\x1b[" + code + "m" + text + "\x1b[0m"
}

func (r *Renderer) Dim(s string) string    { return r.style("2", s) }
func (r *Renderer) Bold(s string) string   { return r.style("1", s) }
func (r *Renderer) Cyan(s string) string   { return r.style("36", s) }
func (r *Renderer) Green(s string) string  { return r.style("32", s) }
func (r *Renderer) Yellow(s string) string { return r.style("33", s) }
func (r *Renderer) Red(s string) string    { return r.style("31", s) }

func (r *Renderer) ResetTurn() {
	r.mu.Lock()
	r.inReasoning = false
	r.inText = false
	r.lastUsage = wire.Usage{}
	r.mu.Unlock()
}

// Callbacks returns an agent.Callbacks wired directly to this terminal renderer.
func (r *Renderer) Callbacks() agent.Callbacks {
	return agent.Callbacks{
		OnReasoningDelta: func(delta string) {
			r.mu.Lock()
			defer r.mu.Unlock()
			if !r.inReasoning {
				if r.inText {
					fmt.Fprintln(r.out)
					r.inText = false
				}
				fmt.Fprint(r.out, r.Dim("💭 "))
				r.inReasoning = true
			}
			fmt.Fprint(r.out, r.Dim(delta))
		},
		OnTextDelta: func(delta string) {
			r.mu.Lock()
			defer r.mu.Unlock()
			if r.inReasoning {
				fmt.Fprint(r.out, "\n\n")
				r.inReasoning = false
			}
			r.inText = true
			fmt.Fprint(r.out, delta)
		},
		OnToolStart: func(_ string, name string, args json.RawMessage) {
			r.mu.Lock()
			defer r.mu.Unlock()
			if r.inReasoning || r.inText {
				fmt.Fprintln(r.out)
				r.inReasoning = false
				r.inText = false
			}
			preview := summarizeArgs(args)
			if preview != "" {
				fmt.Fprintf(r.out, "%s %s %s\n", r.Cyan("▸"), r.Bold(name), r.Dim(preview))
			} else {
				fmt.Fprintf(r.out, "%s %s\n", r.Cyan("▸"), r.Bold(name))
			}
		},
		OnToolEnd: func(_ string, name string, res tools.Result, elapsed time.Duration) {
			r.mu.Lock()
			defer r.mu.Unlock()
			icon := r.Green("✓")
			if res.IsError {
				icon = r.Red("✗")
			}
			summary := res.Summary
			if summary == "" {
				if res.IsError {
					summary = "error"
				} else {
					summary = "ok"
				}
			}
			fmt.Fprintf(r.out, "  %s %s %s\n", icon, name, r.Dim(fmt.Sprintf("%s · %s", summary, elapsed.Round(time.Millisecond))))
			if res.Diff != "" {
				r.renderDiffLocked(res.Diff)
			}
		},
		OnUsage: func(u wire.Usage) {
			r.mu.Lock()
			r.lastUsage = u
			r.mu.Unlock()
		},
		OnAutoCompact: func(dropped int) {
			r.mu.Lock()
			defer r.mu.Unlock()
			fmt.Fprintf(r.out, "\n%s\n", r.Yellow(fmt.Sprintf("↻ auto-compacted %d earlier messages to preserve context window", dropped)))
		},
		OnNotice: func(text string) {
			r.mu.Lock()
			defer r.mu.Unlock()
			fmt.Fprintf(r.out, "%s\n", r.Yellow("ℹ "+text))
		},
	}
}

func (r *Renderer) FinishTurn() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.inReasoning || r.inText {
		fmt.Fprintln(r.out)
		r.inReasoning = false
		r.inText = false
	}
	if r.lastUsage.TotalTokens > 0 {
		fmt.Fprintf(r.out, "%s\n", r.Dim(fmt.Sprintf("   [tokens: in=%d out=%d total=%d]", r.lastUsage.InputTokens, r.lastUsage.OutputTokens, r.lastUsage.TotalTokens)))
	}
}

func (r *Renderer) renderDiffLocked(diff string) {
	lines := strings.Split(diff, "\n")
	limit := min(len(lines), 30)
	for i := 0; i < limit; i++ {
		line := lines[i]
		switch {
		case strings.HasPrefix(line, "+++") || strings.HasPrefix(line, "---") || strings.HasPrefix(line, "@@"):
			fmt.Fprintf(r.out, "    %s\n", r.Cyan(line))
		case strings.HasPrefix(line, "+"):
			fmt.Fprintf(r.out, "    %s\n", r.Green(line))
		case strings.HasPrefix(line, "-"):
			fmt.Fprintf(r.out, "    %s\n", r.Red(line))
		default:
			fmt.Fprintf(r.out, "    %s\n", r.Dim(line))
		}
	}
	if len(lines) > limit {
		fmt.Fprintf(r.out, "    %s\n", r.Dim(fmt.Sprintf("... (%d more diff lines)", len(lines)-limit)))
	}
}

func summarizeArgs(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		s := strings.TrimSpace(string(raw))
		if len(s) > 80 {
			return s[:80] + "..."
		}
		return s
	}
	for _, key := range []string{"path", "command", "pattern", "prompt", "role"} {
		if v, ok := m[key]; ok {
			s := strings.ReplaceAll(fmt.Sprint(v), "\n", " ")
			if len(s) > 80 {
				s = s[:80] + "..."
			}
			return s
		}
	}
	return ""
}
