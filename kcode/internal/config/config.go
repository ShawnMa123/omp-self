package config

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// APIKind controls which wire protocol talks to the intranet gateway.
type APIKind string

const (
	APIAuto      APIKind = "auto"
	APIChat      APIKind = "chat"
	APIResponses APIKind = "responses"
)

// ModelSpec describes a model endpoint, inference defaults, and vendor extensions.
type ModelSpec struct {
	ID              string            `json:"id"`
	Name            string            `json:"name,omitempty"`
	API             APIKind           `json:"api,omitempty"`
	BaseURL         string            `json:"baseUrl,omitempty"`
	APIKey          string            `json:"apiKey,omitempty"`
	ContextWindow   int               `json:"contextWindow,omitempty"`
	MaxTokens       int               `json:"maxTokens,omitempty"`
	Reasoning       bool              `json:"reasoning,omitempty"`
	Temperature     *float64          `json:"temperature,omitempty"`
	TopP            *float64          `json:"topP,omitempty"`
	ReasoningEffort string            `json:"reasoningEffort,omitempty"` // off | low | medium | high | xhigh
	Headers         map[string]string `json:"headers,omitempty"`
	ExtraBody       map[string]any    `json:"extraBody,omitempty"`
	SystemPrompt    string            `json:"systemPrompt,omitempty"`
}

// Settings holds persisted user or project preferences from settings.json.
type Settings struct {
	BaseURL            string            `json:"baseUrl,omitempty"`
	APIKey             string            `json:"apiKey,omitempty"`
	Model              string            `json:"model,omitempty"`
	API                APIKind           `json:"api,omitempty"`
	AllowedHosts       []string          `json:"allowedHosts,omitempty"`
	Shell              string            `json:"shell,omitempty"`
	AutoCompactRatio   float64           `json:"autoCompactRatio,omitempty"`
	MaxToolTurns       int               `json:"maxToolTurns,omitempty"`
	EnablePlugins      *bool             `json:"enablePlugins,omitempty"`
	NodeBinary         string            `json:"nodeBinary,omitempty"`
	MaxTokens          int               `json:"maxTokens,omitempty"`
	Temperature        *float64          `json:"temperature,omitempty"`
	TopP               *float64          `json:"topP,omitempty"`
	ReasoningEffort    string            `json:"reasoningEffort,omitempty"`
	Headers            map[string]string `json:"headers,omitempty"`
	ExtraBody          map[string]any    `json:"extraBody,omitempty"`
	SystemPrompt       string            `json:"systemPrompt,omitempty"`
	SystemPromptFile   string            `json:"systemPromptFile,omitempty"`
	AppendSystemPrompt string            `json:"appendSystemPrompt,omitempty"`
}

// Config is the resolved runtime configuration for a kcode invocation.
type Config struct {
	Cwd                string
	HomeDir            string
	ConfigDir          string
	SessionsDir        string
	BaseURL            string
	APIKey             string
	Model              string
	API                APIKind
	AllowedHosts       []string
	Shell              string
	AutoCompactRatio   float64
	MaxToolTurns       int
	EnablePlugins      bool
	NodeBinary         string
	MaxTokens          int
	Temperature        *float64
	TopP               *float64
	ReasoningEffort    string
	Headers            map[string]string
	ExtraBody          map[string]any
	SystemPrompt       string
	SystemPromptSource string
	AppendSystemPrompt string
	CustomModels       []ModelSpec
}

// Load resolves configuration from defaults, ~/.kcode/settings.json, .kcode/settings.json,
// models.json, SYSTEM.md / APPEND_SYSTEM.md, and environment variables.
func Load(cwd string) (*Config, error) {
	if cwd == "" {
		var err error
		cwd, err = os.Getwd()
		if err != nil {
			return nil, err
		}
	}
	absCwd, err := filepath.Abs(cwd)
	if err == nil {
		cwd = absCwd
	}

	homeDir, err := os.UserHomeDir()
	if err != nil {
		homeDir = "."
	}
	configDir := filepath.Join(homeDir, ".kcode")
	if v := strings.TrimSpace(os.Getenv("KCODE_HOME")); v != "" {
		configDir = v
	}

	globalSettings := loadSettings(filepath.Join(configDir, "settings.json"))
	projectSettings := loadSettings(filepath.Join(cwd, ".kcode", "settings.json"))
	settings := mergeSettings(globalSettings, projectSettings)
	models := loadCustomModels(configDir, cwd)

	cfg := &Config{
		Cwd:              cwd,
		HomeDir:          homeDir,
		ConfigDir:        configDir,
		SessionsDir:      filepath.Join(configDir, "sessions", ProjectHash(cwd)),
		BaseURL:          firstNonEmpty(os.Getenv("KCODE_BASE_URL"), settings.BaseURL, "http://127.0.0.1:4000/v1"),
		APIKey:           ExpandEnvValue(firstNonEmpty(os.Getenv("KCODE_API_KEY"), settings.APIKey)),
		Model:            firstNonEmpty(os.Getenv("KCODE_MODEL"), settings.Model),
		API:              parseAPIKind(firstNonEmpty(os.Getenv("KCODE_API"), string(settings.API), string(APIAuto))),
		Shell:            firstNonEmpty(os.Getenv("KCODE_SHELL"), settings.Shell),
		AutoCompactRatio: settings.AutoCompactRatio,
		MaxToolTurns:     settings.MaxToolTurns,
		EnablePlugins:    true,
		NodeBinary:       firstNonEmpty(os.Getenv("KCODE_NODE"), settings.NodeBinary, "node"),
		MaxTokens:        settings.MaxTokens,
		Temperature:      cloneFloatPtr(settings.Temperature),
		TopP:             cloneFloatPtr(settings.TopP),
		ReasoningEffort:  NormalizeEffort(firstNonEmpty(os.Getenv("KCODE_REASONING_EFFORT"), settings.ReasoningEffort)),
		Headers:          expandHeaderMap(settings.Headers),
		ExtraBody:        cloneAnyMap(settings.ExtraBody),
		CustomModels:     models,
	}

	if v := parseIntEnv("KCODE_MAX_TOKENS"); v > 0 {
		cfg.MaxTokens = v
	}
	if v := parseFloatEnv("KCODE_TEMPERATURE"); v != nil {
		cfg.Temperature = v
	}
	if v := parseFloatEnv("KCODE_TOP_P"); v != nil {
		cfg.TopP = v
	}

	if cfg.AutoCompactRatio <= 0 || cfg.AutoCompactRatio >= 1 {
		cfg.AutoCompactRatio = 0.80
	}
	if cfg.MaxToolTurns <= 0 {
		cfg.MaxToolTurns = 64
	}
	if settings.EnablePlugins != nil {
		cfg.EnablePlugins = *settings.EnablePlugins
	}
	if strings.EqualFold(os.Getenv("KCODE_NO_PLUGINS"), "1") || strings.EqualFold(os.Getenv("KCODE_NO_PLUGINS"), "true") {
		cfg.EnablePlugins = false
	}

	// Resolve external SYSTEM.md override (env > project file > global file > settings file/text).
	resolveSystemPrompts(cfg, settings)

	cfg.AllowedHosts = append(cfg.AllowedHosts, settings.AllowedHosts...)
	if envHosts := strings.TrimSpace(os.Getenv("KCODE_ALLOWED_HOSTS")); envHosts != "" {
		for _, part := range strings.Split(envHosts, ",") {
			if h := strings.TrimSpace(part); h != "" {
				cfg.AllowedHosts = append(cfg.AllowedHosts, h)
			}
		}
	}
	for _, m := range cfg.CustomModels {
		if m.BaseURL != "" {
			cfg.AllowedHosts = append(cfg.AllowedHosts, m.BaseURL)
		}
	}
	cfg.BaseURL = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")

	return cfg, nil
}

// ApplyDefaultsToModel merges Config-level defaults (headers, extraBody, temperature, topP,
// reasoningEffort, maxTokens) beneath per-model overrides without mutating the original spec.
func (c *Config) ApplyDefaultsToModel(m ModelSpec) ModelSpec {
	out := m
	if out.BaseURL == "" {
		out.BaseURL = c.BaseURL
	}
	if out.APIKey != "" {
		out.APIKey = ExpandEnvValue(out.APIKey)
	}
	if out.MaxTokens == 0 && c.MaxTokens > 0 {
		out.MaxTokens = c.MaxTokens
	}
	if out.Temperature == nil && c.Temperature != nil {
		out.Temperature = cloneFloatPtr(c.Temperature)
	}
	if out.TopP == nil && c.TopP != nil {
		out.TopP = cloneFloatPtr(c.TopP)
	}
	if out.ReasoningEffort == "" && c.ReasoningEffort != "" {
		out.ReasoningEffort = c.ReasoningEffort
	} else {
		out.ReasoningEffort = NormalizeEffort(out.ReasoningEffort)
	}
	out.Headers = MergeStringMaps(c.Headers, expandHeaderMap(m.Headers))
	out.ExtraBody = MergeAnyMaps(c.ExtraBody, m.ExtraBody)
	return out
}

// NormalizeEffort validates and canonicalizes a reasoning effort string.
func NormalizeEffort(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "off", "none", "disabled":
		return "off"
	case "minimal", "low":
		return "low"
	case "medium", "med":
		return "medium"
	case "high":
		return "high"
	case "xhigh", "max":
		return "xhigh"
	default:
		return ""
	}
}

// ExpandEnvValue expands ${VAR} placeholders using process environment variables.
func ExpandEnvValue(s string) string {
	if !strings.Contains(s, "${") {
		return s
	}
	return os.Expand(s, os.Getenv)
}

// MergeStringMaps returns a new map with entries from base overridden by overlay.
func MergeStringMaps(base, overlay map[string]string) map[string]string {
	if len(base) == 0 && len(overlay) == 0 {
		return nil
	}
	out := make(map[string]string, len(base)+len(overlay))
	for k, v := range base {
		out[k] = v
	}
	for k, v := range overlay {
		out[k] = v
	}
	return out
}

// MergeAnyMaps returns a shallow-merged copy of base overridden by overlay.
func MergeAnyMaps(base, overlay map[string]any) map[string]any {
	if len(base) == 0 && len(overlay) == 0 {
		return nil
	}
	out := make(map[string]any, len(base)+len(overlay))
	for k, v := range base {
		out[k] = v
	}
	for k, v := range overlay {
		out[k] = v
	}
	return out
}

// ProjectHash returns a short deterministic folder key for a workspace path.
func ProjectHash(cwd string) string {
	clean := filepath.Clean(cwd)
	sum := sha256.Sum256([]byte(strings.ToLower(clean)))
	return hex.EncodeToString(sum[:8])
}

func resolveSystemPrompts(cfg *Config, s Settings) {
	tryFile := func(p string) (string, string, bool) {
		if strings.TrimSpace(p) == "" {
			return "", "", false
		}
		if !filepath.IsAbs(p) {
			p = filepath.Join(cfg.Cwd, p)
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return "", "", false
		}
		text := strings.TrimSpace(string(data))
		if text == "" {
			return "", "", false
		}
		return text, p, true
	}

	overrideCandidates := []string{
		strings.TrimSpace(os.Getenv("KCODE_SYSTEM_PROMPT_FILE")),
		filepath.Join(cfg.Cwd, ".kcode", "SYSTEM.md"),
		filepath.Join(cfg.Cwd, ".omp", "SYSTEM.md"),
		filepath.Join(cfg.ConfigDir, "SYSTEM.md"),
		filepath.Join(cfg.HomeDir, ".omp", "agent", "SYSTEM.md"),
		strings.TrimSpace(s.SystemPromptFile),
	}
	for _, cand := range overrideCandidates {
		if text, src, ok := tryFile(cand); ok {
			cfg.SystemPrompt = text
			cfg.SystemPromptSource = src
			break
		}
	}
	if cfg.SystemPrompt == "" && strings.TrimSpace(s.SystemPrompt) != "" {
		cfg.SystemPrompt = strings.TrimSpace(s.SystemPrompt)
		cfg.SystemPromptSource = "settings.json"
	}

	var appends []string
	appendFiles := []string{
		filepath.Join(cfg.ConfigDir, "APPEND_SYSTEM.md"),
		filepath.Join(cfg.HomeDir, ".omp", "agent", "APPEND_SYSTEM.md"),
		filepath.Join(cfg.Cwd, ".kcode", "APPEND_SYSTEM.md"),
		filepath.Join(cfg.Cwd, ".omp", "APPEND_SYSTEM.md"),
	}
	for _, p := range appendFiles {
		if text, _, ok := tryFile(p); ok {
			appends = append(appends, text)
		}
	}
	if t := strings.TrimSpace(s.AppendSystemPrompt); t != "" {
		appends = append(appends, t)
	}
	if len(appends) > 0 {
		cfg.AppendSystemPrompt = strings.Join(appends, "\n\n")
	}
}

func mergeSettings(base, over Settings) Settings {
	out := base
	if over.BaseURL != "" {
		out.BaseURL = over.BaseURL
	}
	if over.APIKey != "" {
		out.APIKey = over.APIKey
	}
	if over.Model != "" {
		out.Model = over.Model
	}
	if over.API != "" {
		out.API = over.API
	}
	if len(over.AllowedHosts) > 0 {
		out.AllowedHosts = append(append([]string(nil), base.AllowedHosts...), over.AllowedHosts...)
	}
	if over.Shell != "" {
		out.Shell = over.Shell
	}
	if over.AutoCompactRatio > 0 {
		out.AutoCompactRatio = over.AutoCompactRatio
	}
	if over.MaxToolTurns > 0 {
		out.MaxToolTurns = over.MaxToolTurns
	}
	if over.EnablePlugins != nil {
		out.EnablePlugins = over.EnablePlugins
	}
	if over.NodeBinary != "" {
		out.NodeBinary = over.NodeBinary
	}
	if over.MaxTokens > 0 {
		out.MaxTokens = over.MaxTokens
	}
	if over.Temperature != nil {
		out.Temperature = cloneFloatPtr(over.Temperature)
	}
	if over.TopP != nil {
		out.TopP = cloneFloatPtr(over.TopP)
	}
	if over.ReasoningEffort != "" {
		out.ReasoningEffort = over.ReasoningEffort
	}
	out.Headers = MergeStringMaps(base.Headers, over.Headers)
	out.ExtraBody = MergeAnyMaps(base.ExtraBody, over.ExtraBody)
	if over.SystemPrompt != "" {
		out.SystemPrompt = over.SystemPrompt
	}
	if over.SystemPromptFile != "" {
		out.SystemPromptFile = over.SystemPromptFile
	}
	if over.AppendSystemPrompt != "" {
		if out.AppendSystemPrompt != "" {
			out.AppendSystemPrompt += "\n\n" + over.AppendSystemPrompt
		} else {
			out.AppendSystemPrompt = over.AppendSystemPrompt
		}
	}
	return out
}

func expandHeaderMap(m map[string]string) map[string]string {
	if len(m) == 0 {
		return nil
	}
	out := make(map[string]string, len(m))
	for k, v := range m {
		out[k] = ExpandEnvValue(v)
	}
	return out
}

func cloneAnyMap(m map[string]any) map[string]any {
	if len(m) == 0 {
		return nil
	}
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

func cloneFloatPtr(p *float64) *float64 {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func parseIntEnv(key string) int {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return 0
	}
	v, err := strconv.Atoi(raw)
	if err != nil {
		return 0
	}
	return v
}

func parseFloatEnv(key string) *float64 {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return nil
	}
	v, err := strconv.ParseFloat(raw, 64)
	if err != nil {
		return nil
	}
	return &v
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

func parseAPIKind(raw string) APIKind {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "chat", "chat-wire", "openai-completions":
		return APIChat
	case "responses", "responses-wire", "openai-responses":
		return APIResponses
	default:
		return APIAuto
	}
}

func loadSettings(path string) Settings {
	var s Settings
	data, err := os.ReadFile(path)
	if err != nil {
		return s
	}
	_ = json.Unmarshal(data, &s)
	return s
}

type modelsFile struct {
	Models []ModelSpec `json:"models"`
}

func loadCustomModels(configDir, cwd string) []ModelSpec {
	candidates := []string{
		filepath.Join(configDir, "models.json"),
		filepath.Join(cwd, ".kcode", "models.json"),
	}
	var out []ModelSpec
	seen := make(map[string]int)
	for _, p := range candidates {
		data, err := os.ReadFile(p)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			continue
		}
		var mf modelsFile
		if err := json.Unmarshal(data, &mf); err == nil && len(mf.Models) > 0 {
			for _, m := range mf.Models {
				if m.ID == "" {
					continue
				}
				if idx, ok := seen[m.ID]; ok {
					out[idx] = m
				} else {
					seen[m.ID] = len(out)
					out = append(out, m)
				}
			}
			continue
		}
		var arr []ModelSpec
		if err := json.Unmarshal(data, &arr); err == nil {
			for _, m := range arr {
				if m.ID == "" {
					continue
				}
				if idx, ok := seen[m.ID]; ok {
					out[idx] = m
				} else {
					seen[m.ID] = len(out)
					out = append(out, m)
				}
			}
		}
	}
	return out
}
