package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
)

// TodoItem represents one step in a session task checklist.
type TodoItem struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Status string `json:"status"` // pending | in_progress | completed
}

// TodoTool maintains a structured task list for the active session.
type TodoTool struct {
	mu       sync.RWMutex
	items    []TodoItem
	OnChange func([]TodoItem)
}

func (t *TodoTool) Name() string   { return "todo" }
func (t *TodoTool) ReadOnly() bool { return false }
func (t *TodoTool) Description() string {
	return "Update or inspect the session's task checklist (statuses: pending, in_progress, completed)."
}

func (t *TodoTool) Parameters() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"items": map[string]any{
				"type":        "array",
				"description": "Complete ordered checklist replacing the previous list. Omit to read current items.",
				"items": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"id":     map[string]any{"type": "string"},
						"title":  map[string]any{"type": "string"},
						"status": map[string]any{"type": "string", "enum": []string{"pending", "in_progress", "completed"}},
					},
					"required": []string{"title", "status"},
				},
			},
		},
	}
}

type todoArgs struct {
	Items []TodoItem `json:"items"`
}

func (t *TodoTool) Items() []TodoItem {
	t.mu.RLock()
	defer t.mu.RUnlock()
	out := make([]TodoItem, len(t.items))
	copy(out, t.items)
	return out
}

func (t *TodoTool) Execute(_ context.Context, rawArgs json.RawMessage) (Result, error) {
	var args todoArgs
	if len(rawArgs) > 0 {
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return Result{Content: "invalid arguments: " + err.Error(), IsError: true}, nil
		}
	}

	if args.Items != nil {
		cleaned := make([]TodoItem, 0, len(args.Items))
		for i, it := range args.Items {
			id := strings.TrimSpace(it.ID)
			if id == "" {
				id = fmt.Sprintf("%d", i+1)
			}
			st := strings.ToLower(strings.TrimSpace(it.Status))
			switch st {
			case "pending", "in_progress", "completed":
			default:
				st = "pending"
			}
			cleaned = append(cleaned, TodoItem{ID: id, Title: strings.TrimSpace(it.Title), Status: st})
		}
		t.mu.Lock()
		t.items = cleaned
		cb := t.OnChange
		t.mu.Unlock()
		if cb != nil {
			cb(cleaned)
		}
	}

	items := t.Items()
	if len(items) == 0 {
		return Result{Content: "No todo items.", Summary: "0 items"}, nil
	}
	var sb strings.Builder
	done := 0
	for _, it := range items {
		mark := "[ ]"
		switch it.Status {
		case "completed":
			mark = "[x]"
			done++
		case "in_progress":
			mark = "[~]"
		}
		fmt.Fprintf(&sb, "%s %s (%s)\n", mark, it.Title, it.Status)
	}
	return Result{
		Content: sb.String(),
		Summary: fmt.Sprintf("%d/%d completed", done, len(items)),
	}, nil
}
