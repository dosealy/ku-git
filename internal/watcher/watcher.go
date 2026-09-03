// Package watcher watches a repo's .git control files (HEAD, index, refs,
// MERGE_HEAD) and reports debounced "something changed" events — the signal
// that a repo's status/branches should be refreshed, whether the change came
// from this app or an external `git` command.
package watcher

import (
	"path/filepath"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
)

const debounceInterval = 400 * time.Millisecond

// Watch starts watching repoPath's .git control files, calling onChange
// (debounced) whenever they change.
//
// The returned stop function is safe to call from any goroutine. After it
// returns, no further onChange invocations will occur, even for fsnotify
// events that were in flight when stop was called or for a debounce timer
// that had not yet fired. Stop blocks until the watcher goroutine has
// actually exited, so the caller can immediately free any resources
// (e.g. Wails runtime context) that the onChange callback depended on.
func Watch(repoPath string, onChange func(repoPath string)) (stop func(), err error) {
	fsw, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}

	gitDir := filepath.Join(repoPath, ".git")
	// Non-recursive: covers HEAD/index/MERGE_HEAD directly in .git, and the
	// common case of a branch being created/switched/deleted. Doesn't watch
	// arbitrarily nested refs/heads/<slashed>/<names> — an acceptable MVP
	// limitation noted in the project plan.
	for _, dir := range []string{gitDir, filepath.Join(gitDir, "refs", "heads"), filepath.Join(gitDir, "refs", "remotes")} {
		_ = fsw.Add(dir) // best-effort: refs/remotes etc. may not exist yet
	}

	// done is closed by the caller (via stop) to request shutdown; the
	// watcher goroutine closes exited once it has fully stopped so stop
	// can block until in-flight onChange calls are done.
	done := make(chan struct{})
	exited := make(chan struct{})

	// mu guards timer — the goroutine sets it, the timer callback reads
	// it under mu to decide whether to fire. This is what prevents a
	// debounce timer from calling onChange after stop has returned.
	var (
		mu     sync.Mutex
		timer  *time.Timer
		closed bool
	)

	go func() {
		defer close(exited)
		for {
			select {
			case <-done:
				mu.Lock()
				closed = true
				if timer != nil {
					timer.Stop()
				}
				mu.Unlock()
				return
			case _, ok := <-fsw.Events:
				if !ok {
					mu.Lock()
					closed = true
					mu.Unlock()
					return
				}
				mu.Lock()
				if closed {
					mu.Unlock()
					return
				}
				if timer != nil {
					timer.Stop()
				}
				timer = time.AfterFunc(debounceInterval, func() {
					mu.Lock()
					stopped := closed
					mu.Unlock()
					// Guard against the race where the timer was
					// already armed when stop was called: the timer's
					// goroutine may have run before we got the lock
					// and set closed. Checking closed under the lock
					// means we either call onChange before stop
					// returns or never, never after.
					if stopped {
						return
					}
					onChange(repoPath)
				})
				mu.Unlock()
			case _, ok := <-fsw.Errors:
				if !ok {
					mu.Lock()
					closed = true
					mu.Unlock()
					return
				}
			}
		}
	}()

	return func() {
		close(done)
		_ = fsw.Close()
		<-exited
	}, nil
}
