//go:build windows

package tools

import (
	"context"
	"os/exec"
	"strconv"
	"strings"
)

func buildShellCommand(_ context.Context, preferred, command string) *exec.Cmd {
	shell := strings.TrimSpace(preferred)
	if shell == "" {
		if p, err := exec.LookPath("pwsh"); err == nil {
			shell = p
		} else if p, err := exec.LookPath("powershell.exe"); err == nil {
			shell = p
		} else {
			shell = "cmd.exe"
		}
	}
	lower := strings.ToLower(shell)
	if strings.Contains(lower, "pwsh") || strings.Contains(lower, "powershell") {
		wrapped := "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; " + command
		return exec.Command(shell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", wrapped)
	}
	if strings.Contains(lower, "bash") {
		return exec.Command(shell, "-c", command)
	}
	return exec.Command(shell, "/C", command)
}

func configureProcessGroup(_ *exec.Cmd) {}

func killProcessTree(cmd *exec.Cmd) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	_ = exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(cmd.Process.Pid)).Run()
	_ = cmd.Process.Kill()
}
