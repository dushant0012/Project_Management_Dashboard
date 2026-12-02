/* The TDO OS logo, used in the sidebar (30px) and on the login page (40px). */
export default function TdoLogo({ size = 30 }: { size?: number }) {
  const large = size >= 40;
  return <span className={`flex shrink-0 items-center justify-center bg-gradient-to-br from-indigo-500 to-violet-500 ${large ? "rounded-xl" : "rounded-lg"}`} style={{ width: size, height: size }}>
    <svg width={large ? 18 : 14} height={large ? 18 : 14} fill="none" stroke="white" strokeWidth="2" viewBox="0 0 24 24" aria-hidden>
      <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
    </svg>
  </span>;
}
