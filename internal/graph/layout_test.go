package graph

import (
	"reflect"
	"testing"
)

func TestLayoutLinearHistory(t *testing.T) {
	commits := []CommitNode{
		{SHA: "C1", Parents: []string{"C2"}},
		{SHA: "C2", Parents: []string{"C3"}},
		{SHA: "C3", Parents: []string{"C4"}},
		{SHA: "C4", Parents: nil},
	}
	rows := Layout(commits)

	want := []Row{
		{SHA: "C1", Lane: 0, Edges: []Edge{{FromLane: 0, ToLane: 0, ToRow: 1}}},
		{SHA: "C2", Lane: 0, Edges: []Edge{{FromLane: 0, ToLane: 0, ToRow: 2}}},
		{SHA: "C3", Lane: 0, Edges: []Edge{{FromLane: 0, ToLane: 0, ToRow: 3}}},
		{SHA: "C4", Lane: 0, Edges: []Edge{}},
	}
	if !reflect.DeepEqual(rows, want) {
		t.Errorf("Layout() = %+v, want %+v", rows, want)
	}
}

// C1 merges C2 (mainline) and C3 (feature branch), both of which descend
// from the common ancestor C4 — the classic diamond shape.
func TestLayoutSimpleMerge(t *testing.T) {
	commits := []CommitNode{
		{SHA: "C1", Parents: []string{"C2", "C3"}},
		{SHA: "C2", Parents: []string{"C4"}},
		{SHA: "C3", Parents: []string{"C4"}},
		{SHA: "C4", Parents: nil},
	}
	rows := Layout(commits)

	want := []Row{
		{SHA: "C1", Lane: 0, Edges: []Edge{{FromLane: 0, ToLane: 0, ToRow: 1}, {FromLane: 0, ToLane: 1, ToRow: 2}}},
		{SHA: "C2", Lane: 0, Edges: []Edge{{FromLane: 0, ToLane: 0, ToRow: 3}}},
		{SHA: "C3", Lane: 1, Edges: []Edge{{FromLane: 1, ToLane: 0, ToRow: 3}}}, // converges back into lane 0 at the common ancestor
		{SHA: "C4", Lane: 0, Edges: []Edge{}},
	}
	if !reflect.DeepEqual(rows, want) {
		t.Errorf("Layout() = %+v, want %+v", rows, want)
	}
}

// C1 is an octopus merge with three independent parents.
func TestLayoutOctopusMerge(t *testing.T) {
	commits := []CommitNode{
		{SHA: "C1", Parents: []string{"C2", "C3", "C4"}},
		{SHA: "C2", Parents: nil},
		{SHA: "C3", Parents: nil},
		{SHA: "C4", Parents: nil},
	}
	rows := Layout(commits)

	want := []Row{
		{SHA: "C1", Lane: 0, Edges: []Edge{{0, 0, 1}, {0, 1, 2}, {0, 2, 3}}},
		{SHA: "C2", Lane: 0, Edges: []Edge{}},
		{SHA: "C3", Lane: 1, Edges: []Edge{}},
		{SHA: "C4", Lane: 2, Edges: []Edge{}},
	}
	if !reflect.DeepEqual(rows, want) {
		t.Errorf("Layout() = %+v, want %+v", rows, want)
	}
}

// Two completely unrelated histories (e.g. two orphan branches), interleaved
// by date, must stay in independent lanes without cross-contaminating.
func TestLayoutOrphanBranches(t *testing.T) {
	commits := []CommitNode{
		{SHA: "C1", Parents: []string{"C2"}},
		{SHA: "C3", Parents: []string{"C4"}},
		{SHA: "C2", Parents: nil},
		{SHA: "C4", Parents: nil},
	}
	rows := Layout(commits)

	want := []Row{
		{SHA: "C1", Lane: 0, Edges: []Edge{{0, 0, 2}}},
		{SHA: "C3", Lane: 1, Edges: []Edge{{1, 1, 3}}},
		{SHA: "C2", Lane: 0, Edges: []Edge{}},
		{SHA: "C4", Lane: 1, Edges: []Edge{}},
	}
	if !reflect.DeepEqual(rows, want) {
		t.Errorf("Layout() = %+v, want %+v", rows, want)
	}
}

// After a merge's lane closes (the diamond from TestLayoutSimpleMerge), a
// later, unrelated root commit must reuse the freed lane rather than
// allocating a new one — lane count must stay bounded, not grow forever.
func TestLayoutLaneReuseAfterMergeCloses(t *testing.T) {
	commits := []CommitNode{
		{SHA: "C1", Parents: []string{"C2", "C3"}},
		{SHA: "C2", Parents: []string{"C4"}},
		{SHA: "C3", Parents: []string{"C4"}},
		{SHA: "C4", Parents: nil},
		{SHA: "C5", Parents: nil}, // unrelated root, appears after the diamond closes
	}
	rows := Layout(commits)

	if len(rows) != 5 {
		t.Fatalf("len(rows) = %d, want 5", len(rows))
	}
	c5 := rows[4]
	if c5.SHA != "C5" {
		t.Fatalf("rows[4].SHA = %q, want C5", c5.SHA)
	}
	if c5.Lane != 0 {
		t.Errorf("C5.Lane = %d, want 0 (should reuse the lane freed when the C2/C3 diamond closed at C4, not allocate lane 2)", c5.Lane)
	}

	maxLane := 0
	for _, r := range rows {
		if r.Lane > maxLane {
			maxLane = r.Lane
		}
	}
	if maxLane > 1 {
		t.Errorf("max lane used = %d, want at most 1 (only 2 lanes should ever be needed for this graph)", maxLane)
	}
}

// A lane whose next occupant is several rows away (other lanes' commits
// interleave in between, by date) must have its edge's ToRow point at the
// actual row where that occupant is found, not just the next row.
func TestLayoutEdgeSpansMultipleRows(t *testing.T) {
	// Lane 0: C1 -> ... -> C4 (its parent), with lane 1's C2/C3 interleaved
	// in date order between them.
	commits := []CommitNode{
		{SHA: "C1", Parents: []string{"C4"}}, // lane 0, parent far below
		{SHA: "C2", Parents: []string{"C3"}}, // lane 1 starts
		{SHA: "C3", Parents: nil},            // lane 1 ends
		{SHA: "C4", Parents: nil},            // lane 0's parent, finally found
	}
	rows := Layout(commits)

	want := []Row{
		{SHA: "C1", Lane: 0, Edges: []Edge{{FromLane: 0, ToLane: 0, ToRow: 3}}},
		{SHA: "C2", Lane: 1, Edges: []Edge{{FromLane: 1, ToLane: 1, ToRow: 2}}},
		{SHA: "C3", Lane: 1, Edges: []Edge{}},
		{SHA: "C4", Lane: 0, Edges: []Edge{}},
	}
	if !reflect.DeepEqual(rows, want) {
		t.Errorf("Layout() = %+v, want %+v", rows, want)
	}
}

func TestLayoutEmpty(t *testing.T) {
	rows := Layout(nil)
	if len(rows) != 0 {
		t.Errorf("Layout(nil) = %+v, want empty", rows)
	}
}

func TestLayoutSingleCommitNoParents(t *testing.T) {
	rows := Layout([]CommitNode{{SHA: "C1", Parents: nil}})
	want := []Row{{SHA: "C1", Lane: 0, Edges: []Edge{}}}
	if !reflect.DeepEqual(rows, want) {
		t.Errorf("Layout() = %+v, want %+v", rows, want)
	}
}

// A parent that never appears (the topology window was truncated before
// reaching it) must leave ToRow at -1 rather than some garbage/incorrect
// value — the frontend uses -1 to mean "trails off below the loaded window".
func TestLayoutUnresolvedEdgeStaysNegativeOne(t *testing.T) {
	commits := []CommitNode{
		{SHA: "C1", Parents: []string{"C2"}}, // C2 is never in the list — truncated window
	}
	rows := Layout(commits)
	if len(rows) != 1 || len(rows[0].Edges) != 1 {
		t.Fatalf("Layout() = %+v, want one row with one edge", rows)
	}
	if rows[0].Edges[0].ToRow != -1 {
		t.Errorf("Edges[0].ToRow = %d, want -1 (parent never found in the window)", rows[0].Edges[0].ToRow)
	}
}
