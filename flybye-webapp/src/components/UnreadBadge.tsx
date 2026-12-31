import { cn } from "@/lib/utils";

const UnreadBadge = ({ count, className }: { count: number; className?: string }) =>
  count > 0 ? (
    <span
      className={cn(
        "inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full shrink-0 bg-primary text-primary-foreground text-[11px] font-semibold leading-none",
        className,
      )}
    >
      {count > 99 ? "99+" : count}
      <span className="sr-only"> unread</span>
    </span>
  ) : null;

export default UnreadBadge;
