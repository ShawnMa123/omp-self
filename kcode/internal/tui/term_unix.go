//go:build !windows

package tui

import "os"

// InitTerminal checks whether stdout is a TTY and enables ANSI colors accordingly.
func InitTerminal() bool {
	if os.Getenv("NO_COLOR") != "" {
		return false
	}
	fi, err := os.Stdout.Stat()
	if err != nil {
		return false
	}
	return (fi.Mode() & os.ModeCharDevice) != 0
}
