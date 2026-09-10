package main

import (
	"embed"
	"fmt"
	"os"

	"github.com/wailsapp/wails/v3/pkg/application"

	"kugit/internal/gitcli"
	"kugit/internal/service"
)

//go:embed all:frontend/dist
var assets embed.FS

// version is injected at build time via -ldflags "-X main.version=vX.Y.Z".
// Falls back to "dev" for `wails3 dev`.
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
				fmt.Fprintln(os.Stderr, "KuGit credential helper:", err)
				os.Exit(1)
			}
			return
		}
	}

	repoService := service.NewRepoService(gitcli.NewRunner(""))
	repoService.InitUpdater(service.UpdaterConfig{
		Version: version,
		BaseURL: os.Getenv("KUGIT_UPDATE_URL"),
	})
	// Register ourselves as git's first credential helper (ours ahead
	// of GCM; see SetCredentialHelper). After this, any git command
	// the Runner spawns consults our DPAPI-encrypted store silently.
	gitcli.SetCredentialHelper()

	appSvc := NewApp(repoService)

	var win *application.WebviewWindow

	app := application.New(application.Options{
		Name: "KuGit",
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: "club.sealy.kugit",
			OnSecondInstanceLaunch: func(data application.SecondInstanceData) {
				if win != nil {
					win.Restore()
					win.Focus()
				}
			},
		},
		Services: []application.Service{
			application.NewService(appSvc),
			application.NewService(repoService),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
	})

	win = app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "KuGit",
		Width:            1024,
		Height:           768,
		BackgroundColour: application.NewRGBA(27, 38, 54, 255),
	})

	// Inject the Wails bridges into RepoService so it stays wails-free
	// (events, native dialogs, window state, app shutdown); see the
	// setters' docs.
	repoService.SetEventEmitter(func(name string, payload interface{}) {
		app.Event.Emit(name, payload)
	})
	repoService.SetDirectoryPicker(func(title string) (string, error) {
		return app.Dialog.OpenFile().
			CanChooseDirectories(true).
			CanChooseFiles(false).
			SetTitle(title).
			PromptForSingleSelection()
	})
	// Same package, so we can assign the unexported field directly and
	// keep SetWindow out of the generated frontend bindings.
	appSvc.win = win
	repoService.SetWindowMinimisedCheck(win.IsMinimised)
	repoService.SetQuitApplication(app.Quit)

	if err := app.Run(); err != nil {
		fmt.Fprintln(os.Stderr, "Error:", err.Error())
		os.Exit(1)
	}
}
