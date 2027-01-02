import Link from "next/link";
import { adminOversightEnabled, firmsEnabled, qboSetupEnabled, recipientRecordsEnabled } from "@/lib/feature-flags";

const LINKS = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/queue", label: "Review ledger" },
  { href: "/admin/engagements", label: "Engagements" },
  { href: "/admin/payments", label: "Payments" },
  { href: "/admin/drafts", label: "Unfinished intakes" },
  { href: "/admin/exports", label: "Accountant files" },
  { href: "/admin/settings", label: "Settings" },
  { href: "/admin/sessions", label: "Sessions" },
];

export function AdminNav({ current }: { current?: string }) {
  if (!adminOversightEnabled()) {
    return null;
  }
  const links = [
    ...LINKS,
    ...(firmsEnabled() ? [{ href: "/admin/commissions", label: "Commissions" }] : []),
    ...(qboSetupEnabled()
      ? [
          { href: "/admin/quickbooks", label: "QuickBooks" },
          { href: "/admin/agents", label: "Canaan agents" },
          ...(firmsEnabled() ? [{ href: "/admin/firms", label: "Agent firms" }] : []),
        ]
      : []),
    ...(recipientRecordsEnabled() ? [{ href: "/admin/recipient", label: "Recipient records" }] : []),
  ];
  return (
    <nav className="mt-6 flex flex-wrap gap-2" aria-label="Admin">
      {links.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          className={`status-pill min-h-11 ${
            current === link.href ? "bg-forest text-cream" : "border border-line bg-white text-muted"
          }`}
        >
          {link.label}
        </Link>
      ))}
    </nav>
  );
}
