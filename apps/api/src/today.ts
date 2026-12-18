/**
 * The server's today: the UTC calendar day (`YYYY-MM-DD`) of this moment. It decides which
 * Contracts are running, and so the Relationships, and the day an ongoing Contract ends.
 */
export function serverToday(now: Date): string {
  return now.toISOString().slice(0, 10);
}
