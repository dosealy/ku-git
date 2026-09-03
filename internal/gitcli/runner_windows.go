//go:build windows

package gitcli

import "syscall"

// hideWindowSysProcAttr suppresses the console window Windows briefly flashes
// when a GUI process (no console of its own) spawns a console subsystem
// executable like git.exe.
func hideWindowSysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{HideWindow: true}
}
