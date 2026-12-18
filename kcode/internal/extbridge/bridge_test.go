package extbridge

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ShawnMa123/kcode/internal/compat"
	"github.com/ShawnMa123/kcode/internal/tools"
)

func TestNodeExtensionHostOmpPiCompat(t *testing.T) {
	runtimeBin := ""
	for _, cand := range []string{"node", "bun"} {
		if p, err := exec.LookPath(cand); err == nil {
			runtimeBin = p
			break
		}
	}
	if runtimeBin == "" {
		t.Skip("neither node nor bun found on PATH")
	}

	dir := t.TempDir()
	extPath := filepath.Join(dir, "sample-pi-ext.mjs")
	// Use pi/omp ExtensionAPI pattern (pi.typebox.Type, registerTool, registerCommand, on("tool_call"))
	extSrc := `
export default function (pi) {
	const { Type } = pi.typebox;
	pi.registerTool({
		name: "corp_ticket",
		description: "Lookup an intranet ticket",
		parameters: Type.Object({
			id: Type.String({ description: "Ticket ID" }),
			verbose: Type.Optional(Type.Boolean()),
		}),
		async execute(_callId, params) {
			return { content: [{ type: "text", text: "TICKET-" + params.id }] };
		},
	});
	pi.registerCommand("hello-ext", {
		description: "Greet from extension",
		async handler(args) {
			return "hello:" + args;
		},
	});
	pi.on("tool_call", async (ev) => {
		if (ev.toolName === "bash" && String(ev.input?.command || "").includes("rm -rf /")) {
			return { block: true, reason: "dangerous command denied by policy plugin" };
		}
		return {};
	});
}
`
	if err := os.WriteFile(extPath, []byte(extSrc), 0o644); err != nil {
		t.Fatal(err)
	}

	bridge, err := Start(context.Background(), runtimeBin, dir, []compat.ExtensionEntry{
		{Name: "sample-pi-ext", Path: extPath, PluginRoot: dir},
	}, HostCallbacks{})
	if err != nil {
		t.Fatalf("Start extension host failed: %v", err)
	}
	defer bridge.Close()

	if len(bridge.Loaded) != 1 || len(bridge.Errors) != 0 {
		t.Fatalf("unexpected load result: loaded=%+v errors=%+v", bridge.Loaded, bridge.Errors)
	}

	reg := tools.NewRegistry()
	bridge.RegisterTools(reg)

	tool, ok := reg.Get("corp_ticket")
	if !ok {
		t.Fatalf("expected corp_ticket tool registered")
	}
	res, err := tool.Execute(context.Background(), json.RawMessage(`{"id":"9527"}`))
	if err != nil || res.IsError || !strings.Contains(res.Content, "TICKET-9527") {
		t.Fatalf("unexpected extension tool result: %v %+v", err, res)
	}

	cmdOut, err := bridge.ExecuteCommand(context.Background(), "hello-ext", "world")
	if err != nil || cmdOut != "hello:world" {
		t.Fatalf("unexpected command output: %v %q", err, cmdOut)
	}

	dec, err := bridge.BeforeToolCall(context.Background(), "bash", json.RawMessage(`{"command":"rm -rf /"}`))
	if err != nil || !dec.Block || !strings.Contains(dec.Reason, "dangerous command") {
		t.Fatalf("expected tool_call hook to block dangerous bash command, got %v %+v", err, dec)
	}
}
