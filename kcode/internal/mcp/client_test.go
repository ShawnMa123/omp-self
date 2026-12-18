package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/ShawnMa123/kcode/internal/compat"
	"github.com/ShawnMa123/kcode/internal/tools"
)

// TestHelperMCPServer acts as a zero-dependency stdio MCP mock server when invoked by TestMCPClientStdio.
func TestHelperMCPServer(t *testing.T) {
	if os.Getenv("KCODE_TEST_MCP_HELPER") != "1" {
		return
	}
	sc := bufio.NewScanner(os.Stdin)
	for sc.Scan() {
		var req struct {
			ID     *int64          `json:"id"`
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
		}
		if json.Unmarshal(sc.Bytes(), &req) != nil || req.ID == nil {
			continue
		}
		var result any
		switch req.Method {
		case "initialize":
			result = map[string]any{"protocolVersion": "2024-11-05", "capabilities": map[string]any{}}
		case "tools/list":
			result = map[string]any{
				"tools": []map[string]any{{
					"name":        "ping",
					"description": "Echo input text",
					"inputSchema": map[string]any{"type": "object", "properties": map[string]any{"msg": map[string]any{"type": "string"}}},
				}},
			}
		case "tools/call":
			var p struct {
				Arguments struct {
					Msg string `json:"msg"`
				} `json:"arguments"`
			}
			_ = json.Unmarshal(req.Params, &p)
			result = map[string]any{
				"content": []map[string]any{{"type": "text", "text": "pong:" + p.Arguments.Msg}},
			}
		}
		b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": *req.ID, "result": result})
		fmt.Println(string(b))
	}
	os.Exit(0)
}

func TestMCPClientStdio(t *testing.T) {
	cfg := compat.MCPServerConfig{
		Name:    "mock",
		Command: os.Args[0],
		Args:    []string{"-test.run=TestHelperMCPServer"},
		Env:     map[string]string{"KCODE_TEST_MCP_HELPER": "1"},
	}
	client, err := Connect(context.Background(), cfg, t.TempDir())
	if err != nil {
		t.Fatalf("Connect failed: %v", err)
	}
	defer client.Close()

	reg := tools.NewRegistry()
	client.RegisterTools(reg)

	tool, ok := reg.Get("mcp__mock_ping")
	if !ok {
		t.Fatalf("expected mcp__mock_ping tool, active=%v", reg.ActiveNames())
	}
	res, err := tool.Execute(context.Background(), json.RawMessage(`{"msg":"intranet"}`))
	if err != nil || res.IsError || !strings.Contains(res.Content, "pong:intranet") {
		t.Fatalf("unexpected MCP call result: %v %+v", err, res)
	}
}
