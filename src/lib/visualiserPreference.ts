export const VISUALISER_STORAGE_KEY = "ostrify:visualiser-mode";
export const VISUALISER_CHANGE_EVENT = "ostrify-visualiser-change";

export function readVisualiserPreference(): string {
  try {
    return window.localStorage.getItem(VISUALISER_STORAGE_KEY) ?? "circle";
  } catch {
    return "circle";
  }
}

export function writeVisualiserPreference(mode: string): void {
  try {
    window.localStorage.setItem(VISUALISER_STORAGE_KEY, mode);
  } catch {
    // The session can still use the selected mode without storage.
  }
  window.dispatchEvent(new Event(VISUALISER_CHANGE_EVENT));
}
