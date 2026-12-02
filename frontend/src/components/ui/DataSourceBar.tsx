import { Fragment } from "react";

export default function DataSourceBar({ parts }: { parts: string[] }) {
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-dark-text3">
      <span className="font-semibold">Source:</span>
      {parts.map((p, i) => (
        <Fragment key={p}>
          {i > 0 && <span aria-hidden>·</span>}
          <span>{p}</span>
        </Fragment>
      ))}
    </div>
  );
}
