package wire

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"
)

type chatStreamOpts struct {
	IncludeUsage bool `json:"include_usage"`
}

type chatWireMessage struct {
	Role       string             `json:"role"`
	Content    any                `json:"content,omitempty"`
	ToolCalls  []chatWireToolCall `json:"tool_calls,omitempty"`
	ToolCallID string             `json:"tool_call_id,omitempty"`
	Name       string             `json:"name,omitempty"`
}

type chatWireTool struct {
	Type     string           `json:"type"`
	Function chatWireFunction `json:"function"`
}

type chatWireFunction struct {
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Parameters  map[string]any `json:"parameters,omitempty"`
}

type chatWireToolCall struct {
	Index    *int                 `json:"index,omitempty"`
	ID       string               `json:"id,omitempty"`
	Type     string               `json:"type,omitempty"`
	Function chatWireFunctionCall `json:"function"`
}

type chatWireFunctionCall struct {
	Name      string `json:"name,omitempty"`
	Arguments string `json:"arguments,omitempty"`
}

type chatChunk struct {
	Choices []struct {
		Index int `json:"index"`
		Delta struct {
			Role             string             `json:"role"`
			Content          string             `json:"content"`
			ReasoningContent string             `json:"reasoning_content"`
			Reasoning        string             `json:"reasoning"`
			ToolCalls        []chatWireToolCall `json:"tool_calls"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Usage *struct {
		PromptTokens            int `json:"prompt_tokens"`
		CompletionTokens        int `json:"completion_tokens"`
		TotalTokens             int `json:"total_tokens"`
		PromptTokensDetails     *struct{ CachedTokens int `json:"cached_tokens"` } `json:"prompt_tokens_details"`
		CompletionTokensDetails *struct{ ReasoningTokens int `json:"reasoning_tokens"` } `json:"completion_tokens_details"`
	} `json:"usage"`
}

func (c *Client) streamChat(ctx context.Context, baseURL, apiKey string, req StreamRequest, onEvent func(StreamEvent)) (*StreamResponse, error) {
	wireMsgs := make([]chatWireMessage, 0, len(req.Messages)+1)
	if strings.TrimSpace(req.SystemPrompt) != "" {
		wireMsgs = append(wireMsgs, chatWireMessage{
			Role:    "system",
			Content: req.SystemPrompt,
		})
	}
	for _, m := range req.Messages {
		wm := chatWireMessage{Role: string(m.Role)}
		switch m.Role {
		case RoleTool:
			wm.ToolCallID = m.ToolCallID
			wm.Name = m.ToolName
			wm.Content = m.Content
		case RoleAssistant:
			if m.Content != "" || len(m.ToolCalls) == 0 {
				wm.Content = m.Content
			}
			for _, tc := range m.ToolCalls {
				args := strings.TrimSpace(string(tc.Arguments))
				if args == "" {
					args = "{}"
				}
				wm.ToolCalls = append(wm.ToolCalls, chatWireToolCall{
					ID:   tc.ID,
					Type: "function",
					Function: chatWireFunctionCall{
						Name:      tc.Name,
						Arguments: args,
					},
				})
			}
		default:
			wm.Content = m.Content
		}
		wireMsgs = append(wireMsgs, wm)
	}

	var wireTools []chatWireTool
	for _, t := range req.Tools {
		params := t.Parameters
		if params == nil {
			params = map[string]any{"type": "object", "properties": map[string]any{}}
		}
		wireTools = append(wireTools, chatWireTool{
			Type: "function",
			Function: chatWireFunction{
				Name:        t.Name,
				Description: t.Description,
				Parameters:  params,
			},
		})
	}

	payload := map[string]any{
		"model":          req.Model,
		"messages":       wireMsgs,
		"stream":         true,
		"stream_options": &chatStreamOpts{IncludeUsage: true},
	}
	if len(wireTools) > 0 {
		payload["tools"] = wireTools
	}
	if req.MaxTokens > 0 {
		payload["max_tokens"] = req.MaxTokens
	}
	if req.Temperature != nil {
		payload["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		payload["top_p"] = *req.TopP
	}
	if req.ReasoningEffort != "" && req.ReasoningEffort != "off" {
		payload["reasoning_effort"] = req.ReasoningEffort
	}
	for k, v := range req.ExtraBody {
		if k == "model" || k == "messages" || k == "stream" {
			continue
		}
		payload[k] = v
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}

	endpoint := strings.TrimRight(baseURL, "/") + "/chat/completions"
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream")
	if apiKey != "" {
		httpReq.Header.Set("Authorization", "Bearer "+apiKey)
	}
	for k, v := range req.Headers {
		if k != "" && v != "" {
			httpReq.Header.Set(k, v)
		}
	}

	resp, err := c.httpClient.Do(httpReq)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
		return nil, &HTTPStatusError{
			StatusCode: resp.StatusCode,
			Endpoint:   endpoint,
			Body:       strings.TrimSpace(string(errBody)),
		}
	}

	type accToolCall struct {
		id   string
		name string
		args strings.Builder
	}
	toolAcc := make(map[int]*accToolCall)
	var textBuf strings.Builder
	var reasoningBuf strings.Builder
	var usage Usage
	var finishReason string

	err = ReadSSE(resp.Body, func(ev SSEEvent) error {
		if strings.TrimSpace(ev.Data) == "[DONE]" {
			return nil
		}
		var chunk chatChunk
		if err := json.Unmarshal([]byte(ev.Data), &chunk); err != nil {
			return nil // ignore non-JSON gateway keepalive comments
		}
		if chunk.Usage != nil {
			usage.InputTokens = chunk.Usage.PromptTokens
			usage.OutputTokens = chunk.Usage.CompletionTokens
			usage.TotalTokens = chunk.Usage.TotalTokens
			if chunk.Usage.PromptTokensDetails != nil {
				usage.CacheReadTokens = chunk.Usage.PromptTokensDetails.CachedTokens
			}
			if chunk.Usage.CompletionTokensDetails != nil {
				usage.ReasoningTokens = chunk.Usage.CompletionTokensDetails.ReasoningTokens
			}
			if onEvent != nil {
				u := usage
				onEvent(StreamEvent{Type: EventUsage, Usage: &u})
			}
		}
		for _, ch := range chunk.Choices {
			if ch.FinishReason != "" {
				finishReason = ch.FinishReason
			}
			rDelta := ch.Delta.ReasoningContent
			if rDelta == "" {
				rDelta = ch.Delta.Reasoning
			}
			if rDelta != "" {
				reasoningBuf.WriteString(rDelta)
				if onEvent != nil {
					onEvent(StreamEvent{Type: EventReasoningDelta, Text: rDelta})
				}
			}
			if ch.Delta.Content != "" {
				textBuf.WriteString(ch.Delta.Content)
				if onEvent != nil {
					onEvent(StreamEvent{Type: EventTextDelta, Text: ch.Delta.Content})
				}
			}
			for i, tc := range ch.Delta.ToolCalls {
				idx := i
				if tc.Index != nil {
					idx = *tc.Index
				}
				acc, ok := toolAcc[idx]
				if !ok {
					acc = &accToolCall{}
					toolAcc[idx] = acc
				}
				if tc.ID != "" {
					acc.id = tc.ID
				}
				if tc.Function.Name != "" {
					wasEmpty := acc.name == ""
					acc.name += tc.Function.Name
					if wasEmpty && onEvent != nil {
						onEvent(StreamEvent{Type: EventToolCallStart, ToolCallID: acc.id, ToolName: acc.name})
					}
				}
				if tc.Function.Arguments != "" {
					acc.args.WriteString(tc.Function.Arguments)
					if onEvent != nil {
						onEvent(StreamEvent{Type: EventToolCallDelta, ToolCallID: acc.id, ToolName: acc.name, Text: tc.Function.Arguments})
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	indices := make([]int, 0, len(toolAcc))
	for idx := range toolAcc {
		indices = append(indices, idx)
	}
	sort.Ints(indices)

	calls := make([]ToolCall, 0, len(indices))
	for i, idx := range indices {
		acc := toolAcc[idx]
		id := acc.id
		if id == "" {
			id = fmt.Sprintf("call_%d", i+1)
		}
		rawArgs := strings.TrimSpace(acc.args.String())
		if rawArgs == "" {
			rawArgs = "{}"
		}
		calls = append(calls, ToolCall{
			ID:        id,
			Name:      acc.name,
			Arguments: json.RawMessage(rawArgs),
		})
	}

	if onEvent != nil {
		onEvent(StreamEvent{Type: EventDone})
	}

	return &StreamResponse{
		Message: Message{
			Role:      RoleAssistant,
			Content:   textBuf.String(),
			Reasoning: reasoningBuf.String(),
			ToolCalls: calls,
			Timestamp: time.Now().UTC(),
		},
		Usage:        usage,
		FinishReason: finishReason,
	}, nil
}
