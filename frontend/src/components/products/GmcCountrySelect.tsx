export const GMC_COUNTRIES = [
  ["US", "USA"], ["all", "All countries"], ["GB", "UK (GB)"],
  ["CA", "Canada"], ["AU", "Australia"], ["AE", "UAE"],
  ["KW", "Kuwait"], ["MX", "Mexico"], ["SA", "Saudi Arabia"],
] as const;

export function gmcCountryLabel(country: string) {
  return GMC_COUNTRIES.find(([code]) => code === country)?.[1] || country;
}

export default function GmcCountrySelect({ value, onChange, className }: { value: string; onChange: (country: string) => void; className?: string }) {
  return <select aria-label="GMC country" title="Show GMC status and issues for this country" value={value} onChange={event => onChange(event.target.value)} className={className || "max-w-[115px] rounded-lg border border-dark-border bg-dark-bg2 px-2 py-2 text-xs font-medium text-dark-text focus:outline-none focus:ring-2 focus:ring-indigo-400"}>
    {GMC_COUNTRIES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
  </select>;
}
