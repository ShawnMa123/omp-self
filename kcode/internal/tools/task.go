package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

// TaskTool delegates an isolated task to a child subagent goroutine.
type TaskTool struct {
	Runner SubagentRunner
}

func (t *TaskTool) Name() string   { return "task" }
func (t *TaskTool) ReadOnly() bool { return true }
func (t *TaskTool) Description() string {
	return "Spawn an isolated subagent to research code, inspect files, or perform a focused subtask and return a concise summary."
}

func (t *TaskTool) Parameters() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"role": map[string]any{
				"type":        "string",
				"description": "Short role label (e.g. 'Codebase Researcher', 'Test Reviewer').",
			},
			"prompt": map[string]any{
				"type":        "string",
				"description": "Detailed task instructions and expected output format.",
			},
			"read_only": map[string]any{
				"type":        "boolean",
				"description": "If true (default), subagent only has read/grep/glob tools.",
			},
		},
		"required": []string{"prompt"},
	}
}

type taskArgs struct {
	Role     string `json:"role"`
	Prompt   string `json:"prompt"`
	ReadOnly *bool  `json:"read_only"`
}

func (t *TaskTool) Execute(ctx context.Context, rawArgs json.RawMessage) (Result, error) {
	if t.Runner == nil {
		return Result{Content: "subagent runner is not available in this context", IsError: true}, nil
	}
	var args taskArgs
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return Result{Content: "invalid arguments: " + err.Error(), IsError: true}, nil
	}
	if strings.TrimSpace(args.Prompt) == "" {
		return Result{Content: "prompt is required", IsError: true}, nil
	}
	role := strings.TrimSpace(args.Role)
	if role == "" {
		role = "Subagent"
	}
	readOnly := true
	if args.ReadOnly != nil {
		readOnly = *args.ReadOnly
	}
	out, err := t.Runner(ctx, SubagentRequest{
		Role:     role,
		Prompt:   args.Prompt,
		ReadOnly: readOnly,
	})
	if err != nil {
		return Result{Content: fmt.Sprintf("subagent (%s) failed: %v", role, err), IsError: true}, nil
	}
	bounded, _ := TruncateOutput(out, 24*1024)
	return Result{
		Content: bounded,
		Summary: fmt.Sprintf("%s done (%d chars)", role, len(out)),
	}, nil
}
