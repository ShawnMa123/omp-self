package prompt

import (
	_ "embed"
	"fmt"
	"runtime"
	"strings"
	"time"
)

//go:embed system.md
var baseSystemPrompt string

// RuleDoc represents an always-on or glob-scoped rule file (AGENTS.md / CLAUDE.md / rules/*.md).
type RuleDoc struct {
	Name        string
	Path        string
	Description string
	Globs       []string
	AlwaysApply bool
	Content     string
}

// SkillSummary advertises a discovered SKILL.md entry to the model.
type SkillSummary struct {
	Name        string
	Description string
	Path        string
}

// BuildInput holds dynamic context injected into the system prompt.
type BuildInput struct {
	BaseOverride string // Optional full replacement for embedded system.md (from SYSTEM.md / --system-prompt)
	Cwd          string
	ShellHint    string
	ExtraPrompt  string // Appended instructions (from APPEND_SYSTEM.md / settings / --append-system-prompt)
	ModelPrompt  string // Optional per-model system prompt from models.json
	Rules        []RuleDoc
	Skills       []SkillSummary
	ExtraNotes   []string
}

// Build assembles the complete system prompt with stable ordering for prompt caching.
func Build(in BuildInput) string {
	var sb strings.Builder
	base := strings.TrimSpace(baseSystemPrompt)
	if t := strings.TrimSpace(in.BaseOverride); t != "" {
		base = t
	}
	sb.WriteString(base)
	sb.WriteString("\n\n# Environment\n")
	fmt.Fprintf(&sb, "- Workspace: %s\n", in.Cwd)
	fmt.Fprintf(&sb, "- OS/Arch: %s/%s\n", runtime.GOOS, runtime.GOARCH)
	if in.ShellHint != "" {
		fmt.Fprintf(&sb, "- Shell: %s\n", in.ShellHint)
	}
	fmt.Fprintf(&sb, "- Date: %s\n", time.Now().Format("2006-01-02"))

	var alwaysRules []RuleDoc
	var scopedRules []RuleDoc
	for _, r := range in.Rules {
		if r.AlwaysApply || len(r.Globs) == 0 {
			alwaysRules = append(alwaysRules, r)
		} else {
			scopedRules = append(scopedRules, r)
		}
	}

	if len(alwaysRules) > 0 {
		sb.WriteString("\n# Project Rules & Context\n")
		for _, r := range alwaysRules {
			fmt.Fprintf(&sb, "\n<rule path=%q>\n%s\n</rule>\n", r.Path, strings.TrimSpace(r.Content))
		}
	}

	if len(scopedRules) > 0 {
		sb.WriteString("\n# Domain Rules (read when working on matching files)\n")
		for _, r := range scopedRules {
			fmt.Fprintf(&sb, "- %s (%s): %s [%s]\n", r.Name, strings.Join(r.Globs, ", "), r.Description, r.Path)
		}
	}

	if len(in.Skills) > 0 {
		sb.WriteString("\n# Available Skills\n")
		sb.WriteString("If a skill matches the user's request, read it first via `read` with `path: \"skill://<name>\"`.\n<skills>\n")
		for _, sk := range in.Skills {
			fmt.Fprintf(&sb, "- %s: %s\n", sk.Name, sk.Description)
		}
		sb.WriteString("</skills>\n")
	}

	if strings.TrimSpace(in.ExtraPrompt) != "" {
		sb.WriteString("\n# Additional Instructions\n")
		sb.WriteString(strings.TrimSpace(in.ExtraPrompt))
		sb.WriteByte('\n')
	}

	if strings.TrimSpace(in.ModelPrompt) != "" {
		sb.WriteString("\n# Model Instructions\n")
		sb.WriteString(strings.TrimSpace(in.ModelPrompt))
		sb.WriteByte('\n')
	}

	for _, note := range in.ExtraNotes {
		if t := strings.TrimSpace(note); t != "" {
			sb.WriteByte('\n')
			sb.WriteString(t)
			sb.WriteByte('\n')
		}
	}

	return sb.String()
}
