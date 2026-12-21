package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/ShawnMa123/kcode/internal/wire"
)

// Result is the structured output of a tool invocation.
type Result struct {
	Content string
	Summary string
	Diff    string
	IsError bool
}

// Tool defines an executable capability advertised to the LLM.
type Tool interface {
	Name() string
	Description() string
	Parameters() map[string]any
	ReadOnly() bool
	Execute(ctx context.Context, rawArgs json.RawMessage) (Result, error)
}

// SkillLookup resolves a skill:// URI into its markdown content.
type SkillLookup func(name string) (content string, path string, ok bool)

// SubagentRequest describes an isolated child agent invocation.
type SubagentRequest struct {
	Role     string
	Prompt   string
	ReadOnly bool
}

// SubagentRunner executes a subagent task without creating an import cycle.
type SubagentRunner func(ctx context.Context, req SubagentRequest) (string, error)

// FileLocker serializes writes to the same canonical file path.
type FileLocker struct {
	mu    sync.Mutex
	locks map[string]*sync.Mutex
}

// NewFileLocker constructs a per-path mutex registry.
func NewFileLocker() *FileLocker {
	return &FileLocker{locks: make(map[string]*sync.Mutex)}
}

// Lock acquires the write lock for path and returns an unlock function.
func (fl *FileLocker) Lock(p string) func() {
	key := strings.ToLower(filepath.Clean(p))
	fl.mu.Lock()
	m, ok := fl.locks[key]
	if !ok {
		m = &sync.Mutex{}
		fl.locks[key] = m
	}
	fl.mu.Unlock()
	m.Lock()
	return m.Unlock
}

// Registry stores built-in, MCP, and plugin tools in deterministic presentation order.
type Registry struct {
	mu           sync.RWMutex
	tools        map[string]Tool
	builtinOrder []string
	active       map[string]bool
}

// NewRegistry creates an empty tool registry.
func NewRegistry() *Registry {
	return &Registry{
		tools:  make(map[string]Tool),
		active: make(map[string]bool),
	}
}

// Register adds or replaces a tool. Builtin tools preserve registration order for stable prompt caching.
func (r *Registry) Register(t Tool, builtin bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	name := t.Name()
	if _, exists := r.tools[name]; !exists && builtin {
		r.builtinOrder = append(r.builtinOrder, name)
	}
	r.tools[name] = t
	r.active[name] = true
}

// Get retrieves a registered tool by name.
func (r *Registry) Get(name string) (Tool, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	t, ok := r.tools[name]
	return t, ok
}

// SetActive restricts active tools to the provided names (unknown names are ignored).
func (r *Registry) SetActive(names []string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	next := make(map[string]bool, len(names))
	for _, n := range names {
		if _, ok := r.tools[n]; ok {
			next[n] = true
		}
	}
	r.active = next
}

// ActiveNames returns active tool names in deterministic order (built-ins first, then sorted extras).
func (r *Registry) ActiveNames() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	seen := make(map[string]bool)
	out := make([]string, 0, len(r.active))
	for _, name := range r.builtinOrder {
		if r.active[name] {
			out = append(out, name)
			seen[name] = true
		}
	}
	var extras []string
	for name, on := range r.active {
		if on && !seen[name] {
			extras = append(extras, name)
		}
	}
	sort.Strings(extras)
	return append(out, extras...)
}

// AllNames returns every registered tool name in deterministic order.
func (r *Registry) AllNames() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	seen := make(map[string]bool)
	out := make([]string, 0, len(r.tools))
	for _, name := range r.builtinOrder {
		if _, ok := r.tools[name]; ok {
			out = append(out, name)
			seen[name] = true
		}
	}
	var extras []string
	for name := range r.tools {
		if !seen[name] {
			extras = append(extras, name)
		}
	}
	sort.Strings(extras)
	return append(out, extras...)
}

// Definitions builds wire tool definitions for all active tools.
func (r *Registry) Definitions() []wire.ToolDefinition {
	names := r.ActiveNames()
	r.mu.RLock()
	defer r.mu.RUnlock()
	defs := make([]wire.ToolDefinition, 0, len(names))
	for _, name := range names {
		t := r.tools[name]
		defs = append(defs, wire.ToolDefinition{
			Name:        t.Name(),
			Description: t.Description(),
			Parameters:  t.Parameters(),
		})
	}
	return defs
}

// ResolvePath resolves p relative to cwd when not absolute.
func ResolvePath(cwd, p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return cwd
	}
	if filepath.IsAbs(p) {
		return filepath.Clean(p)
	}
	return filepath.Clean(filepath.Join(cwd, p))
}

// TruncateOutput bounds tool output bytes to avoid blowing the context window.
func TruncateOutput(s string, maxBytes int) (string, bool) {
	if len(s) <= maxBytes {
		return s, false
	}
	cut := s[:maxBytes]
	if idx := strings.LastIndexByte(cut, '\n'); idx > maxBytes/2 {
		cut = cut[:idx]
	}
	return fmt.Sprintf("%s\n... [truncated: showing %d of %d bytes]", cut, len(cut), len(s)), true
}
