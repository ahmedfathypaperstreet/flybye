import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { Checkbox } from "@/components/ui/checkbox";
import { Mail, Lock, User, Eye, EyeOff } from "lucide-react";
import Logo from "@/components/Logo";
import SocialButtons from "@/components/SocialButtons";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useOnlineStatus } from "@/hooks/useOnlineStatus";
import { getNextPath, nextRedirectUrl } from "@/lib/authRedirect";
import { isBlank } from "@/lib/profile";
import { CloudOff } from "lucide-react";

const Signup = () => {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [loading, setLoading] = useState(false);
  const online = useOnlineStatus();
  const navigate = useNavigate();
  const { toast } = useToast();

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!online) {
      toast({
        title: "You're offline",
        description: "Reconnect to the internet to create your account.",
        variant: "destructive",
      });
      return;
    }
    if (!agreed) {
      toast({
        title: "One more step",
        description: "Confirm you're 18 or older and agree to the Terms and Privacy Policy.",
        variant: "destructive",
      });
      return;
    }
    if (isBlank(displayName)) {
      toast({ title: "Add your name", variant: "destructive" });
      return;
    }
    setLoading(true);

    // The database would accept the sign-up but leave such a name blank.
    const { data: nameProblem } = await supabase.rpc("display_name_problem", { name: displayName });
    if (nameProblem) {
      toast({ title: "Choose another display name", description: nameProblem, variant: "destructive" });
      setLoading(false);
      return;
    }

    const nextPath = getNextPath();
    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { display_name: displayName, age_and_terms_accepted_at: new Date().toISOString() },
        emailRedirectTo: nextRedirectUrl(),
      },
    });

    if (error) {
      toast({ title: "Signup failed", description: error.message, variant: "destructive" });
    } else {
      toast({
        title: "Check your email",
        description: "We sent you a confirmation link to verify your account.",
      });
      navigate(nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : "/login");
    }
    setLoading(false);
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center px-6">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md"
      >
        <Link to="/" className="flex items-center gap-2 justify-center mb-10">
          <Logo size="lg" />
        </Link>

        <div className="glass-card p-8">
          <h1 className="text-2xl font-display font-bold text-center mb-2">Create your account</h1>
          <p className="text-muted-foreground text-center mb-8 text-sm">
            Join thousands of travelers worldwide
          </p>

          <form onSubmit={handleSignup} className="space-y-5">
            <div className="relative">
              <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input
                type="text"
                placeholder="Display name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-secondary border border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 text-sm"
              />
            </div>

            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input
                type="email"
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-secondary border border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 text-sm"
              />
            </div>

            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input
                type={showPassword ? "text" : "password"}
                placeholder="Password (min 6 characters)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={6}
                className="w-full pl-10 pr-12 py-3 rounded-xl bg-secondary border border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 text-sm"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            <div className="flex items-start gap-3">
              <Checkbox
                id="agree"
                checked={agreed}
                onCheckedChange={(v) => setAgreed(v === true)}
                className="mt-0.5"
              />
              <label htmlFor="agree" className="text-sm text-muted-foreground leading-snug">
                I'm 18 or older, and I agree to the{" "}
                <Link to="/terms" target="_blank" className="text-primary hover:underline">Terms of Service</Link>
                {" "}and{" "}
                <Link to="/privacy" target="_blank" className="text-primary hover:underline">Privacy Policy</Link>.
              </label>
            </div>

            <button
              type="submit"
              disabled={loading || !online}
              title={!online ? "You're offline — connect to sign up" : undefined}
              className="w-full py-3 rounded-xl bg-primary text-primary-foreground font-display font-semibold text-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {!online ? "Offline — signup unavailable" : loading ? "Creating account…" : "Get started"}
            </button>

            {!online && (
              <p className="flex items-center gap-1.5 text-xs text-destructive justify-center">
                <CloudOff className="w-3.5 h-3.5" />
                Connect to the internet to create an account.
              </p>
            )}
          </form>

          <SocialButtons label="Sign up with" />

          <p className="text-center text-sm text-muted-foreground mt-6">
            Already have an account?{" "}
            <Link to="/login" className="text-primary hover:underline font-medium">
              Sign in
            </Link>
          </p>
        </div>
      </motion.div>
    </div>
  );
};

export default Signup;
