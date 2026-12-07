// Daily request counters for the operator digest (ops.ts). Kept apart from ops.ts so the poll doesn't load the
// page renderer through it.

/** Bumps today's counter for a source (requests to Reddit or Arctic Shift), read by the digest. */
export async function countRequests(db: D1Database, counts: Record<string, number>, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  const rows = Object.entries(counts).filter(([, n]) => n > 0);
  if (!rows.length) return;
  await db.batch(
    rows.map(([source, n]) =>
      db
        .prepare(
          "INSERT INTO poll_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = value + excluded.value",
        )
        .bind(`requests_${source}_${day}`, n),
    ),
  );
}
