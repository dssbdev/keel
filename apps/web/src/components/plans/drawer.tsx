import Link from "next/link";
import { IconClose } from "@/components/icons";
import { EscClose } from "@/components/plans/esc-close";

// The right-hand drawer for one bill or one goal, URL-driven (?bill=ID, ?goal=ID), after
// Beacon's task panel: server-rendered, the overlay and the cross close it by dropping the
// param, Esc does too. Used by Bills and Plans.

export function Drawer({ closeHref, label, icon, title, children }: { closeHref: string; label: string; icon?: React.ReactNode; title: React.ReactNode; children: React.ReactNode }) {
  return (
    <>
      <Link href={closeHref} scroll={false} aria-label="Close" className="overlay-enter fixed inset-0 z-[80] bg-black/25" />
      <aside role="dialog" aria-label={label} className="panel-enter fixed inset-y-0 right-0 z-[85] flex w-full max-w-[520px] flex-col overflow-y-auto bg-card pb-[env(safe-area-inset-bottom,0px)] shadow-pop">
        <div className="sticky top-0 z-10 flex items-center gap-3 bg-card px-5 py-3 shadow-[0_1px_0_var(--border)]">
          {icon}
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-medium tracking-[-0.01em]">{title}</h2>
          <Link href={closeHref} scroll={false} aria-label="Close" data-tip="Close (Esc)" className="ui-icon-btn -mr-2">
            <IconClose className="size-4" />
          </Link>
        </div>
        <div className="space-y-6 px-5 pb-8 pt-4">{children}</div>
      </aside>
      <EscClose href={closeHref} />
    </>
  );
}

/** A titled block inside the drawer. */
export function DrawerSection({ id, title, right, children }: { id?: string; title: React.ReactNode; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="ui-section-label">{title}</h3>
        {right && <div className="ml-auto flex items-center gap-2">{right}</div>}
      </div>
      {children}
    </section>
  );
}
