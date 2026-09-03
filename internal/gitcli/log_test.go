package gitcli

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// initLogTestRepo builds: C1 (root) -> branch off into "feature" -> merge
// back into main as C4 (a real merge commit), giving RevListTopology/LogDetails
// something non-trivial to walk.
func initLogTestRepo(t *testing.T) (dir string, rootSHA, featureSHA, mainTipSHA, mergeSHA string) {
	t.Helper()
	dir = t.TempDir()
	run := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=test", "GIT_AUTHOR_EMAIL=test@example.com",
			"GIT_COMMITTER_NAME=test", "GIT_COMMITTER_EMAIL=test@example.com",
		)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
		return string(out)
	}
	revParse := func() string {
		t.Helper()
		cmd := exec.Command("git", "rev-parse", "HEAD")
		cmd.Dir = dir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git rev-parse HEAD failed: %v\n%s", err, out)
		}
		return string(out[:40])
	}

	run("init", "-b", "main")
	if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte("root\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", "file.txt")
	run("commit", "-m", "root commit")
	rootSHA = revParse()

	run("checkout", "-b", "feature")
	if err := os.WriteFile(filepath.Join(dir, "feature.txt"), []byte("feature\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", "feature.txt")
	run("commit", "-m", "feature commit")
	featureSHA = revParse()

	run("checkout", "main")
	if err := os.WriteFile(filepath.Join(dir, "main.txt"), []byte("main\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", "main.txt")
	run("commit", "-m", "main commit")
	mainTipSHA = revParse()

	run("merge", "--no-ff", "-m", "merge feature into main", "feature")
	mergeSHA = revParse()

	return dir, rootSHA, featureSHA, mainTipSHA, mergeSHA
}

func TestRevListTopology(t *testing.T) {
	dir, rootSHA, featureSHA, mainTipSHA, mergeSHA := initLogTestRepo(t)
	r := NewRunner("")

	nodes, err := r.RevListTopology(context.Background(), dir, 0)
	if err != nil {
		t.Fatalf("RevListTopology() error = %v", err)
	}
	if len(nodes) != 4 {
		t.Fatalf("len(nodes) = %d, want 4: %+v", len(nodes), nodes)
	}

	// Topological order: the merge commit first (newest), root commit last.
	if nodes[0].SHA != mergeSHA {
		t.Errorf("nodes[0].SHA = %q, want merge commit %q", nodes[0].SHA, mergeSHA)
	}
	if len(nodes[0].Parents) != 2 {
		t.Fatalf("merge commit parents = %v, want 2 parents", nodes[0].Parents)
	}
	gotParents := map[string]bool{nodes[0].Parents[0]: true, nodes[0].Parents[1]: true}
	if !gotParents[mainTipSHA] || !gotParents[featureSHA] {
		t.Errorf("merge commit parents = %v, want [%q, %q]", nodes[0].Parents, mainTipSHA, featureSHA)
	}
	if nodes[3].SHA != rootSHA {
		t.Errorf("nodes[3].SHA (oldest) = %q, want root commit %q", nodes[3].SHA, rootSHA)
	}
	if len(nodes[3].Parents) != 0 {
		t.Errorf("root commit parents = %v, want none", nodes[3].Parents)
	}
}

func TestRevListTopologyMaxCount(t *testing.T) {
	dir, _, _, _, _ := initLogTestRepo(t)
	r := NewRunner("")

	nodes, err := r.RevListTopology(context.Background(), dir, 2)
	if err != nil {
		t.Fatalf("RevListTopology() error = %v", err)
	}
	if len(nodes) != 2 {
		t.Fatalf("len(nodes) = %d, want 2 (maxCount honored)", len(nodes))
	}
}

func TestLogDetails(t *testing.T) {
	dir, rootSHA, featureSHA, mainTipSHA, mergeSHA := initLogTestRepo(t)
	r := NewRunner("")

	commits, err := r.LogDetails(context.Background(), dir, []string{mergeSHA, rootSHA})
	if err != nil {
		t.Fatalf("LogDetails() error = %v", err)
	}
	if len(commits) != 2 {
		t.Fatalf("len(commits) = %d, want 2: %+v", len(commits), commits)
	}

	merge := commits[0]
	if merge.SHA != mergeSHA {
		t.Errorf("commits[0].SHA = %q, want %q", merge.SHA, mergeSHA)
	}
	if merge.Subject != "merge feature into main" {
		t.Errorf("commits[0].Subject = %q, want %q", merge.Subject, "merge feature into main")
	}
	if len(merge.ParentSHAs) != 2 {
		t.Errorf("commits[0].ParentSHAs = %v, want 2 parents", merge.ParentSHAs)
	}
	if merge.Author != "test" || merge.AuthorEmail != "test@example.com" {
		t.Errorf("commits[0] author = %q <%s>, want test <test@example.com>", merge.Author, merge.AuthorEmail)
	}

	root := commits[1]
	if root.SHA != rootSHA {
		t.Errorf("commits[1].SHA = %q, want %q", root.SHA, rootSHA)
	}
	if root.ParentSHAs == nil {
		t.Error("commits[1].ParentSHAs = nil, want non-nil empty slice (a nil slice serializes to JSON null, which breaks frontend .map/.forEach)")
	}
	if len(root.ParentSHAs) != 0 {
		t.Errorf("commits[1].ParentSHAs = %v, want none", root.ParentSHAs)
	}

	_ = featureSHA
	_ = mainTipSHA
}

func TestLogDetailsEmpty(t *testing.T) {
	dir, _, _, _, _ := initLogTestRepo(t)
	r := NewRunner("")
	commits, err := r.LogDetails(context.Background(), dir, nil)
	if err != nil {
		t.Fatalf("LogDetails(nil) error = %v", err)
	}
	if commits == nil {
		t.Error("LogDetails(nil) = nil, want non-nil empty slice (serializes to JSON null otherwise, breaking frontend .map)")
	}
	if len(commits) != 0 {
		t.Errorf("LogDetails(nil) = %+v, want empty", commits)
	}
}

func TestRevListTopologyReturnsNonNilSlice(t *testing.T) {
	dir, _, _, _, _ := initLogTestRepo(t)
	r := NewRunner("")
	nodes, err := r.RevListTopology(context.Background(), dir, 0)
	if err != nil {
		t.Fatalf("RevListTopology() error = %v", err)
	}
	if nodes == nil {
		t.Error("RevListTopology() = nil, want non-nil slice")
	}
}

func TestCommitDetail(t *testing.T) {
	dir, _, _, _, mergeSHA := initLogTestRepo(t)
	r := NewRunner("")

	detail, err := r.CommitDetail(context.Background(), dir, mergeSHA)
	if err != nil {
		t.Fatalf("CommitDetail() error = %v", err)
	}
	if detail == nil {
		t.Fatal("CommitDetail() = nil")
	}
	if detail.Commit.SHA != mergeSHA {
		t.Errorf("detail.Commit.SHA = %q, want %q", detail.Commit.SHA, mergeSHA)
	}
	var sawFeatureTxt bool
	for _, f := range detail.Files {
		if f.Path == "feature.txt" {
			sawFeatureTxt = true
			if f.Added != 1 {
				t.Errorf("feature.txt Added = %d, want 1", f.Added)
			}
		}
	}
	if !sawFeatureTxt {
		t.Errorf("detail.Files = %+v, want to include feature.txt (brought in by the merge)", detail.Files)
	}
}
