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

type responsesTool struct {
	Type        string         `json:"type"`
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Parameters  map[string]any `json:"parameters,omitempty"`
}

type responsesEnvelope struct {
	Type        string          `json:"type"`
	Delta       string          `json:"delta"`
	Text        string          `json:"text"`
	ItemID      string          `json:"item_id"`
	OutputIndex int             `json:"output_index"`
	Item        json.RawMessage `json:"item"`
	Response    json.RawMessage `json:"response"`
}

type responsesItem struct {
	Type      string `json:"type"`
	ID        string `json:"id"`
	CallID    string `json:"call_id"`
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
	Content   []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
}

type responsesCompleted struct {
	Status string `json:"status"`
	Usage  *struct {
		InputTokens         int `json:"input_tokens"`
		OutputTokens        int `json:"output_tokens"`
		TotalTokens         int `json:"total_tokens"`
		InputTokensDetails  *struct{ CachedTokens int `json:"cached_tokens"` } `json:"input_tokens_details"`
		OutputTokensDetails *struct{ ReasoningTokens int `json:"reasoning_tokens"` } `json:"output_tokens_details"`
	} `json:"usage"`
}

func (c *Client) streamResponses(ctx context.Context, baseURL, apiKey string, req StreamRequest, onEvent func(StreamEvent)) (*StreamResponse, error) {
	input := make([]any, 0, len(req.Messages))
	for _, m := range req.Messages {
		switch m.Role {
		case RoleUser:
			input = append(input, map[string]any{
				"role":    "user",
				"content": m.Content,
			})
		case RoleAssistant:
			if m.Content != "" {
				input = append(input, map[string]any{
					"role":    "assistant",
					"content": m.Content,
				})
			}
			for _, tc := range m.ToolCalls {
				args := strings.TrimSpace(string(tc.Arguments))
				if args == "" {
					args = "{}"
				}
				input = append(input, map[string]any{
					"type":      "function_call",
					"call_id":   tc.ID,
					"name":      tc.Name,
					"arguments": args,
				})
			}
		case RoleTool:
			input = append(input, map[string]any{
				"type":    "function_call_output",
				"call_id": m.ToolCallID,
				"output":  m.Content,
			})
		}
	}

	var rTools []responsesTool
	for _, t := range req.Tools {
		params := t.Parameters
		if params == nil {
			params = map[string]any{"type": "object", "properties": map[string]any{}}
		}
		rTools = append(rTools, responsesTool{
			Type:        "function",
			Name:        t.Name,
			Description: t.Description,
			Parameters:  params,
		})
	}

	payload := map[string]any{
		"model":  req.Model,
		"input":  input,
		"stream": true,
	}
	if strings.TrimSpace(req.SystemPrompt) != "" {
		payload["instructions"] = req.SystemPrompt
	}
	if len(rTools) > 0 {
		payload["tools"] = rTools
	}
	if req.MaxTokens > 0 {
		payload["max_output_tokens"] = req.MaxTokens
	}
	if req.Temperature != nil {
		payload["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		payload["top_p"] = *req.TopP
	}
	if req.ReasoningEffort != "" && req.ReasoningEffort != "off" {
		payload["reasoning"] = map[string]any{"effort": req.ReasoningEffort}
	}
	for k, v := range req.ExtraBody {
		if k == "model" || k == "input" || k == "stream" {
			continue
		}
		payload[k] = v
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}

	endpoint := strings.TrimRight(baseURL, "/") + "/responses"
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

	type accCall struct {
		order  int
		callID string
		name   string
		args   strings.Builder
		final  string
	}
	callsByItemID := make(map[string]*accCall)
	var textBuf strings.Builder
	var reasoningBuf strings.Builder
	var usage Usage
	var finishReason string

	err = ReadSSE(resp.Body, func(ev SSEEvent) error {
		if strings.TrimSpace(ev.Data) == "[DONE]" {
			return nil
		}
		var env responsesEnvelope
		if err := json.Unmarshal([]byte(ev.Data), &env); err != nil {
			return nil
		}
		evType := env.Type
		if evType == "" {
			evType = ev.Event
		}
		switch evType {
		case "response.output_text.delta":
			if env.Delta != "" {
				textBuf.WriteString(env.Delta)
				if onEvent != nil {
					onEvent(StreamEvent{Type: EventTextDelta, Text: env.Delta})
				}
			}
		case "response.reasoning_summary_text.delta", "response.reasoning.delta":
			if env.Delta != "" {
				reasoningBuf.WriteString(env.Delta)
				if onEvent != nil {
					onEvent(StreamEvent{Type: EventReasoningDelta, Text: env.Delta})
				}
			}
		case "response.output_item.added":
			var item responsesItem
			if json.Unmarshal(env.Item, &item) == nil && item.Type == "function_call" {
				key := item.ID
				if key == "" {
					key = fmt.Sprintf("idx_%d", env.OutputIndex)
				}
				cid := item.CallID
				if cid == "" {
					cid = key
				}
				callsByItemID[key] = &accCall{
					order:  env.OutputIndex,
					callID: cid,
					name:   item.Name,
				}
				if onEvent != nil && item.Name != "" {
					onEvent(StreamEvent{Type: EventToolCallStart, ToolCallID: cid, ToolName: item.Name})
				}
			}
		case "response.function_call_arguments.delta":
			key := env.ItemID
			if key == "" {
				key = fmt.Sprintf("idx_%d", env.OutputIndex)
			}
			acc, ok := callsByItemID[key]
			if !ok {
				acc = &accCall{order: env.OutputIndex, callID: key}
				callsByItemID[key] = acc
			}
			if env.Delta != "" {
				acc.args.WriteString(env.Delta)
				if onEvent != nil {
					onEvent(StreamEvent{Type: EventToolCallDelta, ToolCallID: acc.callID, ToolName: acc.name, Text: env.Delta})
				}
			}
		case "response.output_item.done":
			var item responsesItem
			if json.Unmarshal(env.Item, &item) == nil {
				if item.Type == "function_call" {
					key := item.ID
					if key == "" {
						key = fmt.Sprintf("idx_%d", env.OutputIndex)
					}
					acc, ok := callsByItemID[key]
					if !ok {
						acc = &accCall{order: env.OutputIndex}
						callsByItemID[key] = acc
					}
					if item.CallID != "" {
						acc.callID = item.CallID
					}
					if item.Name != "" {
						acc.name = item.Name
					}
					if item.Arguments != "" {
						acc.final = item.Arguments
					}
				} else if item.Type == "message" && textBuf.Len() == 0 {
					for _, part := range item.Content {
						if part.Text != "" {
							textBuf.WriteString(part.Text)
						}
					}
				}
			}
		case "response.completed":
			var comp responsesCompleted
			if json.Unmarshal(env.Response, &comp) == nil {
				finishReason = comp.Status
				if comp.Usage != nil {
					usage.InputTokens = comp.Usage.InputTokens
					usage.OutputTokens = comp.Usage.OutputTokens
					usage.TotalTokens = comp.Usage.TotalTokens
					if comp.Usage.InputTokensDetails != nil {
						usage.CacheReadTokens = comp.Usage.InputTokensDetails.CachedTokens
					}
					if comp.Usage.OutputTokensDetails != nil {
						usage.ReasoningTokens = comp.Usage.OutputTokensDetails.ReasoningTokens
					}
					if onEvent != nil {
						u := usage
						onEvent(StreamEvent{Type: EventUsage, Usage: &u})
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	list := make([]*accCall, 0, len(callsByItemID))
	for _, acc := range callsByItemID {
		list = append(list, acc)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].order < list[j].order })

	calls := make([]ToolCall, 0, len(list))
	for i, acc := range list {
		cid := acc.callID
		if cid == "" {
			cid = fmt.Sprintf("call_%d", i+1)
		}
		raw := strings.TrimSpace(acc.final)
		if raw == "" {
			raw = strings.TrimSpace(acc.args.String())
		}
		if raw == "" {
			raw = "{}"
		}
		calls = append(calls, ToolCall{
			ID:        cid,
			Name:      acc.name,
			Arguments: json.RawMessage(raw),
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
