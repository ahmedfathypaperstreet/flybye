import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";

// Uses the real Supabase client against a fake auth server, so it covers the
// whole path from the emailed link's redirect to the saved password.
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "");
const exp = Math.floor(Date.now() / 1000) + 3600;
const jwt = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "u1", exp })}.sig`;

const open = async (hash: string) => {
  window.location.hash = hash;
  vi.resetModules();
  const { default: ResetPassword } = await import("@/pages/ResetPassword");
  render(
    <MemoryRouter initialEntries={["/reset-password"]}>
      <Routes>
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/login" element={<p>login page</p>} />
      </Routes>
    </MemoryRouter>,
  );
};

describe("ResetPassword", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubEnv("VITE_SUPABASE_URL", "http://supabase.test");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "key");
    localStorage.clear();
    fetchMock.mockReset().mockImplementation(
      async () =>
        new Response(JSON.stringify({ id: "u1", aud: "authenticated", email: "a@b.co" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    window.location.hash = "";
  });

  it("saves the new password from a valid recovery link", async () => {
    await open(
      `access_token=${jwt}&refresh_token=r&expires_in=3600&expires_at=${exp}&token_type=bearer&type=recovery`,
    );
    fireEvent.change(screen.getByPlaceholderText(/new password/i), {
      target: { value: "new-password-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /update password/i }));
    await screen.findByText("login page");
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(String(put?.[0])).toContain("/auth/v1/user");
    expect(JSON.parse(put?.[1].body).password).toBe("new-password-1");
  });

  it("rejects a visit without a recovery link", async () => {
    await open("");
    expect(await screen.findByText("login page")).toBeInTheDocument();
  });

  it("sends an expired link back to login", async () => {
    await open("error=access_denied&error_code=otp_expired");
    await waitFor(() => expect(screen.getByText("login page")).toBeInTheDocument());
  });
});
