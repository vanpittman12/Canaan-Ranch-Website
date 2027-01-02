import type { RecipientWarning } from "@/lib/recipient/types";

export function RecipientWarnings({ warnings }: { warnings: RecipientWarning[] }) {
  if (warnings.length === 0) {
    return null;
  }
  return (
    <section className="surface-card mt-6 border-terracotta">
      <h2 className="type-h2 text-forest">Please check these items</h2>
      <p className="mt-2 text-sm text-muted">These are warnings only. You can still save the records.</p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
        {warnings.map((warning) => (
          <li key={`${warning.code}-${warning.permitId}-${warning.message}`}>{warning.message}</li>
        ))}
      </ul>
    </section>
  );
}
