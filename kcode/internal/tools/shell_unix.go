//go:build !windows

package tools

import (
	"context"
	"os/exec"
	"syscall"
)

func buildShellCommand(_ context.Context, preferred, command string) *exec.Cmd {
	shell := preferred
	if shell == "" {
		if p, err := exec.LookPath("bash"); err == nil {
			shell = p
		} else {
			shell = "sh"
		}
	}
	return exec.Command(shell, "-c", command)
}

func configureProcessGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

func killProcessTree(cmd *exec.Cmd) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
}
