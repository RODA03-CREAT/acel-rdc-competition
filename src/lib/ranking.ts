export function rankByDiscipline(entries: { id: string; discipline?: string; points: number }[]) {
  const grouped = new Map<string, typeof entries>();
  for (const entry of entries) {
    if (!entry.discipline) continue;
    const group = grouped.get(entry.discipline) ?? [];
    group.push(entry);
    grouped.set(entry.discipline, group);
  }

  const ranks = new Map<string, number>();
  for (const group of grouped.values()) {
    group.sort((left, right) => right.points - left.points);
    let previousPoints: number | undefined;
    let currentRank = 0;
    group.forEach((entry, index) => {
      if (previousPoints !== entry.points) currentRank = index + 1;
      previousPoints = entry.points;
      ranks.set(entry.id, currentRank);
    });
  }
  return ranks;
}
