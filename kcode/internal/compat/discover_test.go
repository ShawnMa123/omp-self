package compat

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDiscoverOmpAndPiAssets(t *testing.T) {
	home := t.TempDir()
	cfgDir := filepath.Join(home, ".kcode")
	cwd := t.TempDir()

	writeFile := func(p, content string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	writeFile(filepath.Join(cwd, "AGENTS.md"), "# Repo Rules\nAlways run go test.\n")
	writeFile(filepath.Join(cwd, ".omp", "skills", "deploy", "SKILL.md"), "---\nname: deploy-check\ndescription: Verify release artifacts\n---\nRun build.ps1 first.\n")
	writeFile(filepath.Join(cwd, ".pi", "prompts", "review.md"), "---\ndescription: Quick code review\n---\nReview changes: $ARGUMENTS\n")
	writeFile(filepath.Join(home, ".omp", "agent", "plugins", "my-plugin", "package.json"), `{"name":"my-plugin","omp":{"extensions":["src/index.ts"]}}`)
	writeFile(filepath.Join(home, ".omp", "agent", "plugins", "my-plugin", "src", "index.ts"), `export default function(pi) {}`)
	writeFile(filepath.Join(cwd, ".mcp.json"), `{"mcpServers":{"local-echo":{"command":"echo","args":["hi"]}}}`)

	res := Discover(home, cfgDir, cwd)
	if len(res.Rules) != 1 {
		t.Fatalf("expected 1 rule, got %d", len(res.Rules))
	}
	if body, _, ok := res.SkillLookup("deploy-check"); !ok || body != "Run build.ps1 first." {
		t.Fatalf("expected skill deploy-check, got ok=%v body=%q", ok, body)
	}
	if len(res.Commands) != 1 || res.Commands[0].Name != "review" {
		t.Fatalf("expected markdown command review, got %+v", res.Commands)
	}
	if len(res.Extensions) != 1 || res.Extensions[0].Name != "my-plugin" {
		t.Fatalf("expected 1 extension my-plugin, got %+v", res.Extensions)
	}
	if len(res.MCPServers) != 1 || res.MCPServers[0].Name != "local-echo" {
		t.Fatalf("expected 1 MCP server local-echo, got %+v", res.MCPServers)
	}
}
