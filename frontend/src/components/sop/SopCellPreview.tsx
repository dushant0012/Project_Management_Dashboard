export function SopCellPreview({ value, list = false }: { value?: string | null; list?: boolean }) {
  if (!value) return null;
  const preview = list ? value.split(/\r?\n/).map(item => item.trim()).filter(Boolean).join(" · ") : value;
  return <span className="block max-w-full truncate" title={value}>{preview}</span>;
}
