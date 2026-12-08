import { cn } from "@/lib/utils";

// The one page frame (ported from Beacon): identical widths, header type and rhythm on
// every view. The title block flexes from a 26rem floor so a long subtitle wraps inside
// it; a control set too wide to share the row drops to its own line.
export function PageShell({
  title,
  subtitle,
  actions,
  wide = false,
  className,
  children,
}: {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  wide?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("mx-auto w-full space-y-5", wide ? "max-w-none" : "max-w-6xl", className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-[min(100%,26rem)] flex-1 basis-0">
            {typeof title === "string" ? <h1 className="text-2xl font-medium tracking-[-0.02em]">{title}</h1> : title}
            {subtitle && <div className="mt-1 text-[13px] text-muted-foreground">{subtitle}</div>}
          </div>
          {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      {children}
    </div>
  );
}
