package session

import (
	"context"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/ShawnMa123/kcode/internal/config"
	"github.com/ShawnMa123/kcode/internal/wire"
)

// EstimateTokens provides a fast dependency-free token estimate (handles ASCII & CJK).
func EstimateTokens(messages []wire.Message, systemPrompt string) int {
	total := estimateStringTokens(systemPrompt)
	for _, m := range messages {
		total += 6 // per-message framing overhead
		total += estimateStringTokens(m.Content)
		total += estimateStringTokens(m.Reasoning)
		for _, tc := range m.ToolCalls {
			total += estimateStringTokens(tc.Name) + estimateStringTokens(string(tc.Arguments)) + 8
		}
	}
	return total
}

func estimateStringTokens(s string) int {
	if s == "" {
		return 0
	}
	runes := utf8.RuneCountInString(s)
	bytes := len(s)
	if bytes > runes {
		// Non-ASCII (e.g. Chinese/CJK) averages ~1.5 runes per token.
		return (runes*2)/3 + 1
	}
	return runes/4 + 1
}

// NeedsAutoCompact reports whether estimated tokens exceed ratio * contextWindow.
func NeedsAutoCompact(messages []wire.Message, systemPrompt string, contextWindow int, ratio float64) bool {
	if contextWindow <= 0 {
		contextWindow = 128000
	}
	if ratio <= 0 || ratio >= 1 {
		ratio = 0.80
	}
	if len(messages) < 6 {
		return false
	}
	return float64(EstimateTokens(messages, systemPrompt)) >= float64(contextWindow)*ratio
}

// CompactResult holds the generated summary and retained recent messages.
type CompactResult struct {
	Summary      string
	KeptMessages []wire.Message
	DroppedCount int
}

// Compact summarizes older messages via the gateway model while preserving the most recent turns.
func Compact(
	ctx context.Context,
	client *wire.Client,
	model config.ModelSpec,
	messages []wire.Message,
	customInstruction string,
) (*CompactResult, error) {
	if len(messages) < 2 {
		return nil, fmt.Errorf("not enough conversation history to compact (%d messages)", len(messages))
	}

	splitIdx := findSafeSplitIndex(messages, 4)
	if splitIdx <= 0 {
		splitIdx = len(messages) / 2
	}
	older := messages[:splitIdx]
	kept := messages[splitIdx:]

	var transcript strings.Builder
	for _, m := range older {
		content := m.Content
		if len(content) > 4000 {
			content = content[:4000] + "\n...[truncated]"
		}
		fmt.Fprintf(&transcript, "[%s]: %s\n", m.Role, content)
		for _, tc := range m.ToolCalls {
			args := string(tc.Arguments)
			if len(args) > 500 {
				args = args[:500] + "..."
			}
			fmt.Fprintf(&transcript, "  -> tool_call %s(%s)\n", tc.Name, args)
		}
	}

	sysPrompt := "You are a precise technical summarizer. Compress the conversation history into a concise handoff summary for continuing a coding task. Preserve: (1) user's goal & constraints, (2) files read/modified and key paths, (3) decisions made and bugs discovered, (4) current status and exact next steps. Output clean Markdown bullets."
	userPrompt := "Summarize this earlier conversation segment:\n\n" + transcript.String()
	if strings.TrimSpace(customInstruction) != "" {
		userPrompt += "\nAdditional focus requested by user: " + strings.TrimSpace(customInstruction)
	}

	resp, err := client.Stream(ctx, model, wire.StreamRequest{
		Model:        model.ID,
		SystemPrompt: sysPrompt,
		Messages:     []wire.Message{{Role: wire.RoleUser, Content: userPrompt}},
		MaxTokens:    2048,
	}, nil)
	if err != nil {
		return nil, err
	}

	return &CompactResult{
		Summary:      strings.TrimSpace(resp.Message.Content),
		KeptMessages: kept,
		DroppedCount: len(older),
	}, nil
}

// findSafeSplitIndex keeps roughly keepLast messages while ensuring we don't split in the middle of a tool-call/result pair.
func findSafeSplitIndex(messages []wire.Message, keepLast int) int {
	if len(messages) <= keepLast {
		return 0
	}
	idx := len(messages) - keepLast
	// Advance/rewind so kept[0] is never a dangling RoleTool message.
	for idx > 0 && messages[idx].Role == wire.RoleTool {
		idx--
	}
	return idx
}
