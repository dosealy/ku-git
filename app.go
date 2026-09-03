package main

import (
	"context"
)

// App is a thin binding shim reserved for native OS interactions (dialogs,
// window controls). Business logic lives in internal/service.RepoService.
type App struct {
	ctx context.Context
}

// NewApp creates a new App application struct
func NewApp() *App {
	return &App{}
}

// startup is called when the app starts. The context is saved
// so we can call the runtime methods
func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
}

// Version returns the build-time-injected version string. "dev" in dev mode.
func (a *App) Version() string {
	return version
}
