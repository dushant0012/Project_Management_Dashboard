/** React-free rules shared by the combo and its regression tests. */
export type ComboLogicOption = {
  value: string;
  label: string;
  group?: string;
  removable?: boolean;
  editable?: boolean;
};

export function filterComboOptions<T extends ComboLogicOption>(options: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  return q ? options.filter(option => option.label.toLowerCase().includes(q)) : options;
}

export function pendingComboCreation(options: ComboLogicOption[], query: string, canCreate: boolean): string {
  const typed = query.trim().replace(/\s+/g, " ");
  if (!typed || !canCreate) return "";
  return options.some(option => option.label.toLowerCase() === typed.toLowerCase()) ? "" : typed;
}

/** Headings follow the caller's ordering and only accompany surviving rows. */
export function comboGroupHeading(options: ComboLogicOption[], index: number): string | undefined {
  const group = options[index]?.group;
  return group && group !== options[index - 1]?.group ? group : undefined;
}

export function comboOptionControls(option: ComboLogicOption, canDelete: boolean, canRename: boolean) {
  return { removable: canDelete && Boolean(option.removable), editable: canRename && Boolean(option.editable) };
}

export function comboEnterAction(
  matches: ComboLogicOption[], pending: string, active: number,
  preferCreateOnEnter = false, navigated = false,
): { kind: "select"; value: string } | { kind: "create" } | null {
  if (preferCreateOnEnter && pending && !navigated) return { kind: "create" };
  if (active < matches.length) return { kind: "select", value: matches[active].value };
  return pending ? { kind: "create" } : null;
}
