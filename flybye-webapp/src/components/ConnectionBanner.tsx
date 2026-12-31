import { motion, AnimatePresence } from "framer-motion";
import { CloudOff, RefreshCw, CheckCircle2, Wifi } from "lucide-react";
import { useEffect, useState } from "react";
import { useOnlineStatus } from "@/hooks/useOnlineStatus";
import { flushMutationQueue, onQueueEvent } from "@/lib/syncQueue";
import { getQueuedMutations } from "@/lib/offlineCache";
import { useToast } from "@/hooks/use-toast";

const RETRY_MS = 15_000;

/**
 * Persistent connection status pill — always visible in the corner.
 * Expands into a wider banner when offline / syncing / just-synced.
 */
const ConnectionBanner = () => {
  const online = useOnlineStatus();
  const { toast } = useToast();
  const [pending, setPending] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [justSynced, setJustSynced] = useState(false);

  // Say so when a message is refused, or the queue gives up on a change.
  useEffect(() => {
    return onQueueEvent((e) => {
      if (e.type === "refused") {
        const text = e.body.length > 80 ? `${e.body.slice(0, 80)}…` : e.body;
        toast({
          title: "This message can't be delivered",
          description: `“${text}”`,
          variant: "destructive",
        });
      } else if (e.type === "dropped") {
        toast({
          title: `${e.label} couldn't sync`,
          description: "Please try again.",
          variant: "destructive",
        });
      }
    });
  }, [toast]);

  // Track queued writes
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const q = await getQueuedMutations();
      if (!cancelled) setPending(q.filter((m) => !m.failed).length);
    };
    tick();
    const id = window.setInterval(tick, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [online, syncing]);

  // Flush when reconnecting
  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    (async () => {
      setSyncing(true);
      const applied = await flushMutationQueue();
      if (cancelled) return;
      setSyncing(false);
      if (applied > 0) {
        setJustSynced(true);
        window.setTimeout(() => setJustSynced(false), 2500);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [online]);

  // The browser can think it's online while nothing gets through (airport wifi),
  // so keep trying as long as something is waiting.
  useEffect(() => {
    if (!online || pending === 0) return;
    const id = window.setInterval(flushMutationQueue, RETRY_MS);
    return () => window.clearInterval(id);
  }, [online, pending]);

  // Mode determines visual state
  const mode: "offline" | "syncing" | "synced" | "online" = !online
    ? "offline"
    : syncing
      ? "syncing"
      : justSynced
        ? "synced"
        : "online";

  // Expanded banner shows for everything except the steady "online" state
  const expanded = mode !== "online";

  const palette: Record<typeof mode, string> = {
    offline: "bg-destructive/90 text-destructive-foreground",
    syncing: "bg-foreground/85 text-background",
    synced: "bg-primary/90 text-primary-foreground",
    online: "bg-card/85 text-foreground border border-border",
  };

  return (
    <div className="fixed top-0 inset-x-0 z-[200] pointer-events-none flex justify-center pt-1.5">
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={mode}
          initial={{ y: -16, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -16, opacity: 0 }}
          transition={{ duration: 0.18 }}
          className={`pointer-events-auto inline-flex items-center gap-2 rounded-full text-[11px] font-display font-semibold shadow-lg backdrop-blur ${palette[mode]} ${
            expanded ? "px-3 py-1.5" : "px-2.5 py-1"
          }`}
          role="status"
          aria-live="polite"
          aria-label={
            mode === "offline"
              ? `Offline${pending > 0 ? `, ${pending} change${pending === 1 ? "" : "s"} queued` : ""}`
              : mode === "syncing"
                ? `Syncing ${pending} pending change${pending === 1 ? "" : "s"}`
                : mode === "synced"
                  ? "Synced"
                  : "Online"
          }
        >
          {mode === "offline" && (
            <>
              <CloudOff className="w-3.5 h-3.5" />
              Offline ·{" "}
              {pending > 0
                ? `${pending} change${pending === 1 ? "" : "s"} queued`
                : "showing cached data"}
            </>
          )}
          {mode === "syncing" && (
            <>
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              Syncing {pending} change{pending === 1 ? "" : "s"}…
            </>
          )}
          {mode === "synced" && (
            <>
              <CheckCircle2 className="w-3.5 h-3.5" />
              Synced
            </>
          )}
          {mode === "online" && (
            <>
              <Wifi className="w-3 h-3 text-primary" />
              <span className="sr-only">Online</span>
              <span aria-hidden="true" className="tracking-wide">Online</span>
            </>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
};

export default ConnectionBanner;
