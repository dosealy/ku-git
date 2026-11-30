// 词级 diff：把一对删除/新增行按标识符、标点和空白分词后做 LCS 对齐，
// 标记哪些词是真正新增/删除的（其余为公共上下文词）。

export interface WordToken {
    text: string;
    changed: boolean; // true = 该词是本行新增/删除的部分
}

// 分词：保留空白本身作为 token，保证拼接后与原文完全一致。
function tokenize(line: string): string[] {
    return line.match(/[\p{L}\p{N}\p{M}_$]+|\s+|[^\s]/gu) ?? [];
}

// 用 LCS 把两行对齐，同时输出两侧的 changed 标记。
// tokens 超过 cap 时放弃细分（长行整个标为 changed），避免 O(n*m)
// 矩阵在大文件上开销失控。
function align(a: string[], b: string[]): {changedA: boolean[]; changedB: boolean[]} | null {
    const cap = 200;
    if (a.length > cap || b.length > cap) return null;
    const n = a.length;
    const m = b.length;
    const dp: number[][] = Array.from({length: n + 1}, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }
    const changedA: boolean[] = new Array(n).fill(true);
    const changedB: boolean[] = new Array(m).fill(true);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            changedA[i] = false;
            changedB[j] = false;
            i++;
            j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
            i++;
        } else {
            j++;
        }
    }
    return {changedA, changedB};
}

// 对一对 del/add 行做词级 diff。空白 token 永远不算 changed
// （高亮空白的信息量小于噪音）。
export function wordDiff(delLine: string, addLine: string): {del: WordToken[]; add: WordToken[]} {
    const a = tokenize(delLine);
    const b = tokenize(addLine);
    const result = align(a, b);
    if (!result) {
        return {
            del: [{text: delLine, changed: true}],
            add: [{text: addLine, changed: true}],
        };
    }
    const mark = (tokens: string[], changed: boolean[]): WordToken[] =>
        tokens.map((t, idx) => ({text: t, changed: changed[idx] && /\S/.test(t)}));
    return {del: mark(a, result.changedA), add: mark(b, result.changedB)};
}
