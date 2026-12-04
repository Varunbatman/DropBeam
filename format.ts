const UNITS = ["B", "KB", "MB", "GB", "TB"];

/** 5242880 -> "5.00 MB" (1 MB = 1024 * 1024 bytes). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(2)} ${UNITS[unit]}`;
}

export function formatRate(mbPerSec: number): string {
  return Number.isFinite(mbPerSec) ? `${mbPerSec.toFixed(2)} MB/s` : "—";
}

export function formatPercent(value: number): string {
  return Number.isFinite(value) ? `${value.toFixed(1)}%` : "—";
}
