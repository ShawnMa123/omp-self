package wire

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/ShawnMa123/kcode/internal/config"
	"github.com/ShawnMa123/kcode/internal/netguard"
)

func TestCustomHeadersInferenceParamsAndExtraBody(t *testing.T) {
	var gotChatHeader string
	var gotChatPayload map[string]any
	var gotRespHeader string
	var gotRespPayload map[string]any

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		switch r.URL.Path {
		case "/v1/chat/completions":
			gotChatHeader = r.Header.Get("X-Corp-App")
			_ = json.NewDecoder(r.Body).Decode(&gotChatPayload)
			fmt.Fprintf(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"ok-chat\"},\"finish_reason\":\"stop\"}]}\n\n")
			fmt.Fprintf(w, "data: [DONE]\n\n")
		case "/v1/responses":
			gotRespHeader = r.Header.Get("X-Corp-App")
			_ = json.NewDecoder(r.Body).Decode(&gotRespPayload)
			fmt.Fprintf(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"ok-resp\"}\n\n")
			fmt.Fprintf(w, "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\"}}\n\n")
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	baseURL := srv.URL + "/v1"
	client := NewClient(baseURL, "sk-test", netguard.New(baseURL), map[string]string{"X-Corp-App": "kcode-intranet"})

	temp := 0.25
	topP := 0.9
	chatModel := config.ModelSpec{
		ID:              "qwen-chat",
		API:             config.APIChat,
		MaxTokens:       4096,
		Temperature:     &temp,
		TopP:            &topP,
		ReasoningEffort: "high",
		ExtraBody:       map[string]any{"enable_thinking": true, "model": "should-not-override"},
	}
	if _, err := client.Stream(context.Background(), chatModel, StreamRequest{
		SystemPrompt: "custom sys",
		Messages:     []Message{{Role: RoleUser, Content: "hi"}},
	}, nil); err != nil {
		t.Fatalf("chat Stream failed: %v", err)
	}
	if gotChatHeader != "kcode-intranet" {
		t.Fatalf("expected X-Corp-App header on chat, got %q", gotChatHeader)
	}
	if gotChatPayload["model"] != "qwen-chat" || gotChatPayload["temperature"] != 0.25 || gotChatPayload["top_p"] != 0.9 || gotChatPayload["reasoning_effort"] != "high" || gotChatPayload["enable_thinking"] != true {
		t.Fatalf("unexpected chat payload: %+v", gotChatPayload)
	}

	respModel := config.ModelSpec{
		ID:              "corp-resp",
		API:             config.APIResponses,
		MaxTokens:       2048,
		Temperature:     &temp,
		TopP:            &topP,
		ReasoningEffort: "medium",
		ExtraBody:       map[string]any{"user": "emp-007"},
	}
	if _, err := client.Stream(context.Background(), respModel, StreamRequest{
		SystemPrompt: "custom sys",
		Messages:     []Message{{Role: RoleUser, Content: "hi"}},
	}, nil); err != nil {
		t.Fatalf("responses Stream failed: %v", err)
	}
	if gotRespHeader != "kcode-intranet" {
		t.Fatalf("expected X-Corp-App header on responses, got %q", gotRespHeader)
	}
	reasoningMap, _ := gotRespPayload["reasoning"].(map[string]any)
	if gotRespPayload["model"] != "corp-resp" || gotRespPayload["temperature"] != 0.25 || gotRespPayload["top_p"] != 0.9 || reasoningMap["effort"] != "medium" || gotRespPayload["user"] != "emp-007" {
		t.Fatalf("unexpected responses payload: %+v", gotRespPayload)
	}
}
