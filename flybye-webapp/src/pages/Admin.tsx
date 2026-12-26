/**
 * Admin page: review ID verification requests.
 *
 * Hiding this page is not what protects it. The database functions and storage
 * rules in supabase/migrations/20261226000000_admin_verification.sql refuse
 * anyone who isn't in the `admins` table.
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Loader2, Search } from "lucide-react";
import { Navigate } from "react-router-dom";
import Navbar from "@/components/Navbar";
import VerificationReviewDialog, {
  type VerificationRequest,
} from "@/components/VerificationReviewDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import NotFound from "./NotFound";

const PAGE_LIMIT = 100; // same as in admin_list_verifications

const STATUS = {
  pending: { label: "Pending", pill: "bg-accent/15 text-accent border-accent/30" },
  approved: { label: "Approved", pill: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30" },
  rejected: { label: "Rejected", pill: "bg-destructive/15 text-red-400 border-destructive/30" },
};
type Status = keyof typeof STATUS;

const ErrorMessage = ({ text, onRetry }: { text: string; onRetry: () => void }) => (
  <div role="alert" className="py-16 text-center">
    <p className="text-muted-foreground">{text}</p>
    <Button variant="outline" className="mt-4" onClick={onRetry}>
      Try again
    </Button>
  </div>
);

const Requests = ({ userId }: { userId: string }) => {
  const [status, setStatus] = useState<Status | "all">("all");
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<VerificationRequest | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => setSearch(input.trim()), 300);
    return () => window.clearTimeout(id);
  }, [input]);

  const { data: requests, isError, refetch } = useQuery({
    queryKey: ["admin", "verifications", userId, status, search],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("admin_list_verifications", {
        ...(status !== "all" && { p_status: status }),
        ...(search && { p_search: search }),
      });
      if (error) throw error;
      return data;
    },
    gcTime: 0,
  });

  return (
    <>
      <div className="mb-6 flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search by email or name"
            placeholder="Search by email or name"
            className="pl-9"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </div>
        <Select value={status} onValueChange={(v) => setStatus(v as Status | "all")}>
          <SelectTrigger className="sm:w-44" aria-label="Status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            {Object.entries(STATUS).map(([value, { label }]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {isError ? (
        <ErrorMessage text="Couldn't load the requests." onRetry={refetch} />
      ) : !requests ? (
        <Loader2 className="mx-auto my-16 h-6 w-6 animate-spin text-primary" aria-label="Loading requests" />
      ) : requests.length === 0 ? (
        <p className="py-16 text-center text-muted-foreground">
          {search || status !== "all"
            ? "No requests match. People only appear here after they upload an ID."
            : "No verification requests yet."}
        </p>
      ) : (
        <ul className="space-y-3">
          {requests.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-border bg-card p-4"
            >
              <div className="min-w-0 flex-1 basis-52">
                <p className="truncate font-display font-semibold">{r.display_name || "No name"}</p>
                <p className="truncate text-sm text-muted-foreground" title={r.email}>
                  {r.email}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Submitted {format(new Date(r.submitted_at), "MMM d, yyyy, h:mm a")}
                </p>
              </div>
              <span
                className={`rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS[r.status as Status]?.pill ?? ""}`}
              >
                {STATUS[r.status as Status]?.label ?? r.status}
              </span>
              <Button
                size="sm"
                variant={r.status === "pending" ? "default" : "outline"}
                aria-label={`${r.status === "pending" ? "Review" : "View"} ${r.email}`}
                onClick={() => setOpen(r)}
              >
                {r.status === "pending" ? "Review" : "View"}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {requests?.length === PAGE_LIMIT && (
        <p className="mt-4 text-center text-sm text-muted-foreground">
          Showing the first {PAGE_LIMIT}. Search or filter to find others.
        </p>
      )}

      {open && (
        <VerificationReviewDialog
          key={open.id}
          request={open}
          onClose={() => setOpen(null)}
          onChanged={refetch}
        />
      )}
    </>
  );
};

const Admin = () => {
  const { user, loading } = useAuth();
  const { data: isAdmin, isError, refetch } = useQuery({
    queryKey: ["admin", "is-admin", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("is_admin");
      if (error) throw error;
      return data;
    },
    gcTime: 0,
  });

  if (!loading && !user) return <Navigate to="/login?next=/admin" replace />;
  if (isAdmin === false) return <NotFound />;

  return (
    <div className="min-h-screen bg-background">
      <Navbar />
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-24">
        {isError ? (
          <ErrorMessage text="Couldn't check your access." onRetry={refetch} />
        ) : !isAdmin ? (
          <Loader2 className="mx-auto my-16 h-6 w-6 animate-spin text-primary" aria-label="Loading" />
        ) : (
          <>
            <h1 className="mb-2 text-3xl font-bold">ID verification</h1>
            <p className="mb-8 text-muted-foreground">
              Check each ID, then approve it or reject it with a reason.
            </p>
            <Requests key={user!.id} userId={user!.id} />
          </>
        )}
      </div>
    </div>
  );
};

export default Admin;
