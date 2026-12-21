package tools

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const (
	defaultReadMaxLines = 800
	defaultReadMaxBytes = 48 * 1024
)

// ReadTool reads files, directories, and skill:// URIs.
type ReadTool struct {
	Cwd         string
	SkillLookup SkillLookup
}

func (t *ReadTool) Name() string { return "read" }
func (t *ReadTool) ReadOnly() bool { return true }
func (t *ReadTool) Description() string {
	return "Read a file (with optional 1-based start_line/end_line), list a directory, or read a skill://<name> document."
}

func (t *ReadTool) Parameters() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"path": map[string]any{
				"type":        "string",
				"description": "File or directory path (relative to cwd or absolute), or skill://<name>.",
			},
			"start_line": map[string]any{
				"type":        "integer",
				"description": "Optional 1-based start line (inclusive).",
			},
			"end_line": map[string]any{
				"type":        "integer",
				"description": "Optional 1-based end line (inclusive).",
			},
		},
		"required": []string{"path"},
	}
}

type readArgs struct {
	Path      string `json:"path"`
	StartLine int    `json:"start_line"`
	EndLine   int    `json:"end_line"`
	Offset    int    `json:"offset"` // compat alias
	Limit     int    `json:"limit"`  // compat alias
}

func (t *ReadTool) Execute(_ context.Context, rawArgs json.RawMessage) (Result, error) {
	var args readArgs
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return Result{Content: "invalid arguments: " + err.Error(), IsError: true}, nil
	}
	p := strings.TrimSpace(args.Path)
	if p == "" {
		return Result{Content: "path is required", IsError: true}, nil
	}

	if strings.HasPrefix(strings.ToLower(p), "skill://") {
		name := strings.TrimPrefix(p[len("skill://"):], "/")
		if t.SkillLookup != nil {
			if body, skillPath, ok := t.SkillLookup(name); ok {
				return Result{
					Content: fmt.Sprintf("# Skill: %s (%s)\n\n%s", name, skillPath, body),
					Summary: fmt.Sprintf("skill://%s", name),
				}, nil
			}
		}
		return Result{Content: fmt.Sprintf("skill not found: %s", name), IsError: true}, nil
	}

	abs := ResolvePath(t.Cwd, p)
	info, err := os.Stat(abs)
	if err != nil {
		return Result{Content: fmt.Sprintf("read %s: %v", p, err), IsError: true}, nil
	}

	if info.IsDir() {
		entries, err := os.ReadDir(abs)
		if err != nil {
			return Result{Content: fmt.Sprintf("readdir %s: %v", p, err), IsError: true}, nil
		}
		sort.Slice(entries, func(i, j int) bool {
			if entries[i].IsDir() != entries[j].IsDir() {
				return entries[i].IsDir()
			}
			return entries[i].Name() < entries[j].Name()
		})
		var sb strings.Builder
		limit := min(len(entries), 300)
		for i := 0; i < limit; i++ {
			name := entries[i].Name()
			if entries[i].IsDir() {
				name += "/"
			}
			sb.WriteString(name)
			sb.WriteByte('\n')
		}
		if len(entries) > limit {
			fmt.Fprintf(&sb, "... (+%d more entries)\n", len(entries)-limit)
		}
		return Result{
			Content: sb.String(),
			Summary: fmt.Sprintf("%s (%d entries)", filepath.Base(abs), len(entries)),
		}, nil
	}

	data, err := os.ReadFile(abs)
	if err != nil {
		return Result{Content: fmt.Sprintf("read %s: %v", p, err), IsError: true}, nil
	}
	if isLikelyBinary(data) {
		return Result{
			Content: fmt.Sprintf("Binary file: %s (%d bytes)", p, len(data)),
			Summary: fmt.Sprintf("%s (binary, %d bytes)", filepath.Base(abs), len(data)),
		}, nil
	}

	normalized := strings.ReplaceAll(string(data), "\r\n", "\n")
	lines := strings.Split(normalized, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	total := len(lines)

	start := args.StartLine
	if start <= 0 && args.Offset > 0 {
		start = args.Offset
	}
	if start <= 0 {
		start = 1
	}
	end := args.EndLine
	if end <= 0 && args.Limit > 0 {
		end = start + args.Limit - 1
	}
	if end <= 0 || end > total {
		end = total
	}
	if start > total && total > 0 {
		return Result{
			Content: fmt.Sprintf("start_line %d exceeds file length (%d lines)", start, total),
			IsError: true,
		}, nil
	}
	if end-start+1 > defaultReadMaxLines {
		end = start + defaultReadMaxLines - 1
	}

	var sb strings.Builder
	fmt.Fprintf(&sb, "File: %s (lines %d-%d of %d)\n", p, start, end, total)
	bytesWritten := 0
	lastLine := start - 1
	for i := start; i <= end; i++ {
		line := fmt.Sprintf("%4d | %s\n", i, lines[i-1])
		if bytesWritten+len(line) > defaultReadMaxBytes && i > start {
			fmt.Fprintf(&sb, "... [byte limit reached at line %d of %d; use start_line/end_line to read more]\n", i-1, total)
			break
		}
		sb.WriteString(line)
		bytesWritten += len(line)
		lastLine = i
	}
	if end < total && lastLine == end {
		fmt.Fprintf(&sb, "... [%d more lines; pass start_line=%d to continue]\n", total-end, end+1)
	}
	return Result{
		Content: sb.String(),
		Summary: fmt.Sprintf("%s (%d-%d/%d lines)", filepath.Base(abs), start, max(start, lastLine), total),
	}, nil
}

func isLikelyBinary(data []byte) bool {
	sample := data
	if len(sample) > 8192 {
		sample = sample[:8192]
	}
	return bytes.IndexByte(sample, 0) >= 0
}
