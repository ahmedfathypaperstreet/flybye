import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { signInWithOAuth } = vi.hoisted(() => ({ signInWithOAuth: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { signInWithOAuth } } }));

import SocialButtons from "@/components/SocialButtons";

const mockSettings = (external: Record<string, boolean>, ok = true) =>
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok, json: async () => ({ external }) }));

describe("SocialButtons", () => {
  beforeEach(() => signInWithOAuth.mockReset().mockResolvedValue({ error: null }));
  afterEach(() => vi.unstubAllGlobals());

  it("shows nothing when no provider is enabled", async () => {
    mockSettings({ google: false, apple: false });
    const { container } = render(<SocialButtons />);
    await act(async () => {});
    expect(fetch).toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it("shows nothing when the settings check fails", async () => {
    mockSettings({ google: true }, false);
    const { container } = render(<SocialButtons />);
    await act(async () => {});
    expect(container).toBeEmptyDOMElement();
  });

  it("shows only enabled providers and signs in through Supabase", async () => {
    mockSettings({ google: true, apple: false });
    render(<SocialButtons />);
    fireEvent.click(await screen.findByRole("button", { name: /google/i }));
    expect(screen.queryByRole("button", { name: /apple/i })).toBeNull();
    await waitFor(() =>
      expect(signInWithOAuth).toHaveBeenCalledWith({
        provider: "google",
        options: { redirectTo: window.location.origin },
      }),
    );
  });

  it("re-enables the buttons after returning with the Back button", async () => {
    mockSettings({ google: true, apple: true });
    render(<SocialButtons />);
    const google = await screen.findByRole("button", { name: /google/i });
    await act(async () => void fireEvent.click(google));
    expect(google).toBeDisabled();
    act(() => {
      window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    });
    expect(google).toBeEnabled();
  });
});
