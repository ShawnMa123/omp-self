package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// WriteTool creates or atomically overwrites a file.
type WriteTool struct {
	Cwd    string
	Locker *FileLocker
}

func (t *WriteTool) Name() string   { return "write" }
func (t *WriteTool) ReadOnly() bool { return false }
func (t *WriteTool) Description() string {
	return "Create a new file or overwrite an existing file with full content. Automatically creates parent directories."
}

func (t *WriteTool) Parameters() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"path": map[string]any{
				"type":        "string",
				"description": "Target file path (relative to cwd or absolute).",
			},
			"content": map[string]any{
				"type":        "string",
				"description": "Full text content to write.",
			},
		},
		"required": []string{"path", "content"},
	}
}

type writeArgs struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

func (t *WriteTool) Execute(_ context.Context, rawArgs json.RawMessage) (Result, error) {
	var args writeArgs
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return Result{Content: "invalid arguments: " + err.Error(), IsError: true}, nil
	}
	p := strings.TrimSpace(args.Path)
	if p == "" {
		return Result{Content: "path is required", IsError: true}, nil
	}
	abs := ResolvePath(t.Cwd, p)
	if t.Locker != nil {
		unlock := t.Locker.Lock(abs)
		defer unlock()
	}

	dir := filepath.Dir(abs)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Result{Content: fmt.Sprintf("mkdir %s: %v", dir, err), IsError: true}, nil
	}
	if err := atomicWriteFile(abs, []byte(args.Content), 0o644); err != nil {
		return Result{Content: fmt.Sprintf("write %s: %v", p, err), IsError: true}, nil
	}

	lineCount := strings.Count(args.Content, "\n")
	if len(args.Content) > 0 && !strings.HasSuffix(args.Content, "\n") {
		lineCount++
	}
	return Result{
		Content: fmt.Sprintf("Wrote %s (%d lines, %d bytes).", p, lineCount, len(args.Content)),
		Summary: fmt.Sprintf("%s (%d lines)", filepath.Base(abs), lineCount),
	}, nil
}

func atomicWriteFile(dst string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(dst)
	tmp, err := os.CreateTemp(dir, ".kcode-tmp-*")
	if err != nil {
		return os.WriteFile(dst, data, perm)
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	_ = os.Chmod(tmpName, perm)
	if err := os.Rename(tmpName, dst); err != nil {
		// On Windows, Rename over an existing open/read-only file can fail; fall back to direct write.
		if werr := os.WriteFile(dst, data, perm); werr != nil {
			return err
		}
		return nil
	}
	cleanup = false
	return nil
}
