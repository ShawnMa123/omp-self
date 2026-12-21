package tools

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReadWriteEditGrepGlobTodoShell(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	locker := NewFileLocker()

	writeTool := &WriteTool{Cwd: dir, Locker: locker}
	readTool := &ReadTool{
		Cwd: dir,
		SkillLookup: func(name string) (string, string, bool) {
			if name == "demo" {
				return "Skill instructions here", "/skills/demo/SKILL.md", true
			}
			return "", "", false
		},
	}
	editTool := &EditTool{Cwd: dir, Locker: locker}
	grepTool := &GrepTool{Cwd: dir}
	globTool := &GlobTool{Cwd: dir}
	todoTool := &TodoTool{}
	shellTool := &ShellTool{Cwd: dir}

	// Write + .gitignore
	res, err := writeTool.Execute(ctx, json.RawMessage(`{"path":"src/app.go","content":"package main\n\nfunc hello() string {\n\treturn \"OLD_TOKEN\"\n}\n"}`))
	if err != nil || res.IsError {
		t.Fatalf("write failed: %v %+v", err, res)
	}
	_, _ = writeTool.Execute(ctx, json.RawMessage(`{"path":".gitignore","content":"ignored/\n"}`))
	_, _ = writeTool.Execute(ctx, json.RawMessage(`{"path":"ignored/secret.txt","content":"OLD_TOKEN\n"}`))

	// Read file + skill://
	rres, _ := readTool.Execute(ctx, json.RawMessage(`{"path":"src/app.go","start_line":3,"end_line":5}`))
	if rres.IsError || !strings.Contains(rres.Content, "OLD_TOKEN") {
		t.Fatalf("read failed: %+v", rres)
	}
	sres, _ := readTool.Execute(ctx, json.RawMessage(`{"path":"skill://demo"}`))
	if sres.IsError || !strings.Contains(sres.Content, "Skill instructions here") {
		t.Fatalf("skill read failed: %+v", sres)
	}

	// Edit
	eres, _ := editTool.Execute(ctx, json.RawMessage(`{"path":"src/app.go","old_text":"OLD_TOKEN","new_text":"NEW_TOKEN"}`))
	if eres.IsError || !strings.Contains(eres.Diff, "+") || !strings.Contains(eres.Diff, "NEW_TOKEN") {
		t.Fatalf("edit failed: %+v", eres)
	}

	// Grep respects .gitignore
	gres, _ := grepTool.Execute(ctx, json.RawMessage(`{"pattern":"NEW_TOKEN|OLD_TOKEN"}`))
	if gres.IsError || !strings.Contains(gres.Content, "src/app.go") || strings.Contains(gres.Content, "ignored/secret.txt") {
		t.Fatalf("grep failed: %+v", gres)
	}

	// Glob with braces
	glres, _ := globTool.Execute(ctx, json.RawMessage(`{"pattern":"**/*.{go,txt}"}`))
	if glres.IsError || !strings.Contains(glres.Content, "src/app.go") || strings.Contains(glres.Content, "ignored/secret.txt") {
		t.Fatalf("glob failed: %+v", glres)
	}

	// Todo
	tres, _ := todoTool.Execute(ctx, json.RawMessage(`{"items":[{"title":"Step 1","status":"completed"},{"title":"Step 2","status":"in_progress"}]}`))
	if tres.IsError || !strings.Contains(tres.Summary, "1/2 completed") {
		t.Fatalf("todo failed: %+v", tres)
	}

	// Shell
	shres, _ := shellTool.Execute(ctx, json.RawMessage(`{"command":"echo kcode-shell-ok"}`))
	if shres.IsError || !strings.Contains(shres.Content, "kcode-shell-ok") {
		t.Fatalf("shell failed: %+v", shres)
	}

	// Verify file on disk
	disk, err := os.ReadFile(filepath.Join(dir, "src", "app.go"))
	if err != nil || !strings.Contains(string(disk), "NEW_TOKEN") {
		t.Fatalf("expected updated file on disk, got: %v %s", err, string(disk))
	}
}
