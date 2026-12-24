// Assign the longest files first. Break ties by path, independent of discovery order.
export function weightedShards(paths, count, durations) {
  const shards = Array.from({ length: count }, () => ({ files: [], total: 0 }));
  const weight = (path) => Math.max(1, durations[path] ?? 1);
  for (const path of [...paths].sort().sort((a, b) => weight(b) - weight(a))) {
    const lightest = shards.reduce((a, b) => (a.total <= b.total ? a : b));
    lightest.files.push(path);
    lightest.total += weight(path);
  }
  return shards.map((shard) => shard.files);
}
