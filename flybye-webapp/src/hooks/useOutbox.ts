import { useEffect, useState } from "react";
import { getOutbox, onQueueEvent, type OutgoingMessage } from "@/lib/syncQueue";

/** The user's messages in a conversation that haven't been delivered yet. */
export function useOutbox(conversationId?: string, userId?: string): OutgoingMessage[] {
  const [outbox, setOutbox] = useState<OutgoingMessage[]>([]);

  useEffect(() => {
    if (!conversationId || !userId) return;
    let active = true;
    const load = async () => {
      const rows = await getOutbox(conversationId, userId);
      if (active) setOutbox(rows);
    };
    load();
    const stop = onQueueEvent((e) => {
      if (e.type === "changed") load();
    });
    return () => {
      active = false;
      stop();
    };
  }, [conversationId, userId]);

  return outbox;
}
