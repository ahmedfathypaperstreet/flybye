import { createContext, useContext } from "react";

export interface Unread {
  /** Unread messages per conversation id; conversations without any are left out. */
  counts: Record<string, number>;
  total: number;
  /** Count again, e.g. after marking a conversation read. */
  refresh: () => void;
}

export const UnreadContext = createContext<Unread>({ counts: {}, total: 0, refresh: () => {} });

export const useUnread = () => useContext(UnreadContext);
