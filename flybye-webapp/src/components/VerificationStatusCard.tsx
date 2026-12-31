/**
 * ID verification status card.
 *
 * Shown on the Profile page. Reads `profiles.verification_status` (+ `verified`)
 * via `useVerificationStatus` and renders a clear pill + helper text. When the
 * user is unverified or was rejected, it surfaces the ID upload flow
 * (uploads to `id-documents` and records a `verification_requests` row).
 */
import { format } from "date-fns";
import { motion } from "framer-motion";
import {
  ShieldCheck,
  ShieldAlert,
  ShieldQuestion,
  Clock,
  RefreshCw,
} from "lucide-react";
import {
  useVerificationStatus,
  type VerificationState,
} from "@/hooks/useVerificationStatus";
import IDUploadCard from "./IDUploadCard";

interface PresentationCopy {
  label: string;
  description: string;
  Icon: typeof ShieldCheck;
  pillClass: string;
  iconClass: string;
}

const UNKNOWN: PresentationCopy = {
  label: "Checking…",
  description: "Looking up your verification status.",
  Icon: ShieldQuestion,
  pillClass: "bg-muted text-muted-foreground border-border",
  iconClass: "text-muted-foreground",
};

const COPY: Record<VerificationState, PresentationCopy> = {
  none: {
    label: "Not verified",
    description:
      "Upload your government-issued ID to message people and appear in Discover. Our team checks every ID by hand.",
    Icon: ShieldQuestion,
    pillClass: "bg-muted text-muted-foreground border-border",
    iconClass: "text-muted-foreground",
  },
  pending: {
    label: "Under review",
    description:
      "We have your ID and our team will check it by hand. You'll see the result here.",
    Icon: Clock,
    pillClass: "bg-accent text-accent-foreground border-accent",
    iconClass: "text-accent-foreground",
  },
  approved: {
    label: "Verified ✓",
    description:
      "Your identity is verified. Other professionals can see your verified badge, and you can message.",
    Icon: ShieldCheck,
    pillClass: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    iconClass: "text-emerald-400",
  },
  rejected: {
    label: "Verification rejected",
    description:
      "We couldn't verify your ID. Please upload a clearer photo to try again.",
    Icon: ShieldAlert,
    pillClass: "bg-destructive/15 text-destructive border-destructive/30",
    iconClass: "text-destructive",
  },
};

const VerificationStatusCard = () => {
  const { known, state, rejectionReason, submittedAt, loading, refresh } = useVerificationStatus();

  // Never "Not verified" before we know: an ID sent earlier would seem lost.
  const copy = known
    ? COPY[state]
    : loading
      ? UNKNOWN
      : { ...UNKNOWN, label: "Unknown", description: "Couldn't load your verification status. Check your connection and try again." };
  const { Icon } = copy;
  const showUpload = known && (state === "none" || state === "rejected");

  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      aria-labelledby="verification-status-heading"
      className="glass-card p-5 space-y-4"
    >
      <div className="flex items-start gap-3">
        <div
          className={`flex-shrink-0 w-10 h-10 rounded-xl border flex items-center justify-center ${copy.pillClass}`}
        >
          <Icon className={`w-5 h-5 ${copy.iconClass}`} aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2
              id="verification-status-heading"
              className="text-sm font-display font-semibold"
            >
              ID Verification
            </h2>
            <span
              className={`text-[11px] px-2 py-0.5 rounded-full border font-medium ${copy.pillClass}`}
            >
              {copy.label}
            </span>
          </div>
          <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
            {copy.description}
          </p>
          {submittedAt && (
            <p className="text-xs mt-1">ID received on {format(new Date(submittedAt), "MMM d, yyyy")}.</p>
          )}
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={loading}
          className="flex-shrink-0 p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors disabled:opacity-50"
          aria-label="Check verification status now"
          title="Check now"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {rejectionReason && (
        <p className="p-3 rounded-xl bg-destructive/10 text-xs leading-relaxed break-words">
          <strong>Reason:</strong> {rejectionReason}
        </p>
      )}

      {showUpload && (
        <div className="pt-2">
          <IDUploadCard onComplete={refresh} />
        </div>
      )}

      {known && state === "none" && (
        <div className="pt-2 border-t border-border/50">
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            <strong className="text-foreground">No ID? You can still browse.</strong> See who's
            traveling through your airports — but you'll need to verify before you can message.
          </p>
        </div>
      )}
    </motion.section>
  );
};

export default VerificationStatusCard;
