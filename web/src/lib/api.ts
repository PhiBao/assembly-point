import type { DrillCatalogEntry, DrillRunView, HouseholdView } from "@shared/types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, "network_error", "Could not reach the house. Check your connection and try again.");
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON response */
  }
  if (!res.ok) {
    const code = data?.error?.code ?? `http_${res.status}`;
    const message = data?.error?.message ?? "Something went wrong. Please try again.";
    throw new ApiError(res.status, code, message);
  }
  return data as T;
}

export const api = {
  health: () => request<{ ok: boolean; commit: string }>("/api/health"),
  household: () => request<HouseholdView>("/api/household"),
  drills: () => request<{ drills: DrillCatalogEntry[] }>("/api/drills"),
  runDrill: (key: string) => request<DrillRunView>(`/api/drills/${encodeURIComponent(key)}/run`, { method: "POST" }),
  latestRun: (key: string) => request<DrillRunView>(`/api/drills/${encodeURIComponent(key)}/latest`),
};
