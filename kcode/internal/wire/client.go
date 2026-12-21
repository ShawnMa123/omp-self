package wire

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/ShawnMa123/kcode/internal/config"
	"github.com/ShawnMa123/kcode/internal/netguard"
)

// HTTPStatusError captures non-2xx gateway responses for retry decisions and user diagnostics.
type HTTPStatusError struct {
	StatusCode int
	Endpoint   string
	Body       string
}

func (e *HTTPStatusError) Error() string {
	if e.Body != "" {
		return fmt.Sprintf("gateway HTTP %d at %s: %s", e.StatusCode, e.Endpoint, e.Body)
	}
	return fmt.Sprintf("gateway HTTP %d at %s", e.StatusCode, e.Endpoint)
}

// Retryable reports whether a failed gateway response is transient (429 / 5xx).
func (e *HTTPStatusError) Retryable() bool {
	return e.StatusCode == http.StatusTooManyRequests || e.StatusCode >= 500
}

// Client talks to an intranet OpenAI-compatible / LiteLLM gateway via a firewalled HTTP client.
type Client struct {
	httpClient     *http.Client
	guard          *netguard.Guard
	baseURL        string
	apiKey         string
	defaultHeaders map[string]string
}

// NewClient constructs a gateway Client protected by guard.
func NewClient(baseURL, apiKey string, guard *netguard.Guard, defaultHeaders ...map[string]string) *Client {
	if guard == nil {
		guard = netguard.New(baseURL)
	} else {
		guard.AllowURL(baseURL)
	}
	var hdrs map[string]string
	for _, h := range defaultHeaders {
		hdrs = config.MergeStringMaps(hdrs, h)
	}
	// Streaming completions may run for several minutes; rely on request context for cancellation.
	return &Client{
		httpClient:     guard.NewHTTPClient(0),
		guard:          guard,
		baseURL:        strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		apiKey:         strings.TrimSpace(apiKey),
		defaultHeaders: hdrs,
	}
}

// Guard returns the underlying egress firewall.
func (c *Client) Guard() *netguard.Guard {
	return c.guard
}

// Stream dispatches a completion request using either chat-completions or responses SSE protocol.
func (c *Client) Stream(ctx context.Context, model config.ModelSpec, req StreamRequest, onEvent func(StreamEvent)) (*StreamResponse, error) {
	baseURL := c.baseURL
	if model.BaseURL != "" {
		baseURL = strings.TrimRight(strings.TrimSpace(model.BaseURL), "/")
	}
	apiKey := c.apiKey
	if model.APIKey != "" {
		apiKey = strings.TrimSpace(model.APIKey)
	}
	if req.Model == "" {
		req.Model = model.ID
	}
	if req.MaxTokens == 0 && model.MaxTokens > 0 {
		req.MaxTokens = model.MaxTokens
	}
	if req.Temperature == nil && model.Temperature != nil {
		v := *model.Temperature
		req.Temperature = &v
	}
	if req.TopP == nil && model.TopP != nil {
		v := *model.TopP
		req.TopP = &v
	}
	if req.ReasoningEffort == "" && model.ReasoningEffort != "" {
		req.ReasoningEffort = model.ReasoningEffort
	}
	req.Headers = config.MergeStringMaps(config.MergeStringMaps(c.defaultHeaders, model.Headers), req.Headers)
	req.ExtraBody = config.MergeAnyMaps(model.ExtraBody, req.ExtraBody)

	api := model.API
	if api == "" || api == config.APIAuto {
		api = config.APIChat
	}

	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			backoff := time.Duration(1<<uint(attempt-1)) * time.Second
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(backoff):
			}
		}
		var (
			res *StreamResponse
			err error
		)
		if api == config.APIResponses {
			res, err = c.streamResponses(ctx, baseURL, apiKey, req, onEvent)
		} else {
			res, err = c.streamChat(ctx, baseURL, apiKey, req, onEvent)
		}
		if err == nil {
			return res, nil
		}
		lastErr = err
		var httpErr *HTTPStatusError
		if errors.As(err, &httpErr) && httpErr.Retryable() {
			continue
		}
		return nil, err
	}
	return nil, lastErr
}

// DiscoverModels queries GET /v1/models and optionally GET /model/info (LiteLLM) to build model specs.
func (c *Client) DiscoverModels(ctx context.Context) ([]config.ModelSpec, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	var modelsResp struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := c.getJSON(ctx, c.baseURL+"/models", &modelsResp); err != nil {
		return nil, err
	}

	type modelInfoEntry struct {
		ModelName string `json:"model_name"`
		ModelInfo struct {
			MaxInputTokens  int    `json:"max_input_tokens"`
			MaxOutputTokens int    `json:"max_output_tokens"`
			MaxTokens       int    `json:"max_tokens"`
			Mode            string `json:"mode"`
		} `json:"model_info"`
	}
	infoByID := make(map[string]modelInfoEntry)

	var infoResp struct {
		Data []modelInfoEntry `json:"data"`
	}
	// Try both /model/info (LiteLLM root) and /v1/model/info (prefixed).
	infoURLs := []string{c.baseURL + "/model/info"}
	if strings.HasSuffix(c.baseURL, "/v1") {
		infoURLs = append([]string{strings.TrimSuffix(c.baseURL, "/v1") + "/model/info"}, infoURLs...)
	}
	for _, u := range infoURLs {
		if err := c.getJSON(ctx, u, &infoResp); err == nil && len(infoResp.Data) > 0 {
			for _, item := range infoResp.Data {
				if item.ModelName != "" {
					infoByID[item.ModelName] = item
				}
			}
			break
		}
	}

	out := make([]config.ModelSpec, 0, len(modelsResp.Data))
	for _, m := range modelsResp.Data {
		if m.ID == "" {
			continue
		}
		spec := config.ModelSpec{
			ID:            m.ID,
			Name:          m.ID,
			API:           config.APIChat,
			BaseURL:       c.baseURL,
			ContextWindow: 128000,
			MaxTokens:     8192,
		}
		if info, ok := infoByID[m.ID]; ok {
			if info.ModelInfo.MaxInputTokens > 0 {
				spec.ContextWindow = info.ModelInfo.MaxInputTokens
			}
			if info.ModelInfo.MaxOutputTokens > 0 {
				spec.MaxTokens = info.ModelInfo.MaxOutputTokens
			} else if info.ModelInfo.MaxTokens > 0 {
				spec.MaxTokens = info.ModelInfo.MaxTokens
			}
			if strings.EqualFold(info.ModelInfo.Mode, "responses") {
				spec.API = config.APIResponses
			}
		}
		out = append(out, spec)
	}
	return out, nil
}

func (c *Client) getJSON(ctx context.Context, endpoint string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if c.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.apiKey)
	}
	for k, v := range c.defaultHeaders {
		if k != "" && v != "" {
			req.Header.Set(k, v)
		}
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return &HTTPStatusError{StatusCode: resp.StatusCode, Endpoint: endpoint, Body: strings.TrimSpace(string(body))}
	}
	return json.NewDecoder(resp.Body).Decode(dst)
}
