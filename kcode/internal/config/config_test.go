package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadCustomPromptsAndModelParams(t *testing.T) {
	home := t.TempDir()
	cwd := t.TempDir()
	kcodeHome := filepath.Join(home, ".kcode")
	projectDir := filepath.Join(cwd, ".kcode")

	writeFile := func(p, content string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	t.Setenv("KCODE_HOME", kcodeHome)
	t.Setenv("CORP_TOKEN_TEST", "secret-corp-token")
	t.Setenv("KCODE_BASE_URL", "")
	t.Setenv("KCODE_API_KEY", "")
	t.Setenv("KCODE_TEMPERATURE", "")
	t.Setenv("KCODE_TOP_P", "")
	t.Setenv("KCODE_REASONING_EFFORT", "")
	t.Setenv("KCODE_MAX_TOKENS", "")
	t.Setenv("KCODE_SYSTEM_PROMPT_FILE", "")

	writeFile(filepath.Join(kcodeHome, "settings.json"), `{
		"baseUrl": "http://127.0.0.1:4000/v1",
		"apiKey": "${CORP_TOKEN_TEST}",
		"temperature": 0.3,
		"topP": 0.9,
		"reasoningEffort": "medium",
		"headers": {"X-App": "global", "X-Token": "${CORP_TOKEN_TEST}"},
		"extraBody": {"enable_thinking": true}
	}`)
	writeFile(filepath.Join(projectDir, "settings.json"), `{
		"temperature": 0.15,
		"headers": {"X-App": "project-override"},
		"appendSystemPrompt": "Project setting note."
	}`)
	writeFile(filepath.Join(kcodeHome, "SYSTEM.md"), "Global custom base prompt.")
	writeFile(filepath.Join(projectDir, "SYSTEM.md"), "Project custom base prompt.")
	writeFile(filepath.Join(projectDir, "APPEND_SYSTEM.md"), "Project append file.")
	writeFile(filepath.Join(projectDir, "models.json"), `{
		"models": [{
			"id": "qwen-coder",
			"api": "chat",
			"reasoningEffort": "high",
			"headers": {"X-Route": "coder"},
			"extraBody": {"seed": 42},
			"systemPrompt": "Use Go idioms."
		}]
	}`)

	cfg, err := Load(cwd)
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	if cfg.APIKey != "secret-corp-token" {
		t.Fatalf("expected expanded APIKey, got %q", cfg.APIKey)
	}
	if cfg.SystemPrompt != "Project custom base prompt." {
		t.Fatalf("expected project SYSTEM.md override, got %q", cfg.SystemPrompt)
	}
	if !strings.Contains(cfg.AppendSystemPrompt, "Project append file.") || !strings.Contains(cfg.AppendSystemPrompt, "Project setting note.") {
		t.Fatalf("unexpected AppendSystemPrompt: %q", cfg.AppendSystemPrompt)
	}
	if cfg.Temperature == nil || *cfg.Temperature != 0.15 {
		t.Fatalf("expected project temperature 0.15, got %v", cfg.Temperature)
	}
	if cfg.Headers["X-App"] != "project-override" || cfg.Headers["X-Token"] != "secret-corp-token" {
		t.Fatalf("unexpected headers: %+v", cfg.Headers)
	}

	if len(cfg.CustomModels) != 1 {
		t.Fatalf("expected 1 custom model, got %d", len(cfg.CustomModels))
	}
	merged := cfg.ApplyDefaultsToModel(cfg.CustomModels[0])
	if merged.ReasoningEffort != "high" {
		t.Fatalf("expected per-model reasoningEffort=high, got %q", merged.ReasoningEffort)
	}
	if merged.Temperature == nil || *merged.Temperature != 0.15 {
		t.Fatalf("expected inherited temperature 0.15, got %v", merged.Temperature)
	}
	if merged.Headers["X-Route"] != "coder" || merged.Headers["X-Token"] != "secret-corp-token" {
		t.Fatalf("unexpected merged model headers: %+v", merged.Headers)
	}
	if merged.ExtraBody["enable_thinking"] != true || merged.ExtraBody["seed"] != float64(42) {
		t.Fatalf("unexpected merged extraBody: %+v", merged.ExtraBody)
	}
}
