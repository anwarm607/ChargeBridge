/** Pure formatting helpers shared by all screens. */

export function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const paddedMinutes = String(minutes).padStart(2, '0');
  const paddedSeconds = String(seconds).padStart(2, '0');
  if (hours > 0) return `${hours}:${paddedMinutes}:${paddedSeconds}`;
  return `${minutes}:${paddedSeconds}`;
}

/** "5s ago", "2m 10s ago". Returns an em dash when the time is unknown. */
export function ago(time: string | number | null | undefined, now: number): string {
  if (time === null || time === undefined) return '—';
  const timestamp = typeof time === 'number' ? time : Date.parse(time);
  if (Number.isNaN(timestamp)) return '—';

  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s ago`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m ago`;
}

export function clockTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** Shortens a UUID for display, e.g. "79a14d59…9738". Returns null for a missing id. */
export function shortId(id: string | null | undefined): string | null {
  if (!id) return null;
  return `${id.slice(0, 8)}…${id.slice(-4)}`;
}
