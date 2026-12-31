import { useState, useEffect, useRef } from "react";
import { motion } from "framer-motion";
import { Link, useNavigate } from "react-router-dom";
import { Camera, MapPin, Save, Loader2, Linkedin, Building2, Briefcase, Trash2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { toHeadshot } from "@/lib/headshot";
import { NO_AIRPORT, resolveAirport, type Airport } from "@/lib/airports";
import { LINKEDIN_ERROR, parseLinkedinUrl } from "@/lib/linkedin";
import { supabase } from "@/integrations/supabase/client";
import AirportInput from "@/components/AirportInput";
import Navbar from "@/components/Navbar";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import VerificationStatusCard from "@/components/VerificationStatusCard";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import type { Database } from "@/integrations/supabase/types";

type NetworkingIntent = Database["public"]["Enums"]["networking_intent"];

const INTENT_OPTIONS: { value: NetworkingIntent; label: string }[] = [
  { value: "hiring", label: "Hiring" },
  { value: "partnerships", label: "Partnerships" },
  { value: "mentorship", label: "Mentorship" },
  { value: "networking", label: "Networking" },
];

const MAX_AVATAR_BYTES = 5 * 1024 * 1024; // 5 MB

const Profile = () => {
  const { user, loading: authLoading, signOut } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [deleting, setDeleting] = useState(false);

  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState("");
  const [company, setCompany] = useState("");
  const [industry, setIndustry] = useState("");
  const [intent, setIntent] = useState<NetworkingIntent | "">("");
  const [linkedinUrl, setLinkedinUrl] = useState("");
  const [bio, setBio] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [homeAirport, setHomeAirport] = useState(NO_AIRPORT);
  const [saving, setSaving] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [loadingProfile, setLoadingProfile] = useState(true);

  useEffect(() => {
    if (!authLoading && !user) {
      navigate("/login");
    }
  }, [authLoading, user, navigate]);

  useEffect(() => {
    if (!user) return;

    const fetchProfile = async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select(
          "display_name, role, company, industry, intent, linkedin_url, bio, avatar_url, home_airport",
        )
        .eq("id", user.id)
        .maybeSingle();

      if (data) {
        setDisplayName(data.display_name ?? "");
        setRole(data.role ?? "");
        setCompany(data.company ?? "");
        setIndustry(data.industry ?? "");
        setIntent((data.intent as NetworkingIntent | null) ?? "");
        setLinkedinUrl(data.linkedin_url ?? "");
        setBio(data.bio ?? "");
        setAvatarUrl(data.avatar_url ?? "");
        setHomeAirport({ text: data.home_airport ?? "", airport: null });
      }
      if (error) console.error("Error fetching profile:", error);
      setLoadingProfile(false);
    };

    fetchProfile();
  }, [user]);

  const handleAvatarSelect = async (file: File) => {
    if (!user) return;
    if (file.size > MAX_AVATAR_BYTES) {
      toast({
        title: "File too large",
        description: "Please choose an image under 5 MB.",
        variant: "destructive",
      });
      return;
    }
    if (!file.type.startsWith("image/")) {
      toast({
        title: "Invalid file",
        description: "Please upload an image (JPG, PNG, or WEBP).",
        variant: "destructive",
      });
      return;
    }

    setUploadingAvatar(true);
    let photo: Blob;
    try {
      photo = await toHeadshot(file);
    } catch {
      setUploadingAvatar(false);
      toast({
        title: "Couldn't read that image",
        description: "Please use a JPG, PNG, or WEBP photo.",
        variant: "destructive",
      });
      return;
    }
    const path = `${user.id}/avatar-${Date.now()}.jpg`;

    const { error: uploadError } = await supabase.storage
      .from("avatars")
      .upload(path, photo, { upsert: true, contentType: photo.type });

    if (uploadError) {
      setUploadingAvatar(false);
      toast({
        title: "Couldn't upload photo",
        description: uploadError.message,
        variant: "destructive",
      });
      return;
    }

    const { data: pub } = supabase.storage.from("avatars").getPublicUrl(path);
    setAvatarUrl(pub.publicUrl);
    setUploadingAvatar(false);
    toast({ title: "Photo uploaded ✓", description: "Save your profile to keep it." });
  };

  const handleSave = async () => {
    if (!user) return;
    const linkedin = parseLinkedinUrl(linkedinUrl);
    if (linkedin === undefined) {
      toast({ title: "Check your LinkedIn link", description: LINKEDIN_ERROR, variant: "destructive" });
      return;
    }
    setSaving(true);
    let home: Airport | null;
    try {
      home = await resolveAirport(homeAirport);
    } catch {
      setSaving(false);
      toast({
        title: "Error saving profile",
        description: "Couldn't check your home airport. Check your connection and try again.",
        variant: "destructive",
      });
      return;
    }
    if (homeAirport.text.trim() && !home) {
      setSaving(false);
      toast({
        title: "Check your home airport",
        description: `"${homeAirport.text.trim()}" isn't an airport we know. Pick one from the list, or leave it empty.`,
        variant: "destructive",
      });
      return;
    }

    const { error } = await supabase
      .from("profiles")
      .update({
        display_name: displayName.trim(),
        role: role.trim() || null,
        company: company.trim() || null,
        industry: industry.trim() || null,
        intent: intent || null,
        linkedin_url: linkedin,
        bio: bio.trim() || null,
        avatar_url: avatarUrl.trim() || null,
        home_airport: home?.iata_code ?? null,
      })
      .eq("id", user.id);

    setSaving(false);

    if (error) {
      toast({ title: "Error saving profile", description: error.message, variant: "destructive" });
    } else {
      setLinkedinUrl(linkedin ?? "");
      toast({ title: "Profile updated ✈️", description: "Your changes have been saved." });
    }
  };

  const handleDeleteAccount = async () => {
    setDeleting(true);
    const { error } = await supabase.functions.invoke("delete-account", { method: "POST" });
    if (error) {
      setDeleting(false);
      toast({
        title: "Couldn't delete account",
        description: "Please try again, or contact support.",
        variant: "destructive",
      });
      return;
    }
    await signOut();
    toast({ title: "Your account has been deleted." });
    navigate("/");
  };

  if (authLoading || loadingProfile) {
    return (
      <div className="min-h-screen bg-background">
        <Navbar />
        <div className="flex items-center justify-center min-h-screen">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      <div className="pt-24 pb-12 px-4 max-w-lg mx-auto">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-8"
        >
          {/* Header */}
          <div className="text-center">
            <h1 className="text-3xl font-display font-bold">Edit Profile</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Show fellow professionals who you are and what you're looking for
            </p>
          </div>

          {/* ID verification status */}
          <VerificationStatusCard />

          {/* Avatar */}
          <div className="flex flex-col items-center gap-3">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadingAvatar}
              className="relative w-24 h-24 rounded-full overflow-hidden border-2 border-border bg-secondary group"
            >
              {avatarUrl ? (
                <img src={avatarUrl} alt="Avatar" className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex items-center justify-center">
                  <Camera className="w-8 h-8 text-muted-foreground" />
                </div>
              )}
              <div className="absolute inset-0 flex items-center justify-center bg-background/60 opacity-0 group-hover:opacity-100 transition-opacity">
                {uploadingAvatar ? (
                  <Loader2 className="w-6 h-6 animate-spin text-foreground" />
                ) : (
                  <Camera className="w-6 h-6 text-foreground" />
                )}
              </div>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleAvatarSelect(f);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadingAvatar}
              className="text-xs font-display font-semibold text-primary hover:underline disabled:opacity-50"
            >
              {uploadingAvatar ? "Uploading…" : "Upload a photo"}
            </button>
          </div>

          {/* Form */}
          <div className="glass-card p-6 space-y-5">
            {/* Display Name */}
            <div className="space-y-2">
              <Label htmlFor="displayName" className="text-sm font-medium">Display Name</Label>
              <Input
                id="displayName"
                placeholder="Your name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                maxLength={60}
                className="bg-secondary border-border"
              />
            </div>

            {/* Role */}
            <div className="space-y-2">
              <Label htmlFor="role" className="text-sm font-medium">
                <span className="inline-flex items-center gap-1.5">
                  <Briefcase className="w-3.5 h-3.5" /> Role / Title
                </span>
              </Label>
              <Input
                id="role"
                placeholder="e.g. Product Lead"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                maxLength={80}
                className="bg-secondary border-border"
              />
            </div>

            {/* Company */}
            <div className="space-y-2">
              <Label htmlFor="company" className="text-sm font-medium">
                <span className="inline-flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5" /> Company
                </span>
              </Label>
              <Input
                id="company"
                placeholder="e.g. Acme Inc."
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                maxLength={80}
                className="bg-secondary border-border"
              />
            </div>

            {/* Industry */}
            <div className="space-y-2">
              <Label htmlFor="industry" className="text-sm font-medium">Industry</Label>
              <Input
                id="industry"
                placeholder="e.g. Fintech, Healthcare, SaaS"
                value={industry}
                onChange={(e) => setIndustry(e.target.value)}
                maxLength={80}
                className="bg-secondary border-border"
              />
            </div>

            {/* Intent */}
            <div className="space-y-2">
              <Label className="text-sm font-medium">I'm here for</Label>
              <Select
                value={intent}
                onValueChange={(v) => setIntent(v as NetworkingIntent)}
              >
                <SelectTrigger className="bg-secondary border-border">
                  <SelectValue placeholder="Select what you're looking for" />
                </SelectTrigger>
                <SelectContent>
                  {INTENT_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* LinkedIn */}
            <div className="space-y-2">
              <Label htmlFor="linkedin" className="text-sm font-medium">
                <span className="inline-flex items-center gap-1.5">
                  <Linkedin className="w-3.5 h-3.5" /> LinkedIn URL
                </span>
              </Label>
              <Input
                id="linkedin"
                placeholder="https://linkedin.com/in/you"
                value={linkedinUrl}
                onChange={(e) => setLinkedinUrl(e.target.value)}
                className="bg-secondary border-border"
              />
            </div>

            {/* Bio */}
            <div className="space-y-2">
              <Label htmlFor="bio" className="text-sm font-medium">Bio</Label>
              <Textarea
                id="bio"
                placeholder="Tell other professionals about yourself..."
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                maxLength={400}
                rows={3}
                className="bg-secondary border-border resize-none"
              />
              <p className="text-xs text-muted-foreground text-right">{bio.length}/400</p>
            </div>

            {/* Home Airport */}
            <div className="space-y-2">
              <Label htmlFor="homeAirport" className="text-sm font-medium">
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5" /> Home Airport
                </span>
              </Label>
              <AirportInput
                id="homeAirport"
                placeholder="City or code, e.g. JFK"
                value={homeAirport}
                onChange={setHomeAirport}
              />
            </div>
          </div>

          {/* Save */}
          <Button
            onClick={handleSave}
            disabled={saving}
            className="w-full h-12 text-sm font-display font-semibold glow-primary"
          >
            {saving ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <>
                <Save className="w-4 h-4" />
                Save Profile
              </>
            )}
          </Button>

          {/* Help and legal */}
          <nav aria-label="Help and legal" className="glass-card p-6 flex flex-wrap gap-x-6 gap-y-3 text-sm">
            <Link to="/support" className="text-primary hover:underline">Help &amp; Support</Link>
            <Link to="/privacy" className="text-primary hover:underline">Privacy Policy</Link>
            <Link to="/terms" className="text-primary hover:underline">Terms of Service</Link>
          </nav>

          {/* Danger zone — account deletion */}
          <div className="glass-card p-6 border-destructive/30">
            <h2 className="text-sm font-display font-bold text-destructive">Delete account</h2>
            <p className="text-xs text-muted-foreground mt-1 mb-4">
              Permanently deletes your profile, connections, and messages. This cannot be undone.
            </p>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" className="w-full border-destructive/50 text-destructive hover:bg-destructive/10">
                  <Trash2 className="w-4 h-4" />
                  Delete my account
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete your account?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This permanently deletes your profile, connections, and messages.
                    This action cannot be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={handleDeleteAccount}
                    disabled={deleting}
                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  >
                    {deleting ? "Deleting…" : "Delete account"}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </motion.div>
      </div>
    </div>
  );
};

export default Profile;
