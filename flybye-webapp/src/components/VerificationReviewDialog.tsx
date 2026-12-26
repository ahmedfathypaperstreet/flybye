/**
 * Admin only: shows one ID photo and records the decision.
 *
 * The photo is loaded through a signed URL that expires after a few minutes;
 * the `id-documents` bucket stays private. Storage rules and
 * `admin_review_verification` check on the server that the caller is an admin.
 */
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";

export type VerificationRequest =
  Database["public"]["Functions"]["admin_list_verifications"]["Returns"][number];

const PHOTO_URL_SECONDS = 300;
const MAX_REASON = 500;

const IDPhoto = ({ path, name }: { path: string; name: string }) => {
  const [zoomed, setZoomed] = useState(false);
  const [unreadable, setUnreadable] = useState(false);

  const { data: url, isError, isFetching, refetch } = useQuery({
    queryKey: ["admin", "id-photo", path],
    queryFn: async () => {
      const { data, error } = await supabase.storage
        .from("id-documents")
        .createSignedUrl(path, PHOTO_URL_SECONDS);
      if (error) throw error;
      return data.signedUrl;
    },
    retry: false,
    gcTime: 0,
    // A new URL would only reload the photo that's already on screen.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  if (!url || isError || unreadable) {
    return (
      <div className="flex min-h-48 flex-col items-center justify-center gap-3 rounded-xl border border-border bg-secondary p-6 text-center text-sm text-muted-foreground">
        {isFetching ? (
          <Loader2 className="h-6 w-6 animate-spin text-primary" aria-label="Loading ID photo" />
        ) : (
          <>
            <p>
              {unreadable
                ? "This photo can't be shown here. Some iPhone photos (HEIC) only open in Safari or after downloading."
                : "Couldn't load the ID photo. The file may be missing."}
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setUnreadable(false);
                  refetch();
                }}
              >
                Try again
              </Button>
              {unreadable && url && (
                <Button variant="outline" size="sm" asChild>
                  <a href={url} target="_blank" rel="noreferrer">
                    Open the file
                  </a>
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="max-h-[50vh] overflow-auto rounded-xl border border-border bg-secondary">
        <img
          src={url}
          alt={`ID submitted by ${name}`}
          referrerPolicy="no-referrer"
          onError={() => setUnreadable(true)}
          className={zoomed ? "w-[250%] max-w-none" : "mx-auto max-h-[50vh] object-contain"}
        />
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="gap-1.5"
        onClick={() => setZoomed(!zoomed)}
      >
        {zoomed ? <ZoomOut className="h-4 w-4" /> : <ZoomIn className="h-4 w-4" />}
        {zoomed ? "Fit" : "Zoom in"}
      </Button>
    </div>
  );
};

const VerificationReviewDialog = ({
  request,
  onClose,
  onChanged,
}: {
  request: VerificationRequest;
  onClose: () => void;
  onChanged: () => void;
}) => {
  const { toast } = useToast();
  const [step, setStep] = useState<"view" | "approved" | "rejected">("view");
  const [reason, setReason] = useState("");
  const name = request.display_name || request.email;

  const review = useMutation({
    mutationFn: async (decision: "approved" | "rejected") => {
      const { error } = await supabase.rpc("admin_review_verification", {
        p_request_id: request.id,
        p_decision: decision,
        p_document_url: request.document_url,
        p_current_status: request.status,
        ...(decision === "rejected" && { p_reason: reason.trim() }),
      });
      if (error) throw error;
    },
    onSuccess: (_data, decision) => {
      toast({
        title: decision === "approved" ? `${name} is verified` : `${name} was rejected`,
        duration: 2500, // it covers the buttons of the next review on small windows
      });
      onChanged();
      onClose();
    },
    onError: (error: { code?: string; message: string }) => {
      const stale = error.code === "P0002";
      toast({
        title: stale ? "This request changed since you opened it" : "Couldn't save your decision",
        description: stale ? "Open it again to see the latest version." : error.message,
        variant: "destructive",
      });
      if (stale) {
        onChanged();
        onClose();
      }
    },
  });

  return (
    <Dialog open onOpenChange={(open) => !open && !review.isPending && onClose()}>
      <DialogContent className="max-h-[95vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words pr-6">{name}</DialogTitle>
          <DialogDescription className="break-all">{request.email}</DialogDescription>
        </DialogHeader>

        <IDPhoto path={request.document_url} name={name} />

        {step === "view" && (
          <>
            {request.status === "rejected" && request.rejection_reason && (
              <p className="break-words text-sm text-muted-foreground">
                Rejected: {request.rejection_reason}
              </p>
            )}
            <DialogFooter className="gap-2 sm:gap-0">
              {request.status !== "rejected" && (
                <Button variant="outline" onClick={() => setStep("rejected")}>
                  Reject
                </Button>
              )}
              {request.status !== "approved" && (
                <Button onClick={() => setStep("approved")}>Approve</Button>
              )}
            </DialogFooter>
          </>
        )}

        {step === "approved" && (
          <>
            <p className="text-sm">
              Approve this ID? {name} gets the verified badge and can message other people.
            </p>
            <DialogFooter className="gap-2 sm:gap-0">
              <Button variant="outline" disabled={review.isPending} onClick={() => setStep("view")}>
                Back
              </Button>
              <Button disabled={review.isPending} onClick={() => review.mutate("approved")}>
                {review.isPending ? "Approving…" : "Confirm approval"}
              </Button>
            </DialogFooter>
          </>
        )}

        {step === "rejected" && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (reason.trim()) review.mutate("rejected");
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="rejection-reason">Reason for rejecting (the user sees this)</Label>
              <Textarea
                id="rejection-reason"
                autoFocus
                value={reason}
                maxLength={MAX_REASON}
                placeholder="The photo is too blurry to read. Please upload a clearer one."
                onChange={(e) => setReason(e.target.value)}
              />
              {request.status === "approved" && (
                <p className="text-sm text-muted-foreground">
                  {name} will lose the verified badge and won't be able to send messages.
                </p>
              )}
            </div>
            <DialogFooter className="gap-2 sm:gap-0">
              <Button
                type="button"
                variant="outline"
                disabled={review.isPending}
                onClick={() => setStep("view")}
              >
                Back
              </Button>
              <Button type="submit" variant="destructive" disabled={!reason.trim() || review.isPending}>
                {review.isPending ? "Rejecting…" : "Confirm rejection"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default VerificationReviewDialog;
