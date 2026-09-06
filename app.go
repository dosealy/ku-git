package main

import (
	"context"

	"github.com/wailsapp/wails/v3/pkg/application"

	"kugit/internal/service"
)

// App is a thin binding shim reserved for native OS interactions (dialogs,
// window controls). Business logic lives in internal/service.RepoService.
type App struct {
	ctx  context.Context
	repo *service.RepoService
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
