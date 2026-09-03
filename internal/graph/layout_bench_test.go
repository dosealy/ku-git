package graph

import (
	"fmt"
	"testing"
)

// syntheticHistory builds a realistic-ish synthetic commit history: mostly
// linear with periodic merges (roughly one merge every 20 commits, each
// bringing in a short-lived 3-commit side branch) — enough lane churn to
// exercise the algorithm's allocation/reuse paths at scale, not just a
// single straight line.
func syntheticHistory(n int) []CommitNode {
	commits := make([]CommitNode, 0, n)
	sha := func(i int) string { return fmt.Sprintf("c%d", i) }

	i := 0
	for i < n {
		if i%20 == 0 && i+3 < n {
			// Merge commit bringing in a 3-commit side branch that started
			// a few commits back.
			merge := CommitNode{SHA: sha(i), Parents: []string{sha(i + 1), sha(i + 2)}}
			commits = append(commits, merge)
			commits = append(commits, CommitNode{SHA: sha(i + 1), Parents: []string{sha(i + 3)}})
			commits = append(commits, CommitNode{SHA: sha(i + 2), Parents: []string{sha(i + 3)}})
			i += 3
			continue
		}
		var parents []string
		if i+1 < n {
			parents = []string{sha(i + 1)}
		}
		commits = append(commits, CommitNode{SHA: sha(i), Parents: parents})
		i++
	}
	return commits[:n]
}

func BenchmarkLayout10k(b *testing.B) {
	commits := syntheticHistory(10_000)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		Layout(commits)
	}
}

func BenchmarkLayout50k(b *testing.B) {
	commits := syntheticHistory(50_000)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		Layout(commits)
	}
}
