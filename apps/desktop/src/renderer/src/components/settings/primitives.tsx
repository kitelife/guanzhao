import type { ReactNode } from "react";

export function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 || value >= 10 ? 0 : 1)} ${units[unit]}`;
}

export function SectionHead({ title, desc }: { title: string; desc: string }) {
  return (
    <div className="settings-section-head">
      <h3>{title}</h3>
      <p>{desc}</p>
    </div>
  );
}

export function Field({
  id,
  label,
  help,
  children,
}: {
  id?: string;
  label: ReactNode;
  help?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="settings-field">
      <div className="settings-field-label">
        {id ? <label htmlFor={id}>{label}</label> : <span>{label}</span>}
        {help ? <span className="help">{help}</span> : null}
      </div>
      <div className="settings-control">{children}</div>
    </div>
  );
}
