package tools

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
)

var defaultIgnoredDirs = map[string]bool{
	".git":         true,
	"node_modules": true,
	"target":       true,
	"dist":         true,
	"dist-npm":     true,
	".venv":        true,
	"venv":         true,
	"__pycache__":  true,
	".next":        true,
	".nuxt":        true,
	"vendor":       true,
}

// GrepTool performs fast concurrent regex searches across workspace files.
type GrepTool struct {
	Cwd string
}

func (t *GrepTool) Name() string   { return "grep" }
func (t *GrepTool) ReadOnly() bool { return true }
func (t *GrepTool) Description() string {
	return "Search file contents using regular expressions. Automatically skips .git, node_modules, target, and binary files."
}

func (t *GrepTool) Parameters() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"pattern": map[string]any{
				"type":        "string",
				"description": "RE2 regular expression pattern to search for.",
			},
			"path": map[string]any{
				"type":        "string",
				"description": "Optional file or directory path to search (defaults to cwd).",
			},
			"glob": map[string]any{
				"type":        "string",
				"description": "Optional filename/path glob filter (e.g. '*.go', '**/*.ts', '*.{ts,tsx}').",
			},
			"case_insensitive": map[string]any{
				"type":        "boolean",
				"description": "Case-insensitive search.",
			},
			"context_lines": map[string]any{
				"type":        "integer",
				"description": "Lines of surrounding context (0..5).",
			},
			"max_results": map[string]any{
				"type":        "integer",
				"description": "Maximum number of matching lines to return (default 100).",
			},
		},
		"required": []string{"pattern"},
	}
}

type grepArgs struct {
	Pattern         string `json:"pattern"`
	Path            string `json:"path"`
	Glob            string `json:"glob"`
	CaseInsensitive bool   `json:"case_insensitive"`
	ContextLines    int    `json:"context_lines"`
	MaxResults      int    `json:"max_results"`
}

type grepFileResult struct {
	relPath string
	matches int
	lines   []string
}

func (t *GrepTool) Execute(ctx context.Context, rawArgs json.RawMessage) (Result, error) {
	var args grepArgs
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return Result{Content: "invalid arguments: " + err.Error(), IsError: true}, nil
	}
	if args.Pattern == "" {
		return Result{Content: "pattern is required", IsError: true}, nil
	}
	expr := args.Pattern
	if args.CaseInsensitive {
		expr = "(?i)" + expr
	}
	re, err := regexp.Compile(expr)
	if err != nil {
		return Result{Content: fmt.Sprintf("invalid regex %q: %v", args.Pattern, err), IsError: true}, nil
	}
	maxResults := args.MaxResults
	if maxResults <= 0 {
		maxResults = 100
	}
	if maxResults > 500 {
		maxResults = 500
	}
	ctxLines := args.ContextLines
	if ctxLines < 0 {
		ctxLines = 0
	}
	if ctxLines > 5 {
		ctxLines = 5
	}

	root := ResolvePath(t.Cwd, args.Path)
	info, err := os.Stat(root)
	if err != nil {
		return Result{Content: fmt.Sprintf("grep %s: %v", args.Path, err), IsError: true}, nil
	}

	var files []string
	if !info.IsDir() {
		files = []string{root}
	} else {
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
			if !d.Type().IsRegular() {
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
			if args.Glob != "" && !matchGlobPattern(args.Glob, relSlash) && !matchGlobPattern(args.Glob, filepath.Base(p)) {
				return nil
			}
			files = append(files, p)
			return nil
		})
	}

	workers := min(max(runtime.NumCPU(), 2), 8)
	if len(files) < workers {
		workers = max(len(files), 1)
	}
	jobs := make(chan string, len(files))
	for _, f := range files {
		jobs <- f
	}
	close(jobs)

	var (
		mu      sync.Mutex
		results []grepFileResult
		wg      sync.WaitGroup
	)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for f := range jobs {
				if ctx.Err() != nil {
					return
				}
				res, ok := grepOneFile(t.Cwd, f, re, ctxLines, 2*1024*1024)
				if ok {
					mu.Lock()
					results = append(results, res)
					mu.Unlock()
				}
			}
		}()
	}
	wg.Wait()

	sort.Slice(results, func(i, j int) bool { return results[i].relPath < results[j].relPath })

	var sb strings.Builder
	totalMatches := 0
	truncated := false
	for _, fr := range results {
		for _, line := range fr.lines {
			sb.WriteString(line)
			sb.WriteByte('\n')
		}
		totalMatches += fr.matches
		if totalMatches >= maxResults {
			truncated = true
			break
		}
	}

	if totalMatches == 0 {
		return Result{
			Content: fmt.Sprintf("No matches for %q.", args.Pattern),
			Summary: "0 matches",
		}, nil
	}
	if truncated {
		fmt.Fprintf(&sb, "... [capped at %d matches; narrow with path or glob]\n", maxResults)
	}
	out, _ := TruncateOutput(sb.String(), 40*1024)
	return Result{
		Content: out,
		Summary: fmt.Sprintf("%d matches in %d files", totalMatches, len(results)),
	}, nil
}

func grepOneFile(cwd, absPath string, re *regexp.Regexp, ctxLines int, maxFileSize int64) (grepFileResult, bool) {
	st, err := os.Stat(absPath)
	if err != nil || st.Size() > maxFileSize || st.Size() == 0 {
		return grepFileResult{}, false
	}
	data, err := os.ReadFile(absPath)
	if err != nil || isLikelyBinary(data) {
		return grepFileResult{}, false
	}

	rel := absPath
	if r, err := filepath.Rel(cwd, absPath); err == nil && !strings.HasPrefix(r, "..") {
		rel = filepath.ToSlash(r)
	} else {
		rel = filepath.ToSlash(absPath)
	}

	var lines []string
	sc := bufio.NewScanner(strings.NewReader(strings.ReplaceAll(string(data), "\r\n", "\n")))
	sc.Buffer(make([]byte, 32*1024), 1024*1024)
	for sc.Scan() {
		lines = append(lines, sc.Text())
	}

	var matchIdx []int
	for i, line := range lines {
		if re.MatchString(line) {
			matchIdx = append(matchIdx, i)
		}
	}
	if len(matchIdx) == 0 {
		return grepFileResult{}, false
	}

	outLines := make([]string, 0, len(matchIdx)*(1+2*ctxLines))
	emitted := make(map[int]bool)
	for _, idx := range matchIdx {
		lo := max(0, idx-ctxLines)
		hi := min(len(lines)-1, idx+ctxLines)
		for k := lo; k <= hi; k++ {
			if emitted[k] {
				continue
			}
			emitted[k] = true
			text := lines[k]
			if len(text) > 300 {
				text = text[:300] + "..."
			}
			sep := ":"
			if k != idx {
				sep = "-"
			}
			outLines = append(outLines, fmt.Sprintf("%s:%d%s %s", rel, k+1, sep, text))
		}
	}
	return grepFileResult{relPath: rel, matches: len(matchIdx), lines: outLines}, true
}

func loadRootGitignore(root string) []string {
	data, err := os.ReadFile(filepath.Join(root, ".gitignore"))
	if err != nil {
		return nil
	}
	var patterns []string
	for _, line := range strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "!") {
			continue
		}
		patterns = append(patterns, line)
	}
	return patterns
}

func matchesGitignore(root, absPath string, isDir bool, patterns []string) bool {
	if len(patterns) == 0 {
		return false
	}
	rel, err := filepath.Rel(root, absPath)
	if err != nil {
		return false
	}
	relSlash := filepath.ToSlash(rel)
	base := filepath.Base(absPath)
	for _, pat := range patterns {
		dirOnly := strings.HasSuffix(pat, "/")
		if dirOnly && !isDir {
			continue
		}
		clean := strings.TrimSuffix(strings.TrimPrefix(pat, "/"), "/")
		if clean == "" {
			continue
		}
		if strings.Contains(clean, "/") {
			if matchGlobPattern(clean, relSlash) {
				return true
			}
		} else {
			if matchGlobPattern(clean, base) || matchGlobPattern("**/"+clean, relSlash) {
				return true
			}
		}
	}
	return false
}
