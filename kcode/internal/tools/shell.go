package tools

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"sync"
	"time"
)

const (
	defaultShellTimeout = 120 * time.Second
	maxShellTimeout     = 600 * time.Second
	maxShellOutputBytes = 48 * 1024
)

// ShellTool executes commands using PowerShell (Windows) or bash/sh (Unix) with timeout and output caps.
type ShellTool struct {
	Cwd            string
	PreferredShell string
}

func (t *ShellTool) Name() string   { return "bash" }
func (t *ShellTool) ReadOnly() bool { return false }
func (t *ShellTool) Description() string {
	return "Execute a shell command in the workspace (PowerShell on Windows, bash on Unix). Captures stdout and stderr with timeout."
}

func (t *ShellTool) Parameters() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"command": map[string]any{
				"type":        "string",
				"description": "Shell command line to execute.",
			},
			"cwd": map[string]any{
				"type":        "string",
				"description": "Optional working directory (relative to workspace or absolute).",
			},
			"timeout_sec": map[string]any{
				"type":        "integer",
				"description": "Optional timeout in seconds (default 120, max 600).",
			},
		},
		"required": []string{"command"},
	}
}

type shellArgs struct {
	Command    string `json:"command"`
	Cwd        string `json:"cwd"`
	TimeoutSec int    `json:"timeout_sec"`
}

func (t *ShellTool) Execute(ctx context.Context, rawArgs json.RawMessage) (Result, error) {
	var args shellArgs
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return Result{Content: "invalid arguments: " + err.Error(), IsError: true}, nil
	}
	if strings.TrimSpace(args.Command) == "" {
		return Result{Content: "command is required", IsError: true}, nil
	}

	timeout := defaultShellTimeout
	if args.TimeoutSec > 0 {
		timeout = time.Duration(args.TimeoutSec) * time.Second
		if timeout > maxShellTimeout {
			timeout = maxShellTimeout
		}
	}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	workDir := ResolvePath(t.Cwd, args.Cwd)
	cmd := buildShellCommand(runCtx, t.PreferredShell, args.Command)
	cmd.Dir = workDir
	configureProcessGroup(cmd)

	buf := &cappedBuffer{max: maxShellOutputBytes}
	cmd.Stdout = buf
	cmd.Stderr = buf

	start := time.Now()
	if err := cmd.Start(); err != nil {
		return Result{Content: fmt.Sprintf("failed to start shell: %v", err), IsError: true}, nil
	}

	done := make(chan error, 1)
	go func() {
		done <- cmd.Wait()
	}()

	var waitErr error
	timedOut := false
	select {
	case waitErr = <-done:
	case <-runCtx.Done():
		timedOut = errors.Is(runCtx.Err(), context.DeadlineExceeded)
		killProcessTree(cmd)
		waitErr = <-done
	}

	elapsed := time.Since(start).Round(time.Millisecond)
	output := buf.String()
	if buf.truncated {
		output += fmt.Sprintf("\n... [output truncated at %d bytes]", maxShellOutputBytes)
	}

	exitCode := 0
	if waitErr != nil {
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) {
			exitCode = exitErr.ExitCode()
		} else {
			exitCode = -1
		}
	}

	var header string
	switch {
	case timedOut:
		header = fmt.Sprintf("Command timed out after %s.\n", timeout)
	case ctx.Err() != nil:
		header = "Command cancelled.\n"
	case exitCode != 0:
		header = fmt.Sprintf("Command exited with code %d (%s).\n", exitCode, elapsed)
	default:
		header = fmt.Sprintf("Command exited with code 0 (%s).\n", elapsed)
	}

	content := header
	if strings.TrimSpace(output) != "" {
		content += "\n" + output
	}

	return Result{
		Content: content,
		Summary: fmt.Sprintf("exit %d (%s)", exitCode, elapsed),
		IsError: timedOut || exitCode != 0 || ctx.Err() != nil,
	}, nil
}

type cappedBuffer struct {
	mu        sync.Mutex
	buf       bytes.Buffer
	max       int
	truncated bool
}

func (b *cappedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	rem := b.max - b.buf.Len()
	if rem <= 0 {
		b.truncated = true
		return len(p), nil
	}
	if len(p) > rem {
		_, _ = b.buf.Write(p[:rem])
		b.truncated = true
		return len(p), nil
	}
	_, _ = b.buf.Write(p)
	return len(p), nil
}

func (b *cappedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}
