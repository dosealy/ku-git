package gitcli

import "testing"

func TestCategorize(t *testing.T) {
	cases := []struct {
		name     string
		stderr   string
		expected ErrorCategory
	}{
		{"not a repo", "fatal: not a git repository (or any of the parent directories): .git", ErrorNotAGitRepo},
		{"auth https", "remote: Authentication failed for 'https://example.com/repo.git'", ErrorAuthFailed},
		{"auth ssh", "Permission denied (publickey).", ErrorAuthFailed},
		{"network", "fatal: unable to access: Could not resolve host: github.com", ErrorNetwork},
		{"non fast forward", "! [rejected] main -> main (non-fast-forward)", ErrorNonFastForward},
		{"updates rejected", "Updates were rejected because the remote contains work", ErrorNonFastForward},
		{"merge conflict", "CONFLICT (content): Merge conflict in file.go", ErrorMergeConflict},
		{"checkout conflict", "error: Your local changes to the following files would be overwritten by checkout:\n\tfile.go", ErrorCheckoutConflict},
		{"branch not merged", "error: The branch 'feature' is not fully merged.\nIf you are sure you want to delete it, run 'git branch -D feature'.", ErrorBranchNotMerged},
		{"unknown", "fatal: something unexpected happened", ErrorGeneric},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := categorize(c.stderr); got != c.expected {
				t.Errorf("categorize(%q) = %q, want %q", c.stderr, got, c.expected)
			}
		})
	}
}
