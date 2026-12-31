import { useState, useEffect, useRef, useCallback } from "react";
import { motion } from "framer-motion";
import { AlertCircle, ArrowLeft, Clock, Send, Lock } from "lucide-react";
import { useParams, useNavigate } from "react-router-dom";
import { avatarSrc } from "@/lib/avatar";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useVerificationStatus } from "@/hooks/useVerificationStatus";
import { useMyAirport } from "@/hooks/useMyAirport";
import { useOnlineStatus } from "@/hooks/useOnlineStatus";
import { useOutbox } from "@/hooks/useOutbox";
import { useUnread } from "@/hooks/useUnread";
import Navbar from "@/components/Navbar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import LocationShareCard from "@/components/LocationShareCard";
import ReportBlockMenu from "@/components/ReportBlockMenu";
import { cacheMessages, getCachedMessages } from "@/lib/offlineCache";
import {
  discardMessages,
  onQueueEvent,
  retryMessage,
  sendMessage,
  type Message,
  type OutgoingMessage,
} from "@/lib/syncQueue";

const MAX_LENGTH = 4000; // the database's limit
const RETRY_MS = 15_000;

/** Adds new and changed messages. Read stays read, even if an older answer arrives late. */
const merge = (known: Message[], changes: Message[]) => {
  const byId = new Map(known.map((m) => [m.id, m]));
  for (const m of changes) {
    byId.set(m.id, { ...m, read_at: m.read_at ?? byId.get(m.id)?.read_at ?? null });
  }
  return [...byId.values()].sort((x, y) => x.created_at.localeCompare(y.created_at));
};

interface ConversationInfo {
  id: string;
  otherId: string;
  otherProfile: {
    display_name: string | null;
    avatar_url: string | null;
    current_airport: string | null;
  } | null;
}

const Chat = () => {
  const { conversationId } = useParams<{ conversationId: string }>();
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id;
  const { verified } = useVerificationStatus();
  const myAirport = useMyAirport({ orHome: false });
  const online = useOnlineStatus();
  const outbox = useOutbox(conversationId, userId);
  const { refresh: refreshUnread } = useUnread();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [messages, setMessages] = useState<Message[]>([]);
  const [conversation, setConversation] = useState<ConversationInfo | null>(null);
  const [newMessage, setNewMessage] = useState("");
  const [visible, setVisible] = useState(document.visibilityState !== "hidden");
  const [loading, setLoading] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const arrived = useRef<string[]>([]); // ids of messages that came in live
  const [attempt, setAttempt] = useState(0); // goes up to try a failed request again

  const add = useCallback((message: Message) => {
    arrived.current.push(message.id);
    setMessages((prev) => merge(prev, [message]));
  }, []);

  useEffect(() => {
    if (!authLoading && !user) navigate("/login");
  }, [user, authLoading, navigate]);

  // Fetch conversation + other participant's profile; again when back online.
  useEffect(() => {
    if (!userId || !conversationId || !online) return;
    let cancelled = false;
    let timer: number | undefined;
    const fetchConversation = async () => {
      const { data: conv, error } = await supabase
        .from("conversations")
        .select("id, user_a_id, user_b_id")
        .eq("id", conversationId)
        .maybeSingle();

      // No answer doesn't mean there's no conversation.
      if (cancelled) return;
      if (error) {
        timer = window.setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
        return;
      }
      if (!conv) {
        cacheMessages(conversationId, []);
        toast({ title: "Conversation not found", variant: "destructive" });
        navigate("/matches");
        return;
      }

      const otherId = conv.user_a_id === userId ? conv.user_b_id : conv.user_a_id;
      const { data: profile } = await supabase
        .from("profiles")
        .select("display_name, avatar_url, current_airport")
        .eq("id", otherId)
        .maybeSingle();

      if (!cancelled) setConversation({ id: conv.id, otherId, otherProfile: profile });
    };
    fetchConversation();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [userId, conversationId, online, attempt, navigate, toast]);

  const fetchMessages = useCallback(async () => {
    if (!conversationId || !navigator.onLine) return;
    const before = arrived.current.length;
    const { data } = await supabase
      .from("messages")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false }); // the newest, if there are too many
    if (!data) return;
    // Anything else is gone, e.g. hidden by a block, unless it just came in.
    const keep = new Set([...data.map((m) => m.id), ...arrived.current.slice(before)]);
    setMessages((prev) => merge(prev, data).filter((m) => keep.has(m.id)));
    if (!data.length) cacheMessages(conversationId, []);
  }, [conversationId]);

  // Show the offline copy first, then refresh from the network.
  useEffect(() => {
    if (!conversationId) return;
    let cancelled = false;
    (async () => {
      const cached = (await getCachedMessages<Message>(conversationId))
        // Older versions of the site also stored messages that weren't sent.
        .filter((m) => !m.id.startsWith("pending-"));
      if (cancelled) return;
      if (cached.length) {
        setMessages((prev) => merge(cached, prev));
        setLoading(false);
      }
      await fetchMessages();
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [conversationId, fetchMessages]);

  useEffect(() => {
    if (conversationId && messages.length) cacheMessages(conversationId, messages);
  }, [conversationId, messages]);

  // Live: new messages, and "read" on the ones already here.
  useEffect(() => {
    if (!conversationId) return;
    const onChange = (payload: { new: unknown }) => add(payload.new as Message);
    const filter = {
      schema: "public",
      table: "messages",
      filter: `conversation_id=eq.${conversationId}`,
    };
    const channel = supabase
      .channel(`messages:${conversationId}`)
      .on("postgres_changes", { event: "INSERT", ...filter }, onChange)
      .on("postgres_changes", { event: "UPDATE", ...filter }, onChange)
      .subscribe((status) => {
        // Also after a lost connection: catch up on what was missed.
        if (status === "SUBSCRIBED") fetchMessages();
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [conversationId, fetchMessages, add]);

  // A queued message was delivered.
  useEffect(
    () =>
      onQueueEvent((e) => {
        if (e.type !== "sent" || e.conversationId !== conversationId) return;
        if (e.message) add(e.message);
        else fetchMessages();
      }),
    [conversationId, fetchMessages, add],
  );

  // Is anyone looking? Messages only count as read if so.
  useEffect(() => {
    const onVisibility = () => {
      const now = document.visibilityState === "visible";
      setVisible(now);
      if (now) fetchMessages();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [fetchMessages]);

  // The newest one, so that a message arriving meanwhile is marked too.
  const unreadId = messages.filter((m) => m.sender_id !== userId && !m.read_at).pop()?.id;
  useEffect(() => {
    if (!userId || !conversationId || !visible || !online || !unreadId) return;
    let timer: number | undefined;
    let cancelled = false;
    (async () => {
      const { error } = await supabase.rpc("mark_conversation_read", { conv: conversationId });
      if (!error) {
        refreshUnread();
        fetchMessages();
      } else if (!cancelled) {
        timer = window.setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
      }
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [userId, conversationId, visible, online, unreadId, attempt, refreshUnread, fetchMessages]);

  // Everything to show: delivered messages, then the ones still waiting.
  const delivered = new Set(messages.map((m) => m.id));
  const waiting = outbox.filter((m) => !delivered.has(m.id));

  // Always show the newest message, and whether it was sent
  const count = messages.length + waiting.length;
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [count]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = newMessage.trim();
    if (!body || !userId || !conversationId) return;
    setNewMessage("");
    await sendMessage({ conversation_id: conversationId, sender_id: userId, body });
  };

  const handleBlocked = () => {
    if (conversationId) {
      cacheMessages(conversationId, []);
      discardMessages(conversationId);
    }
    navigate("/matches");
  };

  if (authLoading || !user) return null;

  const otherName = conversation?.otherProfile?.display_name || "Professional";
  const otherAvatar = avatarSrc(conversation?.otherProfile?.avatar_url);
  const otherAirport = conversation?.otherProfile?.current_airport ?? null;

  return (
    <div className="h-dvh bg-background flex flex-col">
      <Navbar />

      {/* Chat header */}
      <div className="fixed top-[57px] left-0 right-0 z-40 bg-card border-b border-border">
        <div className="container mx-auto max-w-2xl px-4 py-3 flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate("/matches")}>
            <ArrowLeft className="w-5 h-5" />
          </Button>
          <div className="w-9 h-9 rounded-full bg-secondary flex items-center justify-center overflow-hidden shrink-0">
            {otherAvatar ? (
              <img src={otherAvatar} alt="" className="w-full h-full object-cover" />
            ) : (
              <span className="text-sm font-display font-bold text-muted-foreground">
                {otherName[0].toUpperCase()}
              </span>
            )}
          </div>
          <div className="min-w-0">
            <p className="font-display font-semibold text-foreground truncate text-sm">{otherName}</p>
            {otherAirport && (
              <p className="text-xs text-muted-foreground">{otherAirport}</p>
            )}
          </div>
          {conversation && (
            <ReportBlockMenu
              otherId={conversation.otherId}
              otherName={otherName}
              onBlocked={handleBlocked}
              className="ml-auto"
            />
          )}
        </div>
      </div>

      {/* Messages area */}
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto pt-[130px] pb-24 px-4"
      >
        <div className="container mx-auto max-w-2xl space-y-3">
          {conversation && (
            <LocationShareCard
              otherUserId={conversation.otherId}
              myAirport={myAirport}
            />
          )}
          {loading ? (
            <div className="flex items-center justify-center py-16">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : count === 0 ? (
            <div className="text-center py-16">
              <p className="text-muted-foreground text-sm [overflow-wrap:anywhere]">
                No messages yet. Say hello to {otherName}! 👋
              </p>
            </div>
          ) : (
            <>
              {messages.map((msg) => {
                const isMe = msg.sender_id === user.id;
                return (
                  <Bubble key={msg.id} isMe={isMe} body={msg.body}>
                    {new Date(msg.created_at).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                    {isMe && (msg.read_at ? " · Read" : " · Sent")}
                  </Bubble>
                );
              })}
              {waiting.map((msg) => (
                <Bubble key={msg.id} isMe waiting body={msg.body}>
                  <DeliveryStatus message={msg} online={online} />
                </Bubble>
              ))}
            </>
          )}
        </div>
      </div>

      {/* Message input — gated on verification */}
      <div className="fixed bottom-0 left-0 right-0 bg-card border-t border-border">
        {verified ? (
          <form
            onSubmit={handleSend}
            className="container mx-auto max-w-2xl px-4 py-3 flex items-center gap-2"
          >
            <Input
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              placeholder="Type a message…"
              className="flex-1"
              maxLength={MAX_LENGTH}
              autoComplete="off"
            />
            <Button type="submit" size="icon" disabled={!newMessage.trim()} aria-label="Send">
              <Send className="w-4 h-4" />
            </Button>
          </form>
        ) : (
          <div className="container mx-auto max-w-2xl px-4 py-3 flex items-center justify-between gap-3">
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Lock className="w-4 h-4" />
              Verify your ID to message.
            </p>
            <Button size="sm" onClick={() => navigate("/profile")}>
              Verify
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};

const Bubble = ({
  isMe,
  waiting,
  body,
  children,
}: {
  isMe: boolean;
  waiting?: boolean;
  body: string;
  children: React.ReactNode;
}) => (
  <motion.div
    initial={{ opacity: 0, y: 8 }}
    animate={{ opacity: 1, y: 0 }}
    className={`flex ${isMe ? "justify-end" : "justify-start"}`}
  >
    <div
      className={`max-w-[75%] rounded-2xl px-4 py-2.5 text-sm ${
        waiting
          ? "bg-secondary text-foreground border border-dashed border-primary/50 rounded-br-md"
          : isMe
            ? "bg-primary text-primary-foreground rounded-br-md"
            : "bg-secondary text-foreground rounded-bl-md"
      }`}
    >
      {/* "anywhere" breaks long links and words that would leave the bubble. */}
      <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        {body}
      </p>
      <div
        className={`text-[10px] mt-1 ${
          isMe && !waiting ? "text-primary-foreground/60" : "text-muted-foreground"
        }`}
      >
        {children}
      </div>
    </div>
  </motion.div>
);

const DeliveryStatus = ({ message, online }: { message: OutgoingMessage; online: boolean }) => {
  const remove = (
    <button
      type="button"
      className="underline"
      onClick={() => discardMessages(message.conversation_id, message.id)}
    >
      Delete
    </button>
  );
  if (message.failed) {
    return (
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="flex items-center gap-1 text-destructive font-medium">
          <AlertCircle className="w-3.5 h-3.5" />
          Not delivered
        </span>
        <button type="button" className="underline" onClick={() => retryMessage(message)}>
          Try again
        </button>
        {remove}
      </span>
    );
  }
  const sending = online && message.attempts === 0;
  return (
    <span className={`flex flex-wrap items-center gap-x-3 gap-y-1 ${sending ? "" : "text-xs"}`}>
      <span className="flex items-center gap-1">
        <Clock className="w-3 h-3 shrink-0" />
        {sending
          ? "Sending…"
          : online
            ? "Not sent yet. Trying again…"
            : "Not sent yet. Will send when you're back online"}
      </span>
      {!sending && remove}
    </span>
  );
};

export default Chat;
