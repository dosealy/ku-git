// Package graph assigns visual lanes to a commit DAG for the commit graph
// view — the lane-assignment algorithm described in the project plan
// (highest bug-risk component: gets heavy dedicated test coverage).
package graph

// CommitNode is one entry from the topology walk: sha + parent shas, in
// strict topological order (children before parents).
type CommitNode struct {
	SHA     string
	Parents []string
}

// Edge connects two lanes across a (possibly multi-row) span — used to draw
// the vertical/diagonal connector lines between rows. ToRow is the index of
// the row where ToLane's occupant is next found; -1 if it never resolves
// (the target lies beyond the loaded window — the line should trail off
// rather than snap somewhere wrong).
type Edge struct {
	FromLane int `json:"fromLane"`
	ToLane   int `json:"toLane"`
	ToRow    int `json:"toRow"`
}

// Row is one commit's position in the lane layout.
type Row struct {
	SHA   string `json:"sha"`
	Lane  int    `json:"lane"`
	Edges []Edge `json:"edges"`
}

// edgeRef locates one edge within the rows slice being built, so it can be
// patched in-place once its target row becomes known.
type edgeRef struct {
	row, edge int
}

// Layout assigns lanes to a topologically-ordered list of commits (children
// before parents — the order `git rev-list --date-order --parents` or
// `--topo-order --parents` produces).
//
// Algorithm (see project plan section 3): activeLanes[i] tracks which SHA
// lane i is currently "expecting" as its next commit. For each commit: find
// or allocate its lane, then set up its parents' expectations — the first
// parent continues in the same lane (or, if that SHA is already expected in
// another lane, an edge joins into that lane and this one frees up);
// additional parents (merge commits) get their own lane, joined by a
// diagonal edge. Freed lanes are reused before allocating new ones, keeping
// the lane count bounded rather than growing forever.
//
// Since a lane's next occupant can be many rows away (other lanes'
// commits interleave by date in between), each edge records a pending
// reference that gets resolved — filling in ToRow — once that occupant is
// actually found, rather than assuming it's the very next row.
//
// Full (non-incremental) computation — fine for a first pass over a bounded
// window of commits. M6 replaces this with an incremental version that only
// recomputes newly-arrived commits for large histories.
func Layout(commits []CommitNode) []Row {
	rows := make([]Row, 0, len(commits))
	// activeLanes[i] == "" means lane i is free.
	var activeLanes []string
	// pending[i] holds every edge waiting to learn the row where lane i's
	// expected occupant is found.
	var pending [][]edgeRef

	findLane := func(sha string) int {
		for i, s := range activeLanes {
			if s == sha {
				return i
			}
		}
		return -1
	}
	allocLane := func() int {
		for i, s := range activeLanes {
			if s == "" {
				return i
			}
		}
		activeLanes = append(activeLanes, "")
		pending = append(pending, nil)
		return len(activeLanes) - 1
	}
	resolve := func(lane, rowIdx int) {
		for _, ref := range pending[lane] {
			rows[ref.row].Edges[ref.edge].ToRow = rowIdx
		}
		pending[lane] = nil
	}
	// addEdge appends an edge to row.Edges and, if the target lane's
	// occupant isn't already active, records the expectation; if it is
	// active, queues this edge to resolve alongside whoever else is
	// waiting on that same lane (branches converging on a shared ancestor).
	addEdge := func(row *Row, fromLane, toLane int, targetSHA string, rowIdx int) {
		row.Edges = append(row.Edges, Edge{FromLane: fromLane, ToLane: toLane, ToRow: -1})
		edgeIdx := len(row.Edges) - 1
		if activeLanes[toLane] == "" {
			activeLanes[toLane] = targetSHA
		}
		pending[toLane] = append(pending[toLane], edgeRef{row: rowIdx, edge: edgeIdx})
	}

	for i, c := range commits {
		lane := findLane(c.SHA)
		if lane == -1 {
			lane = allocLane()
		} else {
			resolve(lane, i)
		}
		activeLanes[lane] = ""

		// Edges starts non-nil: a commit with no parents still needs to
		// serialize to JSON "[]", not "null" — the frontend iterates it
		// unconditionally.
		row := Row{SHA: c.SHA, Lane: lane, Edges: []Edge{}}
		if len(c.Parents) > 0 {
			first := c.Parents[0]
			target := findLane(first)
			if target == -1 {
				target = lane // first parent continues in the same lane
			}
			addEdge(&row, lane, target, first, i)

			for _, p := range c.Parents[1:] {
				pLane := findLane(p)
				if pLane == -1 {
					pLane = allocLane()
				}
				addEdge(&row, lane, pLane, p, i)
			}
		}

		rows = append(rows, row)
	}

	return rows
}
