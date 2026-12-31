import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Uses the real Supabase client against a fake server that answers the way the
// database does after each step; that part is covered by adminDatabase.test.ts.
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "");
const exp = Math.floor(Date.now() / 1000) + 3600;
const session = {
  access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "ana-1", exp })}.sig`,
  refresh_token: "r", expires_in: 3600, expires_at: exp, token_type: "bearer",
  user: { id: "ana-1", aud: "authenticated", email: "ana@example.test" },
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Verification status card", () => {
  let status: string;
  let reason: string | null;
  let reasonFails: boolean;
  let statusFails: boolean;
  let submitted: Record<string, unknown> | null;

  beforeEach(() => {
    reason = null;
    reasonFails = false;
    statusFails = false;
    submitted = null;
    vi.stubEnv("VITE_SUPABASE_URL", "http://supabase.test");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "key");
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/rest/v1/profiles")) {
        if (statusFails) return json({ message: "down" }, 500);
        return json([{ id: "ana-1", verification_status: status, verified: status === "approved" }]);
      }
      if (path.endsWith("/rest/v1/verification_requests")) {
        if (init?.method === "POST") {
          submitted = JSON.parse(String(init.body));
          status = "pending";
          reason = null;
          return new Response(null, { status: 201 });
        }
        return reasonFails ? json({ message: "down" }, 500) : json([{ rejection_reason: reason, created_at: "2026-11-16T12:00:00Z" }]);
      }
      return json({ Key: "x", Id: "x" });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    localStorage.clear();
  });

  const open = async () => {
    localStorage.setItem("sb-supabase-auth-token", JSON.stringify(session));
    vi.resetModules();
    const { default: Card } = await import("@/components/VerificationStatusCard");
    const { AuthProvider } = await import("@/contexts/AuthContext");
    return render(<AuthProvider><Card /></AuthProvider>);
  };
  const uploadCard = () => screen.queryByText("Upload your ID");
  const upload = (container: HTMLElement) =>
    fireEvent.change(container.querySelector("#id-document")!, {
      target: { files: [new File(["x"], "id.jpg", { type: "image/jpeg" })] },
    });

  it("first submit: goes from not verified to under review, without the upload button", async () => {
    status = "none";
    const { container } = await open();
    await screen.findByText("Not verified");
    await waitFor(() => expect(screen.getByLabelText("Check verification status now")).toBeEnabled());
    upload(container);
    await screen.findByText("Under review");
    expect(uploadCard()).toBeNull();
    expect(submitted).toMatchObject({ user_id: "ana-1", status: "pending" });
  });

  it("rejected: shows the reviewer's reason, until the user resubmits", async () => {
    status = "rejected";
    reason = "The photo is blurry";
    const { container } = await open();
    await screen.findByText("Verification rejected");
    expect(screen.getByText("The photo is blurry")).toBeInTheDocument();
    expect(uploadCard()).toBeInTheDocument();
    upload(container);
    await screen.findByText("Under review");
    expect(screen.queryByText("The photo is blurry")).toBeNull();
    expect(uploadCard()).toBeNull();
  });

  it.each(["no stored reason", "the reason can't be loaded"])("rejected, %s: general text only", async (name) => {
    status = "rejected";
    reasonFails = name.includes("loaded");
    await open();
    await screen.findByText("Verification rejected");
    expect(screen.getByText(/upload a clearer photo/)).toBeInTheDocument();
    expect(screen.queryByText("Reason:")).toBeNull();
    expect(uploadCard()).toBeInTheDocument();
  });

  it("under review: still so after a reload, with the date and no promised time", async () => {
    status = "pending";
    const { container } = await open();
    expect(screen.queryByText("Not verified")).toBeNull(); // not even while loading
    expect(uploadCard()).toBeNull();
    await screen.findByText("Under review");
    expect(screen.getByText("ID received on Nov 16, 2026.")).toBeInTheDocument();
    expect(uploadCard()).toBeNull();
    expect(container.textContent).not.toMatch(/minute|hour|24/);
  });

  it("status can't be loaded: says so instead of \"Not verified\"", async () => {
    statusFails = true;
    await open();
    await screen.findByText(/Couldn't load your verification status/);
    expect(screen.queryByText("Not verified")).toBeNull();
    expect(uploadCard()).toBeNull();
  });

  it("not verified: a photo can be taken or chosen, and nothing promises a time", async () => {
    status = "none";
    const { container } = await open();
    await screen.findByText("Not verified");
    expect(container.textContent).not.toMatch(/minute|hour|24/);
    expect(container.querySelector("#id-document")).not.toHaveAttribute("capture"); // or phones offer no library
    expect(container.querySelector("#id-camera")).toHaveAttribute("capture", "environment");

    // On a computer: its own camera, and a clear message when that's refused.
    const denied = Object.assign(new Error("no"), { name: "NotAllowedError" });
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), {
      mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(denied) },
    }));
    fireEvent.click(screen.getByRole("button", { name: "Take a photo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/isn't allowed to use your camera/);
  });

  it("approved: verified, without the upload button", async () => {
    status = "approved";
    await open();
    await screen.findByText(/^Verified/);
    expect(uploadCard()).toBeNull();
  });
});
