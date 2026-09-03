package main

import (
	"context"
	"embed"
	"fmt"
	"os"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"

	"fast-git/internal/gitcli"
	"fast-git/internal/service"
)

//go:embed all:frontend/dist
var assets embed.FS

// version is injected at build time via -ldflags "-X main.version=vX.Y.Z".
// Falls back to "dev" for `wails dev`.
var version = "dev"

func main() {
	// CLI credential-helper mode: git re-invokes this executable with a
	// credential protocol verb (get/store/erase) as argv[1] whenever the
	// git subprocess spawned by the GUI app needs credentials - see
	// gitcli.SetCredentialHelper for how the helper is registered. The
	// protocol runs over stdin/stdout, so we must handle it *before*
	// starting the wails GUI. (See internal/gitcli/credentials.go for
	// the protocol details.)
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "get", "store", "erase":
			if err := gitcli.RunCredentialHelper(os.Args[1]); err != nil {
				fmt.Fprintln(os.Stderr, "fast-git credential helper:", err)
				os.Exit(1)
			}
			return
		}
	}

	app := NewApp()
	repoService := service.NewRepoService(gitcli.NewRunner(""))
	repoService.InitUpdater(service.UpdaterConfig{
		Version: version,
		BaseURL: os.Getenv("FASTGIT_UPDATE_URL"),
	})
	// Register ourselves as git's first credential helper (ours ahead
	// of GCM; see SetCredentialHelper). After this, any git command
	// the Runner spawns consults our DPAPI-encrypted store silently.
	gitcli.SetCredentialHelper()

	err := wails.Run(&options.App{
		Title:  "fast-git",
		Width:  1024,
		Height: 768,
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		BackgroundColour: &options.RGBA{R: 27, G: 38, B: 54, A: 1},
		OnStartup: func(ctx context.Context) {
			app.startup(ctx)
			repoService.Startup(ctx)
		},
		Bind: []interface{}{
			app,
			repoService,
		},
	})

	if err != nil {
		println("Error:", err.Error())
	}
}
