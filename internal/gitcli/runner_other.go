//go:build !windows

package gitcli

import "syscall"

// hideWindowSysProcAttr is a no-op on non-Windows: there's no console-flash
// behavior to suppress.
func hideWindowSysProcAttr() *syscall.SysProcAttr {
	return nil
}
