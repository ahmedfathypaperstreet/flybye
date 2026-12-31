import { useState } from "react";
import { Ban, Flag, MoreHorizontal } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";

// Keep the reasons and wording the same as the mobile app:
// flybye-app/lib/features/profile/widgets/report_block_sheet.dart
const REASONS = [
  "Spam or scam",
  "Harassment or threats",
  "Inappropriate content",
  "Fake or impersonation",
  "Other",
];

interface Props {
  otherId: string;
  otherName: string;
  /** Called once the block is saved. */
  onBlocked: () => void;
  className?: string;
}

/** The "⋯" menu with Report and Report and block, and the form both open. */
const ReportBlockMenu = ({ otherId, otherName, onBlocked, className }: Props) => {
  const { user } = useAuth();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [details, setDetails] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // The report was saved but the block wasn't: a retry must not report twice.
  const [reported, setReported] = useState(false);

  const start = () => {
    setReason("");
    setDetails("");
    setError("");
    setReported(false);
    setOpen(true);
  };

  const submit = async (block: boolean) => {
    if (!user) return;
    if (!reason) {
      setError("Pick a reason.");
      return;
    }
    setError("");
    setBusy(true);

    if (!reported) {
      const { error } = await supabase.from("reports").insert({
        reporter_id: user.id,
        reported_id: otherId,
        reason,
        details: details.trim() || null,
      });
      if (error) {
        setBusy(false);
        setError("Couldn't send your report. Please try again.");
        return;
      }
      setReported(true);
    }

    if (block) {
      const { error } = await supabase
        .from("blocks")
        .insert({ blocker_id: user.id, blocked_id: otherId });
      // 23505: already blocked, e.g. from another device.
      if (error && error.code !== "23505") {
        setBusy(false);
        setError("Your report was sent, but blocking didn't work. Please try again.");
        return;
      }
    }

    setBusy(false);
    setOpen(false);
    toast({
      title: block ? "Reported and blocked." : "Reported.",
      description: "Thanks for keeping FlyBye safe.",
    });
    if (block) onBlocked();
  };

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={cn("shrink-0 text-muted-foreground", className)}
            aria-label={`Report or block ${otherName}`}
          >
            <MoreHorizontal className="w-5 h-5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={start}>
            <Flag className="w-4 h-4 mr-2" />
            Report
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={start} className="text-destructive focus:text-destructive">
            <Ban className="w-4 h-4 mr-2" />
            Report and block
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <DialogContent
          className="max-w-sm max-h-[90vh] overflow-y-auto"
          onOpenAutoFocus={(e) => {
            // Not the details field, which would open the keyboard on a phone.
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>Report this person</DialogTitle>
            <DialogDescription>
              {otherName} won't be told. If you block them, you won't see each other in Discover
              or Connections, and neither of you can message the other.
            </DialogDescription>
          </DialogHeader>

          <RadioGroup
            value={reason}
            onValueChange={(value) => {
              setReason(value);
              setError("");
            }}
            disabled={busy || reported}
            aria-label="Reason"
          >
            {REASONS.map((r) => (
              <Label key={r} className="flex items-center gap-3 py-1.5 font-normal cursor-pointer">
                <RadioGroupItem value={r} />
                {r}
              </Label>
            ))}
          </RadioGroup>

          <div className="space-y-2">
            <Label htmlFor="report-details">Details (optional)</Label>
            <Textarea
              id="report-details"
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              maxLength={1000}
              rows={3}
              disabled={busy || reported}
              className="resize-none"
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <div className="flex flex-col gap-2">
            <Button variant="destructive" disabled={busy} onClick={() => submit(true)}>
              Report and block
            </Button>
            {!reported && (
              <Button variant="ghost" disabled={busy} onClick={() => submit(false)}>
                Report only
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default ReportBlockMenu;
