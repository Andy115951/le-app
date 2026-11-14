type BodyChange = { beforeLine: number; afterLine: number; before: string[]; after: string[] };
const maxComparisonCells = 250_000;

export function compareDiaryBodies(before: string, after: string) {
  const left = before.split(/\r\n|\r|\n/);
  const right = after.split(/\r\n|\r|\n/);
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start++;
  let endLeft = left.length;
  let endRight = right.length;
  while (endLeft > start && endRight > start && left[endLeft - 1] === right[endRight - 1]) {
    endLeft--;
    endRight--;
  }
  const height = endLeft - start;
  const width = endRight - start + 1;
  const changes: BodyChange[] = [];
  if (!height && width === 1) return { changes, coarse: false };
  const coarse = height > 0 && width > 1 && (height + 1) * width > maxComparisonCells;
  if (coarse || !height || width === 1) {
    changes.push({ beforeLine: start + 1, afterLine: start + 1,
      before: left.slice(start, endLeft), after: right.slice(start, endRight) });
    return { changes, coarse };
  }

  // The shared ends are already aligned. Bound the table for wholly different long bodies.
  const lengths = new Uint16Array((height + 1) * width);
  for (let row = height - 1; row >= 0; row--) {
    for (let column = width - 2; column >= 0; column--) {
      const index = row * width + column;
      lengths[index] = left[start + row] === right[start + column] ? lengths[index + width + 1] + 1
        : Math.max(lengths[index + width], lengths[index + 1]);
    }
  }
  let row = 0;
  let column = 0;
  let change: BodyChange | undefined;
  while (row < height || column < width - 1) {
    if (row < height && column < width - 1 && left[start + row] === right[start + column]) {
      change = undefined;
      row++;
      column++;
      continue;
    }
    if (!change) {
      change = { beforeLine: start + row + 1, afterLine: start + column + 1, before: [], after: [] };
      changes.push(change);
    }
    const index = row * width + column;
    if (row < height && (column === width - 1 || lengths[index + width] >= lengths[index + 1])) {
      change.before.push(left[start + row]);
      row++;
    } else {
      change.after.push(right[start + column]);
      column++;
    }
  }
  return { changes, coarse };
}
