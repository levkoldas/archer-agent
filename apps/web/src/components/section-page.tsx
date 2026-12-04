import type { ReactNode } from "react";

export function SectionPage({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <section className="section-stack page-section">
      <header className="page-heading">
        <span className="eyebrow">{eyebrow}</span>
        <h1>{title}</h1>
        <p>{description}</p>
      </header>
      {children ?? (
        <div className="empty-panel">
          <strong>Nothing to show yet</strong>
          <p>Content will appear here when it becomes available.</p>
        </div>
      )}
    </section>
  );
}
