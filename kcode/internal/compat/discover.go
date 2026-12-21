package compat

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/ShawnMa123/kcode/internal/prompt"
)

// Skill holds a discovered SKILL.md document.
type Skill struct {
	Name        string
	Description string
	Path        string
	Body        string
}

// MarkdownCommand is a custom slash command loaded from commands/*.md or prompts/*.md.
type MarkdownCommand struct {
	Name        string
	Description string
	Path        string
	Template    string
}

// ExtensionEntry represents a discovered dynamic .ts/.js omp or pi extension file.
type ExtensionEntry struct {
	Name       string
	Path       string
	PluginRoot string
}

// MCPServerConfig represents one stdio MCP server declaration from mcp.json.
type MCPServerConfig struct {
	Name    string            `json:"-"`
	Command string            `json:"command"`
	Args    []string          `json:"args,omitempty"`
	Env     map[string]string `json:"env,omitempty"`
	Cwd     string            `json:"cwd,omitempty"`
	Enabled *bool             `json:"enabled,omitempty"`
}

// DiscoveryResult aggregates all natively discovered omp/pi/kcode assets.
type DiscoveryResult struct {
	Rules      []prompt.RuleDoc
	Skills     []Skill
	Commands   []MarkdownCommand
	Extensions []ExtensionEntry
	MCPServers []MCPServerConfig
}

// SkillLookup returns a tools.SkillLookup resolver backed by discovered skills.
func (d *DiscoveryResult) SkillLookup(name string) (string, string, bool) {
	target := strings.ToLower(strings.TrimSpace(name))
	for _, sk := range d.Skills {
		if strings.ToLower(sk.Name) == target {
			return sk.Body, sk.Path, true
		}
	}
	return "", "", false
}

// SkillSummaries converts discovered skills into prompt summaries.
func (d *DiscoveryResult) SkillSummaries() []prompt.SkillSummary {
	out := make([]prompt.SkillSummary, 0, len(d.Skills))
	for _, sk := range d.Skills {
		out = append(out, prompt.SkillSummary{
			Name:        sk.Name,
			Description: sk.Description,
			Path:        sk.Path,
		})
	}
	return out
}

// Discover scans standard kcode, omp, pi, and claude global + project locations.
func Discover(homeDir, configDir, cwd string) *DiscoveryResult {
	res := &DiscoveryResult{}

	// 1. Rules & AGENTS.md / CLAUDE.md
	res.Rules = discoverRules(homeDir, configDir, cwd)

	// 2. Skills (global first, project overrides same name)
	skillDirs := []string{
		filepath.Join(homeDir, ".pi", "agent", "skills"),
		filepath.Join(homeDir, ".omp", "agent", "skills"),
		filepath.Join(configDir, "skills"),
		filepath.Join(cwd, ".claude", "skills"),
		filepath.Join(cwd, ".pi", "skills"),
		filepath.Join(cwd, ".omp", "skills"),
		filepath.Join(cwd, ".kcode", "skills"),
	}
	res.Skills = discoverSkills(skillDirs)

	// 3. Markdown slash commands / prompt templates
	cmdDirs := []string{
		filepath.Join(homeDir, ".pi", "agent", "prompts"),
		filepath.Join(homeDir, ".omp", "agent", "commands"),
		filepath.Join(configDir, "commands"),
		filepath.Join(cwd, ".pi", "prompts"),
		filepath.Join(cwd, ".omp", "commands"),
		filepath.Join(cwd, ".kcode", "commands"),
	}
	res.Commands = discoverMarkdownCommands(cmdDirs)

	// 4. Dynamic omp/pi TS/JS extensions & plugins
	extDirs := []string{
		filepath.Join(homeDir, ".pi", "agent", "extensions"),
		filepath.Join(homeDir, ".omp", "agent", "extensions"),
		filepath.Join(homeDir, ".omp", "agent", "plugins"),
		filepath.Join(configDir, "extensions"),
		filepath.Join(configDir, "plugins"),
		filepath.Join(cwd, ".pi", "extensions"),
		filepath.Join(cwd, ".omp", "extensions"),
		filepath.Join(cwd, ".omp", "plugins"),
		filepath.Join(cwd, ".kcode", "extensions"),
		filepath.Join(cwd, ".kcode", "plugins"),
	}
	res.Extensions = discoverExtensions(extDirs)

	// Also pick up skills shipped inside discovered plugin roots.
	var pluginSkillDirs []string
	seenRoots := make(map[string]bool)
	for _, ext := range res.Extensions {
		if ext.PluginRoot != "" && !seenRoots[ext.PluginRoot] {
			seenRoots[ext.PluginRoot] = true
			pluginSkillDirs = append(pluginSkillDirs, filepath.Join(ext.PluginRoot, "skills"))
		}
	}
	if len(pluginSkillDirs) > 0 {
		merged := append(pluginSkillDirs, skillDirs...)
		res.Skills = discoverSkills(merged)
	}

	// 5. MCP configs
	mcpFiles := []string{
		filepath.Join(homeDir, ".pi", "agent", "mcp.json"),
		filepath.Join(homeDir, ".omp", "agent", "mcp.json"),
		filepath.Join(configDir, "mcp.json"),
		filepath.Join(cwd, ".mcp.json"),
		filepath.Join(cwd, ".pi", "mcp.json"),
		filepath.Join(cwd, ".omp", "mcp.json"),
		filepath.Join(cwd, ".kcode", "mcp.json"),
	}
	res.MCPServers = discoverMCPServers(mcpFiles)

	return res
}

func discoverRules(homeDir, configDir, cwd string) []prompt.RuleDoc {
	var out []prompt.RuleDoc
	seen := make(map[string]bool)

	addFile := func(p string, forceAlways bool) {
		abs, err := filepath.Abs(p)
		if err != nil {
			abs = p
		}
		key := strings.ToLower(abs)
		if seen[key] {
			return
		}
		data, err := os.ReadFile(abs)
		if err != nil {
			return
		}
		seen[key] = true
		fm, body := ParseFrontmatter(string(data))
		if strings.TrimSpace(body) == "" {
			return
		}
		always := forceAlways
		if strings.EqualFold(fm["alwaysApply"], "true") || strings.EqualFold(fm["trigger"], "always_on") {
			always = true
		}
		var globs []string
		if g := strings.TrimSpace(fm["globs"]); g != "" {
			for _, part := range strings.Split(g, ",") {
				if t := strings.Trim(strings.TrimSpace(part), `"'[]`); t != "" {
					globs = append(globs, t)
				}
			}
		}
		out = append(out, prompt.RuleDoc{
			Name:        strings.TrimSuffix(filepath.Base(abs), filepath.Ext(abs)),
			Path:        abs,
			Description: fm["description"],
			Globs:       globs,
			AlwaysApply: always || len(globs) == 0,
			Content:     body,
		})
	}

	// Standard project context files
	for _, name := range []string{"AGENTS.md", "CLAUDE.md", ".kcode/AGENTS.md"} {
		addFile(filepath.Join(cwd, name), true)
	}

	ruleDirs := []string{
		filepath.Join(homeDir, ".omp", "agent", "rules"),
		filepath.Join(configDir, "rules"),
		filepath.Join(cwd, ".pi", "rules"),
		filepath.Join(cwd, ".omp", "rules"),
		filepath.Join(cwd, ".kcode", "rules"),
	}
	for _, dir := range ruleDirs {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })
		for _, e := range entries {
			if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".md") {
				addFile(filepath.Join(dir, e.Name()), false)
			}
		}
	}
	return out
}

func discoverSkills(dirs []string) []Skill {
	byName := make(map[string]Skill)
	var order []string

	addSkill := func(skillFile string) {
		data, err := os.ReadFile(skillFile)
		if err != nil {
			return
		}
		fm, body := ParseFrontmatter(string(data))
		name := strings.TrimSpace(fm["name"])
		if name == "" {
			name = filepath.Base(filepath.Dir(skillFile))
		}
		desc := strings.TrimSpace(fm["description"])
		if desc == "" {
			desc = firstLine(body)
		}
		key := strings.ToLower(name)
		if _, exists := byName[key]; !exists {
			order = append(order, key)
		}
		byName[key] = Skill{
			Name:        name,
			Description: desc,
			Path:        skillFile,
			Body:        strings.TrimSpace(body),
		}
	}

	for _, dir := range dirs {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })
		for _, e := range entries {
			p := filepath.Join(dir, e.Name())
			if e.IsDir() {
				sf := filepath.Join(p, "SKILL.md")
				if _, err := os.Stat(sf); err == nil {
					addSkill(sf)
				}
			} else if strings.EqualFold(e.Name(), "SKILL.md") {
				addSkill(p)
			}
		}
	}

	out := make([]Skill, 0, len(order))
	for _, k := range order {
		out = append(out, byName[k])
	}
	return out
}

func discoverMarkdownCommands(dirs []string) []MarkdownCommand {
	byName := make(map[string]MarkdownCommand)
	var order []string
	for _, dir := range dirs {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })
		for _, e := range entries {
			if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".md") {
				continue
			}
			p := filepath.Join(dir, e.Name())
			data, err := os.ReadFile(p)
			if err != nil {
				continue
			}
			fm, body := ParseFrontmatter(string(data))
			name := strings.TrimSpace(fm["name"])
			if name == "" {
				name = strings.TrimSuffix(e.Name(), filepath.Ext(e.Name()))
			}
			name = strings.TrimPrefix(name, "/")
			desc := strings.TrimSpace(fm["description"])
			if desc == "" {
				desc = firstLine(body)
			}
			key := strings.ToLower(name)
			if _, exists := byName[key]; !exists {
				order = append(order, key)
			}
			byName[key] = MarkdownCommand{
				Name:        name,
				Description: desc,
				Path:        p,
				Template:    strings.TrimSpace(body),
			}
		}
	}
	out := make([]MarkdownCommand, 0, len(order))
	for _, k := range order {
		out = append(out, byName[k])
	}
	return out
}

var extensionIndexNames = []string{"index.ts", "index.mts", "index.js", "index.mjs"}

func isExtensionScript(name string) bool {
	lower := strings.ToLower(name)
	if strings.HasSuffix(lower, ".d.ts") || strings.HasSuffix(lower, ".test.ts") || strings.HasSuffix(lower, ".spec.ts") {
		return false
	}
	return strings.HasSuffix(lower, ".ts") || strings.HasSuffix(lower, ".mts") || strings.HasSuffix(lower, ".js") || strings.HasSuffix(lower, ".mjs")
}

type pluginPackageJSON struct {
	Name string          `json:"name"`
	OMP  *pluginManifest `json:"omp"`
	Pi   *pluginManifest `json:"pi"`
}

type pluginManifest struct {
	Name       string                   `json:"name"`
	Extensions []string                 `json:"extensions"`
	Tools      string                   `json:"tools"`
	Hooks      string                   `json:"hooks"`
	Features   map[string]pluginFeature `json:"features"`
}

type pluginFeature struct {
	Default    *bool    `json:"default"`
	Extensions []string `json:"extensions"`
	Tools      []string `json:"tools"`
	Hooks      []string `json:"hooks"`
}

func discoverExtensions(dirs []string) []ExtensionEntry {
	var out []ExtensionEntry
	seen := make(map[string]bool)

	add := func(name, filePath, pluginRoot string) {
		abs, err := filepath.Abs(filePath)
		if err != nil {
			abs = filePath
		}
		key := strings.ToLower(abs)
		if seen[key] {
			return
		}
		st, err := os.Stat(abs)
		if err != nil || st.IsDir() {
			return
		}
		seen[key] = true
		if name == "" {
			name = strings.TrimSuffix(filepath.Base(abs), filepath.Ext(abs))
		}
		out = append(out, ExtensionEntry{Name: name, Path: abs, PluginRoot: pluginRoot})
	}

	resolveManifestDir := func(dir string) bool {
		raw, err := os.ReadFile(filepath.Join(dir, "package.json"))
		if err != nil {
			return false
		}
		var pkg pluginPackageJSON
		if err := json.Unmarshal(raw, &pkg); err != nil {
			return false
		}
		m := pkg.OMP
		if m == nil {
			m = pkg.Pi
		}
		if m == nil {
			return false
		}
		label := m.Name
		if label == "" {
			label = pkg.Name
		}
		if label == "" {
			label = filepath.Base(dir)
		}
		var rels []string
		rels = append(rels, m.Extensions...)
		if m.Tools != "" {
			rels = append(rels, m.Tools)
		}
		if m.Hooks != "" {
			rels = append(rels, m.Hooks)
		}
		for _, feat := range m.Features {
			if feat.Default != nil && !*feat.Default {
				continue
			}
			rels = append(rels, feat.Extensions...)
			rels = append(rels, feat.Tools...)
			rels = append(rels, feat.Hooks...)
		}
		if len(rels) == 0 {
			return false
		}
		for _, rel := range rels {
			cand := filepath.Join(dir, rel)
			if st, err := os.Stat(cand); err == nil {
				if st.IsDir() {
					if idx := findIndex(cand); idx != "" {
						add(label, idx, dir)
					}
				} else {
					add(label, cand, dir)
				}
			}
		}
		return true
	}

	for _, dir := range dirs {
		st, err := os.Stat(dir)
		if err != nil || !st.IsDir() {
			continue
		}
		if resolveManifestDir(dir) {
			continue
		}
		if idx := findIndex(dir); idx != "" {
			add(filepath.Base(dir), idx, dir)
			continue
		}
		children, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		sort.Slice(children, func(i, j int) bool { return children[i].Name() < children[j].Name() })
		for _, c := range children {
			cp := filepath.Join(dir, c.Name())
			cst, err := os.Stat(cp)
			if err != nil {
				continue
			}
			if cst.IsDir() {
				if resolveManifestDir(cp) {
					continue
				}
				if idx := findIndex(cp); idx != "" {
					add(c.Name(), idx, cp)
				}
			} else if isExtensionScript(c.Name()) {
				add(strings.TrimSuffix(c.Name(), filepath.Ext(c.Name())), cp, dir)
			}
		}
	}
	return out
}

func findIndex(dir string) string {
	for _, name := range extensionIndexNames {
		p := filepath.Join(dir, name)
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	return ""
}

func discoverMCPServers(files []string) []MCPServerConfig {
	byName := make(map[string]MCPServerConfig)
	var order []string
	for _, p := range files {
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var doc struct {
			MCPServers map[string]MCPServerConfig `json:"mcpServers"`
			Servers    map[string]MCPServerConfig `json:"servers"`
		}
		if err := json.Unmarshal(raw, &doc); err != nil {
			continue
		}
		merged := doc.MCPServers
		if len(merged) == 0 {
			merged = doc.Servers
		}
		names := make([]string, 0, len(merged))
		for k := range merged {
			names = append(names, k)
		}
		sort.Strings(names)
		for _, name := range names {
			srv := merged[name]
			if srv.Command == "" {
				continue
			}
			if srv.Enabled != nil && !*srv.Enabled {
				delete(byName, name)
				continue
			}
			srv.Name = name
			if _, ok := byName[name]; !ok {
				order = append(order, name)
			}
			byName[name] = srv
		}
	}
	out := make([]MCPServerConfig, 0, len(order))
	for _, name := range order {
		if srv, ok := byName[name]; ok {
			out = append(out, srv)
		}
	}
	return out
}

// ParseFrontmatter extracts simple YAML frontmatter key:value pairs and strips the header block.
func ParseFrontmatter(src string) (map[string]string, string) {
	norm := strings.ReplaceAll(src, "\r\n", "\n")
	meta := make(map[string]string)
	if !strings.HasPrefix(norm, "---\n") {
		return meta, norm
	}
	rest := norm[4:]
	end := strings.Index(rest, "\n---\n")
	if end < 0 {
		if strings.HasSuffix(rest, "\n---") {
			end = len(rest) - 4
		} else {
			return meta, norm
		}
	}
	header := rest[:end]
	body := rest[end+4:]
	body = strings.TrimPrefix(body, "\n")

	for _, line := range strings.Split(header, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		if k != "" {
			meta[k] = v
		}
	}
	return meta, body
}

func firstLine(s string) string {
	for _, line := range strings.Split(s, "\n") {
		t := strings.TrimSpace(strings.TrimLeft(line, "#-* "))
		if t != "" {
			if len(t) > 120 {
				return t[:120] + "..."
			}
			return t
		}
	}
	return ""
}
