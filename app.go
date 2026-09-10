package main

import (
	"context"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"

	"kugit/internal/service"
)

// DWMWA_USE_IMMERSIVE_DARK_MODE tells DWM to draw the window title bar in
// the dark theme. Windows 10 builds before 20H1 expose the same setting
// under attribute value 19, which we fall back to.
const (
	dwmwaUseImmersiveDarkMode    = 20
	dwmwaUseImmersiveDarkModeOld = 19
)

var procDwmSetWindowAttribute = windows.NewLazySystemDLL("dwmapi.dll").NewProc("DwmSetWindowAttribute")

// App is a thin binding shim reserved for native OS interactions (dialogs,
// window controls). Business logic lives in internal/service.RepoService.
type App struct {
	ctx  context.Context
	repo *service.RepoService
	win  *application.WebviewWindow
}

// NewApp creates a new App service bound alongside RepoService.
func NewApp(repo *service.RepoService) *App {
	return &App{repo: repo}
}

// ServiceStartup is called by Wails during application startup, in service
// registration order. It stores the context (valid until shutdown) and
// boots the repo service's event dispatcher before any window is shown.
func (a *App) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	a.ctx = ctx
	if a.repo != nil {
		a.repo.Startup(ctx)
	}
	return nil
}

// Version returns the build-time-injected version string. "dev" in dev mode.
func (a *App) Version() string {
	return version
}

// SetDarkTitleBar switches the native Windows title bar between the dark
// and light themes. Wails v3 has no runtime theme API (window options are
// applied at creation only), so we talk to DWM directly through the
// window's native handle. Harmless on failure; safe to call repeatedly.
func (a *App) SetDarkTitleBar(dark bool) {
	if a.win == nil {
		return
	}
	hwnd := a.win.NativeWindow()
	if hwnd == nil {
		return
	}
	var val uint32
	if dark {
		val = 1
	}
	if r, _, _ := procDwmSetWindowAttribute.Call(
		uintptr(hwnd),
		dwmwaUseImmersiveDarkMode,
		uintptr(unsafe.Pointer(&val)),
		unsafe.Sizeof(val),
	); r != 0 {
		_, _, _ = procDwmSetWindowAttribute.Call(
			uintptr(hwnd),
			dwmwaUseImmersiveDarkModeOld,
			uintptr(unsafe.Pointer(&val)),
			unsafe.Sizeof(val),
		)
	}
}
