package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// GlobTool finds files matching recursive glob patterns (**, *, ?, {a,b}).
type GlobTool struct {
	Cwd string
}

func (t *GlobTool) Name() string   { return "glob" }
func (t *GlobTool) ReadOnly() bool { return true }
func (t *GlobTool) Description() string {
	return "Find files matching a glob pattern (supports **, *, ?, {a,b}). Skips .git, node_modules, target by default."
}

func (t *GlobTool) Parameters() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"pattern": map[string]any{
				"type":        "string",
				"description": "Glob pattern such as '**/*.go' or 'src/**/*.{ts,tsx}'.",
			},
			"path": map[string]any{
				"type":        "string",
				"description": "Optional base directory (defaults to cwd).",
			},
			"sort_by": map[string]any{
				"type":        "string",
				"enum":        []string{"path", "mtime"},
				"description": "Sort results by path (default) or most-recent mtime.",
			},
			"max_results": map[string]any{
				"type":        "integer",
				"description": "Maximum number of paths to return (default 200).",
			},
		},
		"required": []string{"pattern"},
	}
}

type globArgs struct {
	Pattern    string `json:"pattern"`
	Path       string `json:"path"`
	SortBy     string `json:"sort_by"`
	MaxResults int    `json:"max_results"`
}

func (t *GlobTool) Execute(ctx context.Context, rawArgs json.RawMessage) (Result, error) {
	var args globArgs
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return Result{Content: "invalid arguments: " + err.Error(), IsError: true}, nil
	}
	if strings.TrimSpace(args.Pattern) == "" {
		return Result{Content: "pattern is required", IsError: true}, nil
	}
	maxResults := args.MaxResults
	if maxResults <= 0 {
		maxResults = 200
	}
	root := ResolvePath(t.Cwd, args.Path)
	if _, err := os.Stat(root); err != nil {
		return Result{Content: fmt.Sprintf("glob %s: %v", args.Path, err), IsError: true}, nil
	}

	type entry struct {
		rel   string
		mtime time.Time
	}
	var matches []entry
	ignorePatterns := loadRootGitignore(root)

	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if d.IsDir() {
			if p != root && (defaultIgnoredDirs[d.Name()] || matchesGitignore(root, p, true, ignorePatterns)) {
				return filepath.SkipDir
			}
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return nil
		}
		relSlash := filepath.ToSlash(rel)
		if matchesGitignore(root, p, false, ignorePatterns) {
			return nil
		}
		if matchGlobPattern(args.Pattern, relSlash) {
			var mt time.Time
			if args.SortBy == "mtime" {
				if info, err := d.Info(); err == nil {
					mt = info.ModTime()
				}
			}
			matches = append(matches, entry{rel: relSlash, mtime: mt})
		}
		return nil
	})

	if args.SortBy == "mtime" {
		sort.Slice(matches, func(i, j int) bool {
			if !matches[i].mtime.Equal(matches[j].mtime) {
				return matches[i].mtime.After(matches[j].mtime)
			}
			return matches[i].rel < matches[j].rel
		})
	} else {
		sort.Slice(matches, func(i, j int) bool { return matches[i].rel < matches[j].rel })
	}

	if len(matches) == 0 {
		return Result{Content: fmt.Sprintf("No files matched %q.", args.Pattern), Summary: "0 files"}, nil
	}

	var sb strings.Builder
	shown := min(len(matches), maxResults)
	for i := 0; i < shown; i++ {
		sb.WriteString(matches[i].rel)
		sb.WriteByte('\n')
	}
	if len(matches) > shown {
		fmt.Fprintf(&sb, "... (+%d more files)\n", len(matches)-shown)
	}
	return Result{
		Content: sb.String(),
		Summary: fmt.Sprintf("%d files", len(matches)),
	}, nil
}

// matchGlobPattern supports **, *, ?, and single-level {a,b,c} brace expansion.
func matchGlobPattern(pattern, target string) bool {
	pattern = filepath.ToSlash(strings.TrimSpace(pattern))
	target = filepath.ToSlash(target)
	for _, expanded := range expandBraces(pattern) {
		re := globToRegex(expanded)
		if re != nil && re.MatchString(target) {
			return true
		}
	}
	return false
}

func expandBraces(pattern string) []string {
	open := strings.IndexByte(pattern, '{')
	if open < 0 {
		return []string{pattern}
	}
	closeIdx := strings.IndexByte(pattern[open:], '}')
	if closeIdx < 0 {
		return []string{pattern}
	}
	closeIdx += open
	prefix := pattern[:open]
	suffix := pattern[closeIdx+1:]
	parts := strings.Split(pattern[open+1:closeIdx], ",")
	var out []string
	for _, p := range parts {
		out = append(out, expandBraces(prefix+p+suffix)...)
	}
	return out
}

func globToRegex(glob string) *regexp.Regexp {
	var sb strings.Builder
	sb.WriteString("^")
	for i := 0; i < len(glob); i++ {
		ch := glob[i]
		switch ch {
		case '*':
			if i+1 < len(glob) && glob[i+1] == '*' {
				if i+2 < len(glob) && glob[i+2] == '/' {
					sb.WriteString("(?:.*/)?")
					i += 2
				} else {
					sb.WriteString(".*")
					i++
				}
			} else {
				sb.WriteString("[^/]*")
			}
		case '?':
			sb.WriteString("[^/]")
		case '.', '+', '(', ')', '|', '^', '$', '[', ']', '\\', '{', '}':
			sb.WriteByte('\\')
			sb.WriteByte(ch)
		default:
			sb.WriteByte(ch)
		}
	}
	sb.WriteString("$")
	re, err := regexp.Compile(sb.String())
	if err != nil {
		return nil
	}
	return re
}
