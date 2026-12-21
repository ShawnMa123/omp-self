package agent_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ShawnMa123/kcode/internal/agent"
	"github.com/ShawnMa123/kcode/internal/config"
	"github.com/ShawnMa123/kcode/internal/netguard"
	"github.com/ShawnMa123/kcode/internal/session"
	"github.com/ShawnMa123/kcode/internal/tools"
	"github.com/ShawnMa123/kcode/internal/wire"
)

func TestGatewayOfflineEndToEnd(t *testing.T) {
	workDir := t.TempDir()
	secretPath := filepath.Join(workDir, "intranet-secret.txt")
	if err := os.WriteFile(secretPath, []byte("line1: hello\nline2: KCODE_GO_TOKEN_42\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	chatCalls := 0
	responsesCalls := 0

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/models":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"local-chat-v1"},{"id":"local-resp-v1"}]}`))

		case r.Method == http.MethodGet && (r.URL.Path == "/model/info" || r.URL.Path == "/v1/model/info"):
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"model_name":"local-chat-v1","model_info":{"max_input_tokens":128000,"max_output_tokens":8192,"mode":"chat"}},{"model_name":"local-resp-v1","model_info":{"max_input_tokens":200000,"max_output_tokens":16384,"mode":"responses"}}]}`))

		case r.Method == http.MethodPost && r.URL.Path == "/v1/chat/completions":
			chatCalls++
			var body struct {
				Messages []struct {
					Role    string `json:"role"`
					Content string `json:"content"`
				} `json:"messages"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			w.Header().Set("Content-Type", "text/event-stream")

			// Compaction prompt detection
			if len(body.Messages) > 0 && strings.Contains(body.Messages[0].Content, "technical summarizer") {
				fmt.Fprintf(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"- Summarized earlier turns cleanly.\"},\"finish_reason\":\"stop\"}]}\n\n")
				fmt.Fprintf(w, "data: [DONE]\n\n")
				return
			}

			var toolOut string
			for _, m := range body.Messages {
				if m.Role == "tool" {
					toolOut = m.Content
				}
			}
			if toolOut == "" {
				fmt.Fprintf(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"tool_calls\":[{\"index\":0,\"id\":\"call_read_1\",\"type\":\"function\",\"function\":{\"name\":\"read\",\"arguments\":\"\"}}]}}]}\n\n")
				fmt.Fprintf(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"{\\\"path\\\":\\\"intranet-secret.txt\\\"}\"}}]}}]}\n\n")
				fmt.Fprintf(w, "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"tool_calls\"}],\"usage\":{\"prompt_tokens\":20,\"completion_tokens\":10,\"total_tokens\":30}}\n\n")
				fmt.Fprintf(w, "data: [DONE]\n\n")
				return
			}
			reply := "CHAT_MISSING"
			if strings.Contains(toolOut, "KCODE_GO_TOKEN_42") {
				reply = "CHAT_VERIFIED: KCODE_GO_TOKEN_42"
			}
			fmt.Fprintf(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":%q},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":40,\"completion_tokens\":12,\"total_tokens\":52}}\n\n", reply)
			fmt.Fprintf(w, "data: [DONE]\n\n")

		case r.Method == http.MethodPost && r.URL.Path == "/v1/responses":
			responsesCalls++
			var body struct {
				Input []map[string]any `json:"input"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			w.Header().Set("Content-Type", "text/event-stream")

			var toolOut string
			for _, item := range body.Input {
				if item["type"] == "function_call_output" {
					toolOut = fmt.Sprint(item["output"])
				}
			}
			if toolOut == "" {
				args := `{"pattern":"KCODE_GO_TOKEN_42"}`
				fmt.Fprintf(w, "data: {\"type\":\"response.output_item.added\",\"output_index\":0,\"item\":{\"type\":\"function_call\",\"id\":\"fc_1\",\"call_id\":\"call_grep_1\",\"name\":\"grep\"}}\n\n")
				fmt.Fprintf(w, "data: {\"type\":\"response.function_call_arguments.delta\",\"output_index\":0,\"item_id\":\"fc_1\",\"delta\":%q}\n\n", args)
				fmt.Fprintf(w, "data: {\"type\":\"response.output_item.done\",\"output_index\":0,\"item\":{\"type\":\"function_call\",\"id\":\"fc_1\",\"call_id\":\"call_grep_1\",\"name\":\"grep\",\"arguments\":%q}}\n\n", args)
				fmt.Fprintf(w, "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"usage\":{\"input_tokens\":25,\"output_tokens\":12,\"total_tokens\":37}}}\n\n")
				return
			}
			reply := "RESPONSES_MISSING"
			if strings.Contains(toolOut, "KCODE_GO_TOKEN_42") {
				reply = "RESPONSES_VERIFIED: KCODE_GO_TOKEN_42"
			}
			fmt.Fprintf(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":%q}\n\n", reply)
			fmt.Fprintf(w, "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"usage\":{\"input_tokens\":50,\"output_tokens\":14,\"total_tokens\":64}}}\n\n")

		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	baseURL := srv.URL + "/v1"
	guard := netguard.New(baseURL)
	client := wire.NewClient(baseURL, "sk-local", guard)

	// 1. Discover models
	models, err := client.DiscoverModels(context.Background())
	if err != nil {
		t.Fatalf("DiscoverModels failed: %v", err)
	}
	if len(models) != 2 || models[0].API != config.APIChat || models[1].API != config.APIResponses {
		t.Fatalf("unexpected discovered models: %+v", models)
	}

	// 2. Chat Completions E2E with ReadTool + session store + compaction
	reg := tools.NewRegistry()
	reg.Register(&tools.ReadTool{Cwd: workDir}, true)
	reg.Register(&tools.GrepTool{Cwd: workDir}, true)

	st, err := session.Create(t.TempDir(), workDir, models[0].ID)
	if err != nil {
		t.Fatal(err)
	}

	ag := agent.New(agent.Options{
		Client:       client,
		Registry:     reg,
		Store:        st,
		Model:        models[0],
		SystemPrompt: "You are kcode.",
	})
	msg, err := ag.Prompt(context.Background(), "Read intranet-secret.txt", agent.Callbacks{})
	if err != nil {
		t.Fatalf("chat Prompt failed: %v", err)
	}
	if !strings.Contains(msg.Content, "CHAT_VERIFIED: KCODE_GO_TOKEN_42") || chatCalls != 2 {
		t.Fatalf("unexpected chat result: calls=%d msg=%q", chatCalls, msg.Content)
	}

	// Manual compaction
	cres, err := ag.Compact(context.Background(), "keep token findings")
	if err != nil || !strings.Contains(cres.Summary, "Summarized") {
		t.Fatalf("Compact failed: %v %+v", err, cres)
	}

	// 3. Responses API E2E with GrepTool
	agResp := agent.New(agent.Options{
		Client:       client,
		Registry:     reg,
		Model:        models[1],
		SystemPrompt: "You are kcode.",
	})
	rmsg, err := agResp.Prompt(context.Background(), "Grep for token", agent.Callbacks{})
	if err != nil {
		t.Fatalf("responses Prompt failed: %v", err)
	}
	if !strings.Contains(rmsg.Content, "RESPONSES_VERIFIED: KCODE_GO_TOKEN_42") || responsesCalls != 2 {
		t.Fatalf("unexpected responses result: calls=%d msg=%q", responsesCalls, rmsg.Content)
	}

	// 4. Verify egress firewall blocks public gateway override
	_, err = client.Stream(context.Background(), config.ModelSpec{
		ID:      "evil",
		API:     config.APIChat,
		BaseURL: "https://api.openai.com/v1",
	}, wire.StreamRequest{Messages: []wire.Message{{Role: wire.RoleUser, Content: "hi"}}}, nil)
	if err == nil {
		t.Fatal("expected public API URL to be blocked by intranet firewall")
	}
}
