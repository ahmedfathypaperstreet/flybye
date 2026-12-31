import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { UnreadContext } from "@/hooks/useUnread";

// In case the live connection drops, which browsers do to background tabs.
const POLL_MS = 60_000;
// Long enough for an open chat to mark a new message read before it's counted.
const SETTLE_MS = 600;

/** Counts unread messages on every page, and shows the total in the tab title. */
const UnreadProvider = ({ children }: { children: ReactNode }) => {
  const { user } = useAuth();
  const userId = user?.id;
  const [counts, setCounts] = useState<Record<string, number>>({});
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    if (!userId) {
      setCounts({});
      return;
    }
    const { data, error } = await supabase.rpc("unread_counts");
    // Offline: keep the last count. A newer request knows better.
    if (error || request !== latest.current) return;
    const next = Object.fromEntries((data ?? []).map((r) => [r.conversation_id, r.unread]));
    setCounts((prev) => {
      const ids = Object.keys(next);
      const same = ids.length === Object.keys(prev).length && ids.every((id) => prev[id] === next[id]);
      return same ? prev : next;
    });
  }, [userId]);

  useEffect(() => {
    refresh();
    if (!userId) return;

    let timer: number | undefined;
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, SETTLE_MS);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") soon();
    };

    // The database only passes on messages from the user's own conversations.
    const channel = supabase
      .channel(`unread:${userId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, soon)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages" }, soon)
      .subscribe();
    const poll = window.setInterval(refresh, POLL_MS);
    window.addEventListener("online", soon);
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      window.clearTimeout(timer);
      window.clearInterval(poll);
      window.removeEventListener("online", soon);
      document.removeEventListener("visibilitychange", onVisible);
      supabase.removeChannel(channel);
    };
  }, [userId, refresh]);

  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);

  useEffect(() => {
    const title = document.title.replace(/^\(\d+\+?\) /, "");
    document.title = total > 0 ? `(${total > 99 ? "99+" : total}) ${title}` : title;
  }, [total]);

  const value = useMemo(() => ({ counts, total, refresh }), [counts, total, refresh]);
  return <UnreadContext.Provider value={value}>{children}</UnreadContext.Provider>;
};

export default UnreadProvider;
