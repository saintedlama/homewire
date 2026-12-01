import type { ProfileDay, ScheduleTemplate } from "../types";

export const CUSTOM_TEMPLATES_STORAGE_KEY = "homewire.custom_templates.v1";

function writeCustomTemplates(items: ScheduleTemplate[]): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(CUSTOM_TEMPLATES_STORAGE_KEY, JSON.stringify(items));
}

export function listCustomTemplates(): ScheduleTemplate[] {
  if (typeof window === "undefined") return [];
  const raw = window.localStorage.getItem(CUSTOM_TEMPLATES_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof (item as { id?: unknown }).id === "string" &&
          typeof (item as { name?: unknown }).name === "string" &&
          Array.isArray((item as { days?: unknown }).days)
      )
      .map((item) => ({
        id: item.id as string,
        name: item.name as string,
        description: typeof item.description === "string" ? item.description : "",
        days: item.days as ProfileDay[],
        created_at: typeof item.created_at === "string" ? item.created_at : null,
      }));
  } catch {
    return [];
  }
}

export function createCustomTemplate(input: {
  name: string;
  description: string;
  days: ProfileDay[];
}): ScheduleTemplate {
  const name = input.name.trim();
  if (!name) {
    throw new Error("Template name is required.");
  }
  const idSuffix =
    typeof window !== "undefined" && typeof window.crypto?.randomUUID === "function"
      ? window.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);

  const created: ScheduleTemplate = {
    id: `custom-${idSuffix}`,
    name,
    description: input.description.trim(),
    days: input.days,
    created_at: new Date().toISOString(),
  };

  const existing = listCustomTemplates();
  writeCustomTemplates([...existing, created]);
  return created;
}

export function deleteCustomTemplate(templateId: string): boolean {
  const existing = listCustomTemplates();
  const next = existing.filter((t) => t.id !== templateId);
  if (next.length === existing.length) return false;
  writeCustomTemplates(next);
  return true;
}
