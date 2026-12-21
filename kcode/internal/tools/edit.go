package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// EditTool performs exact (or trailing-whitespace-tolerant) surgical replacements in a file.
type EditTool struct {
	Cwd    string
	Locker *FileLocker
}

func (t *EditTool) Name() string   { return "edit" }
func (t *EditTool) ReadOnly() bool { return false }
func (t *EditTool) Description() string {
	return "Edit an existing file in place using exact target/replacement text. Supports a single edit (old_text/new_text) or multiple sequential edits."
}

func (t *EditTool) Parameters() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"path": map[string]any{
				"type":        "string",
				"description": "File path to modify.",
			},
			"old_text": map[string]any{
				"type":        "string",
				"description": "Exact existing text to replace (for single-edit mode).",
			},
			"new_text": map[string]any{
				"type":        "string",
				"description": "Replacement text (for single-edit mode).",
			},
			"replace_all": map[string]any{
				"type":        "boolean",
				"description": "Replace all occurrences instead of requiring a unique match.",
			},
			"edits": map[string]any{
				"type":        "array",
				"description": "Optional list of {old_text, new_text, replace_all?} edits applied in order.",
				"items": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"old_text":    map[string]any{"type": "string"},
						"new_text":    map[string]any{"type": "string"},
						"replace_all": map[string]any{"type": "boolean"},
					},
					"required": []string{"old_text", "new_text"},
				},
			},
		},
		"required": []string{"path"},
	}
}

type editHunk struct {
	OldText    string `json:"old_text"`
	NewText    string `json:"new_text"`
	ReplaceAll bool   `json:"replace_all"`
}

type editArgs struct {
	Path       string     `json:"path"`
	OldText    string     `json:"old_text"`
	NewText    string     `json:"new_text"`
	ReplaceAll bool       `json:"replace_all"`
	Edits      []editHunk `json:"edits"`
}

func (t *EditTool) Execute(_ context.Context, rawArgs json.RawMessage) (Result, error) {
	var args editArgs
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return Result{Content: "invalid arguments: " + err.Error(), IsError: true}, nil
	}
	p := strings.TrimSpace(args.Path)
	if p == "" {
		return Result{Content: "path is required", IsError: true}, nil
	}

	hunks := args.Edits
	if len(hunks) == 0 {
		if args.OldText == "" {
			return Result{Content: "either old_text/new_text or edits[] is required", IsError: true}, nil
		}
		hunks = []editHunk{{OldText: args.OldText, NewText: args.NewText, ReplaceAll: args.ReplaceAll}}
	}

	abs := ResolvePath(t.Cwd, p)
	if t.Locker != nil {
		unlock := t.Locker.Lock(abs)
		defer unlock()
	}

	raw, err := os.ReadFile(abs)
	if err != nil {
		return Result{Content: fmt.Sprintf("read %s: %v", p, err), IsError: true}, nil
	}

	usesCRLF := strings.Contains(string(raw), "\r\n")
	orig := strings.ReplaceAll(string(raw), "\r\n", "\n")
	cur := orig

	for i, h := range hunks {
		oldNorm := strings.ReplaceAll(h.OldText, "\r\n", "\n")
		newNorm := strings.ReplaceAll(h.NewText, "\r\n", "\n")
		if oldNorm == "" {
			return Result{Content: fmt.Sprintf("edit[%d]: old_text must not be empty", i), IsError: true}, nil
		}
		next, err := applyEditHunk(cur, oldNorm, newNorm, h.ReplaceAll)
		if err != nil {
			return Result{Content: fmt.Sprintf("edit[%d] in %s failed: %v", i, p, err), IsError: true}, nil
		}
		cur = next
	}

	if cur == orig {
		return Result{Content: fmt.Sprintf("No changes made to %s.", p), Summary: filepath.Base(abs) + " (unchanged)"}, nil
	}

	outStr := cur
	if usesCRLF {
		outStr = strings.ReplaceAll(cur, "\n", "\r\n")
	}
	if err := atomicWriteFile(abs, []byte(outStr), 0o644); err != nil {
		return Result{Content: fmt.Sprintf("write %s: %v", p, err), IsError: true}, nil
	}

	diff := buildCompactDiff(p, orig, cur)
	return Result{
		Content: fmt.Sprintf("Applied %d edit(s) to %s.\n\n%s", len(hunks), p, diff),
		Summary: fmt.Sprintf("%s (%d edit(s))", filepath.Base(abs), len(hunks)),
		Diff:    diff,
	}, nil
}

func applyEditHunk(src, oldText, newText string, replaceAll bool) (string, error) {
	count := strings.Count(src, oldText)
	if count == 1 || (count > 1 && replaceAll) {
		if replaceAll {
			return strings.ReplaceAll(src, oldText, newText), nil
		}
		return strings.Replace(src, oldText, newText, 1), nil
	}
	if count > 1 {
		return "", fmt.Errorf("old_text matched %d locations; provide more surrounding context or set replace_all=true", count)
	}

	// Fallback: match line-by-line ignoring trailing horizontal whitespace.
	srcLines := strings.Split(src, "\n")
	oldLines := strings.Split(oldText, "\n")
	if len(oldLines) == 0 || len(oldLines) > len(srcLines) {
		return "", fmt.Errorf("old_text not found")
	}
	var matches []int
	for i := 0; i <= len(srcLines)-len(oldLines); i++ {
		ok := true
		for j := 0; j < len(oldLines); j++ {
			if strings.TrimRight(srcLines[i+j], " \t") != strings.TrimRight(oldLines[j], " \t") {
				ok = false
				break
			}
		}
		if ok {
			matches = append(matches, i)
		}
	}
	if len(matches) == 0 {
		return "", fmt.Errorf("old_text not found (re-read the file to verify exact content)")
	}
	if len(matches) > 1 && !replaceAll {
		return "", fmt.Errorf("old_text matched %d locations (whitespace-normalized); add more context or set replace_all=true", len(matches))
	}

	newLines := strings.Split(newText, "\n")
	// Apply from bottom to top so line indices remain valid.
	for k := len(matches) - 1; k >= 0; k-- {
		pos := matches[k]
		next := make([]string, 0, len(srcLines)-len(oldLines)+len(newLines))
		next = append(next, srcLines[:pos]...)
		next = append(next, newLines...)
		next = append(next, srcLines[pos+len(oldLines):]...)
		srcLines = next
	}
	return strings.Join(srcLines, "\n"), nil
}

// buildCompactDiff creates a concise unified-style diff showing changed regions with 2 lines of context.
func buildCompactDiff(path, before, after string) string {
	a := strings.Split(before, "\n")
	b := strings.Split(after, "\n")

	prefix := 0
	for prefix < len(a) && prefix < len(b) && a[prefix] == b[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < len(a)-prefix && suffix < len(b)-prefix && a[len(a)-1-suffix] == b[len(b)-1-suffix] {
		suffix++
	}

	ctxBefore := max(0, prefix-2)
	aEnd := len(a) - suffix
	bEnd := len(b) - suffix
	ctxAfterA := min(len(a), aEnd+2)

	var sb strings.Builder
	fmt.Fprintf(&sb, "--- a/%s\n+++ b/%s\n", path, path)
	fmt.Fprintf(&sb, "@@ -%d,%d +%d,%d @@\n", ctxBefore+1, ctxAfterA-ctxBefore, ctxBefore+1, (bEnd-ctxBefore)+(ctxAfterA-aEnd))
	for i := ctxBefore; i < prefix; i++ {
		sb.WriteString(" " + a[i] + "\n")
	}
	removed := aEnd - prefix
	added := bEnd - prefix
	maxDisplay := 40
	for i := 0; i < removed && i < maxDisplay; i++ {
		sb.WriteString("-" + a[prefix+i] + "\n")
	}
	if removed > maxDisplay {
		fmt.Fprintf(&sb, "-... (%d more removed lines)\n", removed-maxDisplay)
	}
	for i := 0; i < added && i < maxDisplay; i++ {
		sb.WriteString("+" + b[prefix+i] + "\n")
	}
	if added > maxDisplay {
		fmt.Fprintf(&sb, "+... (%d more added lines)\n", added-maxDisplay)
	}
	for i := aEnd; i < ctxAfterA; i++ {
		sb.WriteString(" " + a[i] + "\n")
	}
	return strings.TrimRight(sb.String(), "\n")
}
