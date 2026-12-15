import { diffLines, Change } from 'diff';

export interface DiffLine {
  lineNum: number | null;
  text: string;
  type: 'unchanged' | 'added' | 'removed' | 'spacer';
}

export interface AlignedDiffRow {
  left: DiffLine;
  right: DiffLine;
  isModified: boolean;
}

export interface DiffChunk {
  type: 'added' | 'removed' | 'modified';
  startRow: number;
  rowCount: number;
  leftLineStart: number | null;
  leftLineEnd: number | null;
  rightLineStart: number | null;
  rightLineEnd: number | null;
}

export interface AlignedDiffResult {
  rows: AlignedDiffRow[];
  chunks: DiffChunk[];
  totalChanges: number;
}

// How whitespace differences are treated when deciding if two lines count
// as "the same line" — mirrors a typical code-diff tool's options (see the
// 코드 비교 비교 옵션 panel): 'all' compares every byte verbatim, the
// leading/trailing/consecutive variants strip or collapse just that part
// before comparing, and 'ignore' drops all whitespace entirely (so e.g.
// "a=1;" and "a = 1 ;" count as identical).
export type WhitespaceMode = 'all' | 'leading' | 'trailing' | 'consecutive' | 'ignore';

export interface DiffOptions {
  whitespaceMode?: WhitespaceMode;
  // Strips a trailing "//..." or "/*...*/"-style comment before comparing a
  // line — intentionally simple (not real tokenization, so a "//" inside a
  // string literal is also stripped) to match what a quick visual code
  // compare is actually used for: ignoring comment-only edits, not fully
  // parsing the language.
  ignoreComments?: boolean;
}

function applyWhitespaceMode(line: string, mode: WhitespaceMode): string {
  switch (mode) {
    case 'leading': return line.replace(/^[ \t]+/, '');
    case 'trailing': return line.replace(/[ \t]+$/, '');
    case 'consecutive': return line.replace(/[ \t]+/g, ' ');
    case 'ignore': return line.replace(/[ \t]+/g, '');
    default: return line;
  }
}

function stripTrailingComment(line: string): string {
  // Cheapest-possible heuristic: find the first "//" or "/*" that isn't
  // inside an (equally heuristic) quoted string and cut from there. Good
  // enough for a quick visual compare across two whole VOBs; not a real
  // lexer, so edge cases (// inside a string) can mis-strip — acceptable
  // for this ignore-only, opt-in filter.
  let inSingle = false, inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const next = line[i + 1];
    if (!inDouble && c === "'" && line[i - 1] !== '\\') inSingle = !inSingle;
    else if (!inSingle && c === '"' && line[i - 1] !== '\\') inDouble = !inDouble;
    else if (!inSingle && !inDouble && c === '/' && (next === '/' || next === '*')) {
      return line.slice(0, i).replace(/[ \t]+$/, '');
    }
  }
  return line;
}

function preprocessLine(line: string, opts: DiffOptions): string {
  let out = opts.ignoreComments ? stripTrailingComment(line) : line;
  out = applyWhitespaceMode(out, opts.whitespaceMode || 'all');
  return out;
}

export function computeAlignedDiff(
  leftText: string,
  rightText: string,
  ignoreWhitespaceOrOptions: boolean | DiffOptions = false
): AlignedDiffResult {
  if (!leftText && !rightText) {
    return { rows: [], chunks: [], totalChanges: 0 };
  }

  const opts: DiffOptions = typeof ignoreWhitespaceOrOptions === 'boolean'
    ? { whitespaceMode: ignoreWhitespaceOrOptions ? 'ignore' : 'all' }
    : ignoreWhitespaceOrOptions;
  const needsPreprocessing = (opts.whitespaceMode && opts.whitespaceMode !== 'all') || opts.ignoreComments;

  // jsdiff's diffLines in this version has no per-line comparator hook, only
  // its own built-in ignoreWhitespace (trim + collapse-internal-runs) — not
  // enough for the fuller option set above (leading-only/trailing-only/
  // consecutive-only/ignore-all + comment stripping). So instead: diff the
  // NORMALIZED text (one call, so jsdiff's own line-splitting/matching logic
  // still does all the real diffing work), then look up each resulting
  // line's REAL original text by position — diffLines never merges or drops
  // a line, every line in its output corresponds 1:1, in order, to one line
  // of its input, so walking an index cursor through leftLines/rightLines as
  // normalized lines are consumed recovers the real text to actually render.
  let leftLines = leftText.split('\n');
  let rightLines = rightText.split('\n');
  let diffInputLeft = leftText;
  let diffInputRight = rightText;
  let leftCursor = 0;
  let rightCursor = 0;
  const nextRealLeftLine = () => leftLines[leftCursor++] ?? '';
  const nextRealRightLine = () => rightLines[rightCursor++] ?? '';

  if (needsPreprocessing) {
    diffInputLeft = leftLines.map(l => preprocessLine(l, opts)).join('\n');
    diffInputRight = rightLines.map(l => preprocessLine(l, opts)).join('\n');
  }

  const changes: Change[] = diffLines(diffInputLeft, diffInputRight, {});
  const rows: AlignedDiffRow[] = [];
  const chunks: DiffChunk[] = [];
  let totalChanges = 0;

  let leftLineNum = 1;
  let rightLineNum = 1;

  let i = 0;
  while (i < changes.length) {
    const current = changes[i];
    const next = i + 1 < changes.length ? changes[i + 1] : null;

    // current.value/next.value below are counted for LINE COUNTS only (how
    // many lines jsdiff decided were removed/added/unchanged) — the actual
    // text rendered always comes from nextRealLeftLine()/nextRealRightLine(),
    // which walk the ORIGINAL (non-normalized) lines in lockstep, so the
    // screen always shows real content even when whitespace/comment
    // normalization changed what jsdiff compared.
    const countLines = (value: string) => value.replace(/\n$/, '').split('\n').length;

    // Check for a modified block: removed followed by added, or added followed by removed
    if (current.removed && next && next.added) {
      // Modified chunk (replace)
      const removedCount = countLines(current.value);
      const addedCount = countLines(next.value);
      const maxLen = Math.max(removedCount, addedCount);

      const chunkStartRow = rows.length;
      const leftStart = leftLineNum;
      const rightStart = rightLineNum;

      for (let k = 0; k < maxLen; k++) {
        const leftLine: DiffLine = k < removedCount
          ? { lineNum: leftLineNum++, text: nextRealLeftLine(), type: 'removed' }
          : { lineNum: null, text: '', type: 'spacer' };

        const rightLine: DiffLine = k < addedCount
          ? { lineNum: rightLineNum++, text: nextRealRightLine(), type: 'added' }
          : { lineNum: null, text: '', type: 'spacer' };

        rows.push({
          left: leftLine,
          right: rightLine,
          isModified: true
        });
      }

      chunks.push({
        type: 'modified',
        startRow: chunkStartRow,
        rowCount: maxLen,
        leftLineStart: leftStart,
        leftLineEnd: leftLineNum - 1,
        rightLineStart: rightStart,
        rightLineEnd: rightLineNum - 1
      });
      totalChanges++;
      i += 2;
    } else if (current.added && next && next.removed) {
      // Inverted modified chunk
      const addedCount = countLines(current.value);
      const removedCount = countLines(next.value);
      const maxLen = Math.max(removedCount, addedCount);

      const chunkStartRow = rows.length;
      const leftStart = leftLineNum;
      const rightStart = rightLineNum;

      for (let k = 0; k < maxLen; k++) {
        const leftLine: DiffLine = k < removedCount
          ? { lineNum: leftLineNum++, text: nextRealLeftLine(), type: 'removed' }
          : { lineNum: null, text: '', type: 'spacer' };

        const rightLine: DiffLine = k < addedCount
          ? { lineNum: rightLineNum++, text: nextRealRightLine(), type: 'added' }
          : { lineNum: null, text: '', type: 'spacer' };

        rows.push({
          left: leftLine,
          right: rightLine,
          isModified: true
        });
      }

      chunks.push({
        type: 'modified',
        startRow: chunkStartRow,
        rowCount: maxLen,
        leftLineStart: leftStart,
        leftLineEnd: leftLineNum - 1,
        rightLineStart: rightStart,
        rightLineEnd: rightLineNum - 1
      });
      totalChanges++;
      i += 2;
    } else if (current.removed) {
      // Only removed lines
      const removedCount = countLines(current.value);
      const chunkStartRow = rows.length;
      const leftStart = leftLineNum;

      for (let k = 0; k < removedCount; k++) {
        rows.push({
          left: { lineNum: leftLineNum++, text: nextRealLeftLine(), type: 'removed' },
          right: { lineNum: null, text: '', type: 'spacer' },
          isModified: true
        });
      }

      chunks.push({
        type: 'removed',
        startRow: chunkStartRow,
        rowCount: removedCount,
        leftLineStart: leftStart,
        leftLineEnd: leftLineNum - 1,
        rightLineStart: null,
        rightLineEnd: null
      });
      totalChanges++;
      i++;
    } else if (current.added) {
      // Only added lines
      const addedCount = countLines(current.value);
      const chunkStartRow = rows.length;
      const rightStart = rightLineNum;

      for (let k = 0; k < addedCount; k++) {
        rows.push({
          left: { lineNum: null, text: '', type: 'spacer' },
          right: { lineNum: rightLineNum++, text: nextRealRightLine(), type: 'added' },
          isModified: true
        });
      }

      chunks.push({
        type: 'added',
        startRow: chunkStartRow,
        rowCount: addedCount,
        leftLineStart: null,
        leftLineEnd: null,
        rightLineStart: rightStart,
        rightLineEnd: rightLineNum - 1
      });
      totalChanges++;
      i++;
    } else {
      // Unchanged lines
      const unchangedCount = countLines(current.value);
      for (let k = 0; k < unchangedCount; k++) {
        rows.push({
          left: { lineNum: leftLineNum++, text: nextRealLeftLine(), type: 'unchanged' },
          right: { lineNum: rightLineNum++, text: nextRealRightLine(), type: 'unchanged' },
          isModified: false
        });
      }
      i++;
    }
  }

  return { rows, chunks, totalChanges };
}

export interface MultiVersionRow {
  cols: Record<number, DiffLine>;
  isModified: boolean;
}

export interface MultiVersionAlignedResult {
  rows: MultiVersionRow[];
  totalRows: number;
}

export function computeMultiVersionAlignedDiff(
  versions: Array<{ version: number; content: string }>
): MultiVersionAlignedResult {
  if (!versions || versions.length === 0) {
    return { rows: [], totalRows: 0 };
  }

  const verKeys = versions.map(v => v.version);

  if (versions.length === 1) {
    const v0 = versions[0];
    const lines = v0.content.split('\n');
    const rows: MultiVersionRow[] = lines.map((text, idx) => ({
      cols: {
        [v0.version]: { lineNum: idx + 1, text, type: 'unchanged' }
      },
      isModified: false
    }));
    return { rows, totalRows: rows.length };
  }

  // If 2 versions, use the high-precision 2-way aligned diff
  if (versions.length === 2) {
    const res = computeAlignedDiff(versions[0].content, versions[1].content);
    const rows: MultiVersionRow[] = res.rows.map(r => ({
      cols: {
        [versions[0].version]: r.left,
        [versions[1].version]: r.right
      },
      isModified: r.isModified
    }));
    return { rows, totalRows: rows.length };
  }

  // For N >= 3: Progressive alignment
  const grid: Array<Record<number, DiffLine>> = [];
  const v0 = versions[0];
  const lines0 = v0.content.split('\n');
  for (let i = 0; i < lines0.length; i++) {
    grid.push({
      [v0.version]: { lineNum: i + 1, text: lines0[i], type: 'unchanged' }
    });
  }

  for (let k = 1; k < versions.length; k++) {
    const prev = versions[k - 1];
    const curr = versions[k];
    const changes = diffLines(prev.content, curr.content);

    // Track the row indices in the current grid where prev.version has a non-spacer line
    const prevRowIndices: number[] = [];
    for (let r = 0; r < grid.length; r++) {
      const cell = grid[r][prev.version];
      if (cell && cell.type !== 'spacer') {
        prevRowIndices.push(r);
      }
    }

    let prevCursor = 0;
    let currLineNum = 1;

    for (const change of changes) {
      if (change.added) {
        const addedLines = change.value.replace(/\n$/, '').split('\n');
        // Insert at the position before the current prevRowIndex (or at the end if cursor is at end)
        const insertAt = prevCursor < prevRowIndices.length ? prevRowIndices[prevCursor] : grid.length;

        const newRows: Array<Record<number, DiffLine>> = [];
        for (const line of addedLines) {
          const newRow: Record<number, DiffLine> = {
            [curr.version]: { lineNum: currLineNum++, text: line, type: 'added' }
          };
          for (let p = 0; p < k; p++) {
            newRow[versions[p].version] = { lineNum: null, text: '', type: 'spacer' };
          }
          newRows.push(newRow);
        }

        grid.splice(insertAt, 0, ...newRows);

        // Shift all subsequent prevRowIndices by the number of inserted rows
        const numInserted = newRows.length;
        for (let idx = prevCursor; idx < prevRowIndices.length; idx++) {
          prevRowIndices[idx] += numInserted;
        }
      } else if (change.removed) {
        const removedLines = change.value.replace(/\n$/, '').split('\n');
        for (let r = 0; r < removedLines.length; r++) {
          if (prevCursor < prevRowIndices.length) {
            const rowIdx = prevRowIndices[prevCursor];
            grid[rowIdx][curr.version] = { lineNum: null, text: '', type: 'spacer' };
            prevCursor++;
          }
        }
      } else {
        const sameLines = change.value.replace(/\n$/, '').split('\n');
        for (let s = 0; s < sameLines.length; s++) {
          if (prevCursor < prevRowIndices.length) {
            const rowIdx = prevRowIndices[prevCursor];
            grid[rowIdx][curr.version] = { lineNum: currLineNum++, text: sameLines[s], type: 'unchanged' };
            prevCursor++;
          }
        }
      }
    }

    // Fill any missing rows for curr.version with spacer
    for (let g = 0; g < grid.length; g++) {
      if (!grid[g][curr.version]) {
        grid[g][curr.version] = { lineNum: null, text: '', type: 'spacer' };
      }
    }
  }

  const rows: MultiVersionRow[] = grid.map(colMap => {
    let isModified = false;
    for (const vk of verKeys) {
      const line = colMap[vk];
      if (line && (line.type === 'added' || line.type === 'removed' || line.type === 'spacer')) {
        isModified = true;
        break;
      }
    }
    return { cols: colMap, isModified };
  });

  return { rows, totalRows: rows.length };
}

