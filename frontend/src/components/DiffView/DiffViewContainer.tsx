import {useEffect, useState} from 'react';
import {DiffFile, DiffFileAtCommit} from '../../../bindings/kugit/internal/service/reposervice';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import {CompareView} from './CompareView';
import {DiffView} from './DiffView';
import {useActiveRepoStore} from '../../state/activeRepoStore';

export function DiffViewContainer() {
    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const selectedFile = useActiveRepoStore((s) => s.selectedFile);
    const selectedCommitFile = useActiveRepoStore((s) => s.selectedCommitFile);
    const compareSelection = useActiveRepoStore((s) => s.compareSelection);
    const [diff, setDiff] = useState<gitmodel.FileDiff | null>(null);
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (!repoPath) {
            setDiff(null);
            return;
        }
        if (compareSelection) {
            setDiff(null);
            return;
        }
        if (selectedCommitFile) {
            // Diff against the version of the file at this commit, not the
            // current working tree. `git show <sha> -- <path>` returns the
            // exact change that commit introduced.
            setLoading(true);
            DiffFileAtCommit(repoPath, selectedCommitFile.sha, selectedCommitFile.path)
                .then(setDiff)
                .finally(() => setLoading(false));
            return;
        }
        if (!selectedFile || selectedFile.ignored) {
            setDiff(null);
            return;
        }
        setLoading(true);
        DiffFile(repoPath, selectedFile.path, selectedFile.staged && !selectedFile.unstaged)
            .then(setDiff)
            .finally(() => setLoading(false));
    }, [repoPath, selectedFile, selectedCommitFile, compareSelection]);

    if (compareSelection && repoPath) {
        return <CompareView sha1={compareSelection.sha1} sha2={compareSelection.sha2}/>;
    }
    return <DiffView diff={diff} loading={loading} />;
}
