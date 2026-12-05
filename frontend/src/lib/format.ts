import { format } from "date-fns";

export function fmtDateTime(iso: string | undefined): string {
  if (!iso) return "—";
  try {
    return format(new Date(iso), "dd MMM yyyy, hh:mm a");
  } catch {
    return iso;
  }
}

export function fmtDate(iso: string | undefined): string {
  if (!iso) return "—";
  try {
    return format(new Date(iso), "dd MMM yyyy");
  } catch {
    return iso;
  }
}

export function fmtTime(iso: string | undefined): string {
  if (!iso) return "—";
  try {
    return format(new Date(iso), "hh:mm a");
  } catch {
    return iso;
  }
}

export function ageFrom(dob: string): string {
  if (!dob) return "—";
  const birth = new Date(dob);
  if (Number.isNaN(birth.getTime())) return "—";
  const diff = Date.now() - birth.getTime();
  const years = Math.floor(diff / (365.25 * 24 * 3600 * 1000));
  return `${years}y`;
}

export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function todayInputValue(): string {
  // Matches the server's UTC "today" (the pod clock is UTC).
  return new Date().toISOString().slice(0, 10);
}
