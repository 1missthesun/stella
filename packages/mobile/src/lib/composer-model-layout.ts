export function resolveComposerExpanded({
  expanded,
  dictationBelow,
  modelPickerShown,
  hasAttachments = false,
  hasQuotes = false,
}: {
  expanded: boolean;
  dictationBelow: boolean;
  modelPickerShown: boolean;
  hasAttachments?: boolean;
  hasQuotes?: boolean;
}): boolean {
  return (
    expanded ||
    dictationBelow ||
    hasAttachments ||
    hasQuotes ||
    modelPickerShown
  );
}
