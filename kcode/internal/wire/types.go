package wire

import (
	"encoding/json"
	"time"
)

// Role identifies a conversation participant.
type Role string

const (
	RoleSystem    Role = "system"
	RoleUser      Role = "user"
	RoleAssistant Role = "assistant"
	RoleTool      Role = "tool"
)

// ToolCall represents a single model-initiated tool invocation.
type ToolCall struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"`
}

// Message is the canonical internal representation exchanged with the wire layer and stored in sessions.
type Message struct {
	Role       Role       `json:"role"`
	Content    string     `json:"content,omitempty"`
	Reasoning  string     `json:"reasoning,omitempty"`
	ToolCalls  []ToolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
	ToolName   string     `json:"tool_name,omitempty"`
	IsError    bool       `json:"is_error,omitempty"`
	Timestamp  time.Time  `json:"timestamp,omitempty"`
}

// ToolDefinition is the JSON Schema definition advertised to the LLM.
type ToolDefinition struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Parameters  map[string]any `json:"parameters"`
}

// Usage tracks token consumption for a completion turn.
type Usage struct {
	InputTokens     int `json:"input_tokens"`
	OutputTokens    int `json:"output_tokens"`
	ReasoningTokens int `json:"reasoning_tokens,omitempty"`
	CacheReadTokens int `json:"cache_read_tokens,omitempty"`
	TotalTokens     int `json:"total_tokens"`
}

// StreamEventType classifies incremental streaming events.
type StreamEventType string

const (
	EventTextDelta      StreamEventType = "text_delta"
	EventReasoningDelta StreamEventType = "reasoning_delta"
	EventToolCallStart  StreamEventType = "tool_call_start"
	EventToolCallDelta  StreamEventType = "tool_call_delta"
	EventUsage          StreamEventType = "usage"
	EventDone           StreamEventType = "done"
)

// StreamEvent carries incremental output from a model response.
type StreamEvent struct {
	Type       StreamEventType
	Text       string
	ToolCallID string
	ToolName   string
	Usage      *Usage
}

// StreamRequest is the provider-agnostic completion request.
type StreamRequest struct {
	Model           string
	SystemPrompt    string
	Messages        []Message
	Tools           []ToolDefinition
	MaxTokens       int
	Temperature     *float64
	TopP            *float64
	ReasoningEffort string
	Headers         map[string]string
	ExtraBody       map[string]any
}

// StreamResponse is the assembled assistant message and usage at stream end.
type StreamResponse struct {
	Message      Message
	Usage        Usage
	FinishReason string
}
