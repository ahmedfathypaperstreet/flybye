import { supabase } from "@/integrations/supabase/client";
import {
  deleteMutation,
  enqueueMutation,
  getQueuedMutations,
  updateMutation,
  type QueuedMutation,
} from "./offlineCache";

const MAX_ATTEMPTS = 5;
const SEND_TIMEOUT_MS = 20_000;

export interface Message {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string;
  created_at: string;
  read_at: string | null;
}

type NewMessage = Pick<Message, "id" | "conversation_id" | "sender_id" | "body">;

/** A message that hasn't been delivered (yet). */
export interface OutgoingMessage extends NewMessage {
  /** Refused by the server. It's only tried again if the sender asks. */
  failed: boolean;
  /** How often sending it failed for a passing reason, such as no connection. */
  attempts: number;
}

export type QueueEvent =
  | { type: "changed" }
  /** Delivered. `message` is missing if an earlier try had already delivered it. */
  | { type: "sent"; conversationId: string; message: Message | null }
  | { type: "refused"; body: string }
  /** A change other than a message was given up on. */
  | { type: "dropped"; label: string };

const listeners = new Set<(e: QueueEvent) => void>();

export function onQueueEvent(fn: (e: QueueEvent) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function emit(e: QueueEvent) {
  listeners.forEach((l) => {
    try {
      l(e);
    } catch {
      /* listener error — ignore */
    }
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Messages: every message goes through the queue, so it survives a reload and
// messages arrive in the order they were written.
// ─────────────────────────────────────────────────────────────────────────────

/** Queue a message and try to send it now. */
export async function sendMessage(message: Omit<NewMessage, "id">) {
  // The id is chosen here, so that sending twice can't deliver it twice.
  await enqueueMutation({ kind: "message", payload: { ...message, id: crypto.randomUUID() } });
  emit({ type: "changed" });
  void flushMutationQueue();
}

const messageIn = (m: QueuedMutation) => m.payload as NewMessage;

const messagesIn = async (conversationId: string) =>
  (await getQueuedMutations()).filter(
    (m) => m.kind === "message" && messageIn(m).conversation_id === conversationId,
  );

/** The user's undelivered messages in a conversation, oldest first. */
export async function getOutbox(conversationId: string, userId: string): Promise<OutgoingMessage[]> {
  return (await messagesIn(conversationId))
    .filter((m) => messageIn(m).sender_id === userId)
    .map((m) => ({
      ...messageIn(m),
      id: messageIn(m).id ?? `queued-${m.id}`,
      failed: !!m.failed,
      attempts: m.attempts,
    }));
}

/** Try a refused message again. */
export async function retryMessage({ conversation_id, id }: OutgoingMessage) {
  const row = (await messagesIn(conversation_id)).find((m) => messageIn(m).id === id);
  if (!row) return;
  await updateMutation({ ...row, failed: false, attempts: 0 });
  emit({ type: "changed" });
  void flushMutationQueue();
}

/** Forget one undelivered message, or all of them in a conversation. */
export async function discardMessages(conversationId: string, id?: string) {
  for (const m of await messagesIn(conversationId)) {
    if (!id || messageIn(m).id === id) await deleteMutation(m.id!);
  }
  emit({ type: "changed" });
}

// ─────────────────────────────────────────────────────────────────────────────
// Other changes
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Convenience: queue an external API call routed through a Supabase Edge Function.
 *
 * Use this for any third-party integration that can be safely retried, e.g.
 * AeroDataBox flight enrichment (`edgeFunction: "enrich-flight"`).
 */
export async function queueEdgeCall(opts: {
  /** Name of the edge function, e.g. "enrich-flight". */
  edgeFunction: string;
  /** JSON body to POST. */
  body?: Record<string, unknown>;
  /** Friendly label used in toast messages, e.g. "Flight enrichment". */
  label: string;
}) {
  await enqueueMutation({
    kind: "edge-function",
    payload: {
      edgeFunction: opts.edgeFunction,
      body: opts.body ?? {},
      label: opts.label,
    },
  });
}

/** "retry": it may work later. "refused": the server said no, and will again. */
type Outcome = "applied" | "refused" | "retry";

function outcomeOf(error: { code?: string } | null, status: number): Outcome {
  if (!error) return "applied";
  // 401: signed out, or the session is being renewed. An answer without a code
  // isn't from the database, but from something in between.
  const temporary = !error.code || status < 400 || status >= 500 || [401, 408, 429].includes(status);
  return temporary ? "retry" : "refused";
}

async function applyMessage(message: NewMessage): Promise<Outcome> {
  // Airport wifi can swallow a request without ever answering.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), SEND_TIMEOUT_MS);
  try {
    const { data, error, status } = await supabase
      .from("messages")
      .insert(message)
      .select("id, conversation_id, sender_id, body, created_at, read_at")
      .abortSignal(abort.signal)
      .single();
    // An earlier try did arrive, but its answer was lost.
    const duplicate = error?.code === "23505";
    let outcome = duplicate ? "applied" : outcomeOf(error, status);
    // Only the saved message itself proves it arrived, not an empty answer.
    if (outcome === "applied" && !duplicate && data?.id !== message.id) outcome = "retry";
    if (outcome === "applied") {
      emit({ type: "sent", conversationId: message.conversation_id, message: duplicate ? null : data });
    }
    return outcome;
  } finally {
    clearTimeout(timer);
  }
}

/** Apply a single queued mutation against Supabase. */
async function applyMutation(m: QueuedMutation): Promise<Outcome> {
  try {
    switch (m.kind) {
      case "message":
        return await applyMessage(messageIn(m));
      case "flight-upsert": {
        const { error, status } = await supabase.from("flights").upsert(m.payload as never);
        return outcomeOf(error, status);
      }
      case "flight-delete": {
        const p = m.payload as { id: string };
        const { error, status } = await supabase.from("flights").delete().eq("id", p.id);
        return outcomeOf(error, status);
      }
      case "location-share": {
        const { error, status } = await supabase
          .from("location_shares")
          .upsert(m.payload as never, { onConflict: "user_id" });
        return outcomeOf(error, status);
      }
      case "edge-function": {
        const p = m.payload as { edgeFunction: string; body: Record<string, unknown> };
        const { error } = await supabase.functions.invoke(p.edgeFunction, { body: p.body });
        return error ? "retry" : "applied";
      }
      default:
        return "applied"; // unknown — drop it
    }
  } catch {
    return "retry";
  }
}

/** Friendly label for a dropped item — used in destructive toasts. */
function labelFor(m: QueuedMutation): string {
  switch (m.kind) {
    case "edge-function":
      return (m.payload as { label?: string }).label ?? "Background request";
    case "flight-upsert":
      return "Flight update";
    case "flight-delete":
      return "Flight deletion";
    case "location-share":
      return "Location share";
    default:
      return "Pending change";
  }
}

let flushing: Promise<number> | null = null;
let again = false;

/**
 * Drain the queue; resolves to how many changes were applied. Safe to call
 * repeatedly: only one flush runs at a time, and a call during it makes it go
 * round once more.
 */
export function flushMutationQueue(): Promise<number> {
  if (flushing) {
    again = true;
    return flushing;
  }
  flushing = (async () => {
    let applied = 0;
    do {
      again = false;
      if (!navigator.onLine) break;
      applied += await flushOnce();
    } while (again);
    return applied;
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

async function flushOnce(): Promise<number> {
  const queue = (await getQueuedMutations()).filter((m) => !m.failed);
  if (!queue.length) return 0;
  const { data } = await supabase.auth.getSession();
  const userId = data.session?.user.id;

  let applied = 0;
  const waiting = new Set<string>(); // conversations
  for (const m of queue) {
    if (m.kind === "message") {
      // Keep the order, and keep someone else's messages until they're back.
      if (waiting.has(messageIn(m).conversation_id) || messageIn(m).sender_id !== userId) continue;
      if (!messageIn(m).id) {
        // Queued by an older version of the site.
        m.payload = { ...messageIn(m), id: crypto.randomUUID() };
        await updateMutation(m);
      }
    }

    const outcome = await applyMutation(m);
    if (outcome === "applied") {
      await deleteMutation(m.id!);
      applied += 1;
    } else if (m.kind === "message") {
      // Never dropped: it stays in the chat until it's sent or deleted.
      const refused = outcome === "refused";
      if (!refused) waiting.add(messageIn(m).conversation_id);
      const kept = await updateMutation({ ...m, failed: refused, attempts: m.attempts + 1 });
      if (refused && kept) emit({ type: "refused", body: messageIn(m).body });
    } else if (outcome === "refused" || m.attempts + 1 >= MAX_ATTEMPTS) {
      await deleteMutation(m.id!);
      emit({ type: "dropped", label: labelFor(m) });
    } else {
      await updateMutation({ ...m, attempts: m.attempts + 1 });
    }
    emit({ type: "changed" });
  }
  return applied;
}
