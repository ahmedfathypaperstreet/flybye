import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { signUp, rpc, toast } = vi.hoisted(() => ({ signUp: vi.fn(), rpc: vi.fn(), toast: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { signUp }, rpc } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/lib/socialProviders", () => ({ fetchEnabledProviders: async () => [] }));

import Signup from "@/pages/Signup";

describe("Signup", () => {
  beforeEach(() => {
    toast.mockReset();
    signUp.mockReset().mockResolvedValue({ error: null });
    rpc.mockReset().mockResolvedValue({ data: null, error: null });
    // jsdom has no ResizeObserver, which the checkbox uses.
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    render(<MemoryRouter><Signup /></MemoryRouter>);
    fireEvent.change(screen.getByPlaceholderText("Display name"), { target: { value: "Ana" } });
    fireEvent.change(screen.getByPlaceholderText("Email"), { target: { value: "ana@example.test" } });
    fireEvent.change(screen.getByPlaceholderText(/Password/), { target: { value: "long-enough" } });
  });
  const submit = () => fireEvent.submit(screen.getByRole("button", { name: "Get started" }).closest("form")!);

  it("doesn't create an account until the 18+ and terms box is ticked", async () => {
    submit();
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(signUp).not.toHaveBeenCalled();
  });

  it("creates it once ticked, and records when", async () => {
    fireEvent.click(screen.getByRole("checkbox", { name: /18 or older/ }));
    submit();
    await waitFor(() => expect(signUp).toHaveBeenCalled());
    expect(signUp.mock.calls[0][0].options.data).toEqual({
      display_name: "Ana",
      age_and_terms_accepted_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
  });

  it("stops a fake staff name, with the database's reason", async () => {
    rpc.mockResolvedValue({ data: "That name looks like a FlyBye staff account.", error: null });
    fireEvent.change(screen.getByPlaceholderText("Display name"), { target: { value: "Admin" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /18 or older/ }));
    submit();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      description: "That name looks like a FlyBye staff account.",
    })));
    expect(rpc).toHaveBeenCalledWith("display_name_problem", { name: "Admin" });
    expect(signUp).not.toHaveBeenCalled();
  });

  it("stops a name made of spaces", () => {
    fireEvent.change(screen.getByPlaceholderText("Display name"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("checkbox", { name: /18 or older/ }));
    submit();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Add your name" }));
    expect(signUp).not.toHaveBeenCalled();
  });

  it("still signs up if the name check can't be reached", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "not found" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /18 or older/ }));
    submit();
    await waitFor(() => expect(signUp).toHaveBeenCalled());
  });

  it("links to the terms and privacy policy", () => {
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
  });
});
