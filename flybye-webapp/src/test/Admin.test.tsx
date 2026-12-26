import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";

// Uses the real Supabase client against a fake server. What the server allows
// is covered by adminDatabase.test.ts.
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "");
const exp = Math.floor(Date.now() / 1000) + 3600;
const session = {
  access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "admin-1", exp })}.sig`,
  refresh_token: "r", expires_in: 3600, expires_at: exp, token_type: "bearer",
  user: { id: "admin-1", aud: "authenticated", email: "owner@example.test" },
};
const ANA = {
  id: "req-1", display_name: "Ana Test", email: "ana@example.test", document_url: "ana/id-1.jpg",
  status: "pending", rejection_reason: null, submitted_at: "2026-12-01T10:00:00Z", reviewed_at: null,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Admin page", () => {
  let isAdmin: boolean;
  let reviewResponse: () => Response;
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const callsTo = (part: string) => calls.filter((c) => c.path.includes(part));

  beforeEach(() => {
    isAdmin = true;
    reviewResponse = () => new Response(null, { status: 204 });
    calls.length = 0;
    vi.stubEnv("VITE_SUPABASE_URL", "http://supabase.test");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "key");
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      calls.push({ path, body: typeof init?.body === "string" ? JSON.parse(init.body) : {} });
      if (path.endsWith("/rpc/is_admin")) return json(isAdmin);
      if (path.endsWith("/rpc/admin_list_verifications")) return json([ANA]);
      if (path.endsWith("/rpc/admin_review_verification")) return reviewResponse();
      if (path.includes("/object/sign/id-documents/")) return json({ signedURL: "/object/sign/x?token=t" });
      return json({});
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    localStorage.clear();
  });

  const open = async ({ signedIn = true } = {}) => {
    localStorage.clear();
    if (signedIn) localStorage.setItem("sb-supabase-auth-token", JSON.stringify(session));
    vi.resetModules();
    const { default: Admin } = await import("@/pages/Admin");
    const { AuthProvider } = await import("@/contexts/AuthContext");
    const { Toaster } = await import("@/components/ui/toaster");
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/admin"]}>
          <AuthProvider>
            <Toaster />
            <Routes>
              <Route path="/admin" element={<Admin />} />
              <Route path="/login" element={<p>login page</p>} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  };
  const openRequest = async () => {
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Review ana@example.test" }));
  };

  it("sends signed-out visitors to log in", async () => {
    await open({ signedIn: false });
    expect(await screen.findByText("login page")).toBeInTheDocument();
    expect(callsTo("/rpc/")).toEqual([]);
  });

  it("shows non-admins a 404 and never asks for the list", async () => {
    isAdmin = false;
    await open();
    expect(await screen.findByText("404")).toBeInTheDocument();
    expect(callsTo("admin_list_verifications")).toEqual([]);
  });

  it("searches by email", async () => {
    await open();
    fireEvent.change(await screen.findByLabelText("Search by email or name"), { target: { value: " ana@ " } });
    await waitFor(() => expect(callsTo("admin_list_verifications").at(-1)?.body).toEqual({ p_search: "ana@" }));
  });

  it("shows the ID photo through a short-lived signed URL", async () => {
    await openRequest();
    const photo = await screen.findByAltText("ID submitted by Ana Test");
    expect(photo).toHaveAttribute("src", expect.stringContaining("token=t"));
    expect(callsTo("/object/sign/")[0]).toMatchObject({
      path: "/storage/v1/object/sign/id-documents/ana/id-1.jpg", body: { expiresIn: 300 },
    });
  });

  it("approves only after confirming, then reloads the list", async () => {
    await openRequest();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(callsTo("admin_review")).toEqual([]);
    const listed = callsTo("admin_list_verifications").length;
    fireEvent.click(screen.getByRole("button", { name: "Confirm approval" }));
    expect(await screen.findByText("Ana Test is verified")).toBeInTheDocument();
    expect(callsTo("admin_review").map((c) => c.body)).toEqual([
      { p_request_id: "req-1", p_decision: "approved", p_document_url: "ana/id-1.jpg", p_current_status: "pending" },
    ]);
    await waitFor(() => expect(callsTo("admin_list_verifications").length).toBeGreaterThan(listed));
  });

  it("rejects only with a reason", async () => {
    await openRequest();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    const confirm = screen.getByRole("button", { name: "Confirm rejection" });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/reason for rejecting/i), { target: { value: "   " } });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/reason for rejecting/i), { target: { value: " Too blurry " } });
    fireEvent.click(confirm);
    expect(await screen.findByText("Ana Test was rejected")).toBeInTheDocument();
    expect(callsTo("admin_review")[0].body).toMatchObject({ p_decision: "rejected", p_reason: "Too blurry" });
  });

  it("says so when the request changed in the meantime", async () => {
    reviewResponse = () => json({ code: "P0002", message: "this request changed since you opened it" }, 400);
    await openRequest();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm approval" }));
    expect(await screen.findByText("This request changed since you opened it")).toBeInTheDocument();
    expect(screen.queryByText("Ana Test is verified")).not.toBeInTheDocument();
  });
});
