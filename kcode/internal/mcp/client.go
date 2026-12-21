package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/ShawnMa123/kcode/internal/compat"
	"github.com/ShawnMa123/kcode/internal/tools"
)

type rpcRequest struct {
	JSONRPC string `json:"jsonrpc"`
	ID      int64  `json:"id,omitempty"`
	Method  string `json:"method"`
	Params  any    `json:"params,omitempty"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      *int64          `json:"id,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

// ToolMeta describes one tool exported by an MCP server.
type ToolMeta struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

// Client manages a single stdio MCP server process.
type Client struct {
	name    string
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	writeMu sync.Mutex
	nextID  atomic.Int64
	pending sync.Map // int64 -> chan rpcResponse
	closed  chan struct{}
	tools   []ToolMeta
}

// Connect starts an MCP server over stdio, performs initialize handshake, and lists its tools.
func Connect(ctx context.Context, cfg compat.MCPServerConfig, defaultCwd string) (*Client, error) {
	cmd := exec.Command(cfg.Command, cfg.Args...)
	if cfg.Cwd != "" {
		cmd.Dir = cfg.Cwd
	} else {
		cmd.Dir = defaultCwd
	}
	if len(cfg.Env) > 0 {
		env := os.Environ()
		for k, v := range cfg.Env {
			env = append(env, k+"="+v)
		}
		cmd.Env = env
	}

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	cmd.Stderr = io.Discard

	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start mcp %s: %w", cfg.Name, err)
	}

	c := &Client{
		name:   cfg.Name,
		cmd:    cmd,
		stdin:  stdin,
		closed: make(chan struct{}),
	}
	go c.readLoop(stdout)

	initCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	_, err = c.call(initCtx, "initialize", map[string]any{
		"protocolVersion": "2024-11-05",
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]any{"name": "kcode", "version": "0.1.0"},
	})
	if err != nil {
		_ = c.Close()
		return nil, fmt.Errorf("mcp %s initialize: %w", cfg.Name, err)
	}
	_ = c.notify("notifications/initialized", map[string]any{})

	rawTools, err := c.call(initCtx, "tools/list", map[string]any{})
	if err != nil {
		_ = c.Close()
		return nil, fmt.Errorf("mcp %s tools/list: %w", cfg.Name, err)
	}
	var listRes struct {
		Tools []ToolMeta `json:"tools"`
	}
	if err := json.Unmarshal(rawTools, &listRes); err != nil {
		_ = c.Close()
		return nil, err
	}
	c.tools = listRes.Tools
	return c, nil
}

func (c *Client) Name() string      { return c.name }
func (c *Client) Tools() []ToolMeta { return c.tools }

// Close terminates the MCP server subprocess.
func (c *Client) Close() error {
	_ = c.stdin.Close()
	if c.cmd != nil && c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
		_, _ = c.cmd.Process.Wait()
	}
	return nil
}

// CallTool invokes a named MCP tool and flattens returned content blocks into text.
func (c *Client) CallTool(ctx context.Context, toolName string, rawArgs json.RawMessage) (tools.Result, error) {
	var args any = map[string]any{}
	if len(rawArgs) > 0 {
		_ = json.Unmarshal(rawArgs, &args)
	}
	raw, err := c.call(ctx, "tools/call", map[string]any{
		"name":      toolName,
		"arguments": args,
	})
	if err != nil {
		return tools.Result{Content: err.Error(), IsError: true}, nil
	}
	var res struct {
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
		IsError bool `json:"isError"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return tools.Result{Content: string(raw)}, nil
	}
	var parts []string
	for _, b := range res.Content {
		if b.Text != "" {
			parts = append(parts, b.Text)
		}
	}
	text := strings.Join(parts, "\n")
	if text == "" {
		text = string(raw)
	}
	text, _ = tools.TruncateOutput(text, 40*1024)
	return tools.Result{
		Content: text,
		Summary: fmt.Sprintf("mcp:%s/%s", c.name, toolName),
		IsError: res.IsError,
	}, nil
}

// RegisterTools mounts all discovered MCP tools as mcp__<server>_<tool> in reg.
func (c *Client) RegisterTools(reg *tools.Registry) {
	for _, tm := range c.tools {
		reg.Register(&mcpToolAdapter{client: c, meta: tm}, false)
	}
}

type mcpToolAdapter struct {
	client *Client
	meta   ToolMeta
}

func (a *mcpToolAdapter) Name() string {
	return "mcp__" + sanitizeName(a.client.name) + "_" + sanitizeName(a.meta.Name)
}
func (a *mcpToolAdapter) Description() string { return a.meta.Description }
func (a *mcpToolAdapter) ReadOnly() bool      { return false }
func (a *mcpToolAdapter) Parameters() map[string]any {
	if a.meta.InputSchema != nil {
		return a.meta.InputSchema
	}
	return map[string]any{"type": "object", "properties": map[string]any{}}
}
func (a *mcpToolAdapter) Execute(ctx context.Context, rawArgs json.RawMessage) (tools.Result, error) {
	return a.client.CallTool(ctx, a.meta.Name, rawArgs)
}

func sanitizeName(s string) string {
	var sb strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
			sb.WriteRune(r)
		} else {
			sb.WriteByte('_')
		}
	}
	return sb.String()
}

func (c *Client) readLoop(r io.Reader) {
	defer close(c.closed)
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var resp rpcResponse
		if err := json.Unmarshal([]byte(line), &resp); err != nil {
			continue
		}
		if resp.ID != nil {
			if chAny, ok := c.pending.LoadAndDelete(*resp.ID); ok {
				ch := chAny.(chan rpcResponse)
				ch <- resp
				close(ch)
			}
		}
	}
}

func (c *Client) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	id := c.nextID.Add(1)
	ch := make(chan rpcResponse, 1)
	c.pending.Store(id, ch)
	defer c.pending.Delete(id)

	if err := c.writeJSON(rpcRequest{JSONRPC: "2.0", ID: id, Method: method, Params: params}); err != nil {
		return nil, err
	}

	select {
	case resp, ok := <-ch:
		if !ok {
			return nil, fmt.Errorf("mcp %s closed before responding to %s", c.name, method)
		}
		if resp.Error != nil {
			return nil, fmt.Errorf("mcp error %d: %s", resp.Error.Code, resp.Error.Message)
		}
		return resp.Result, nil
	case <-c.closed:
		return nil, fmt.Errorf("mcp %s exited unexpectedly", c.name)
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (c *Client) notify(method string, params any) error {
	return c.writeJSON(rpcRequest{JSONRPC: "2.0", Method: method, Params: params})
}

func (c *Client) writeJSON(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	b = append(b, '\n')
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_, err = c.stdin.Write(b)
	return err
}
