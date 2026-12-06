import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PlaceholderPage } from "./placeholder-page";

describe("PlaceholderPage", () => {
  it("renders the screen title, route, and scheduled phase", () => {
    render(
      <PlaceholderPage
        title="Today"
        route="/today"
        phase="Phase 7"
        description="Summary of the active period."
      />,
    );

    expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeInTheDocument();
    expect(screen.getByText("/today")).toBeInTheDocument();
    // current intentionally-implemented UI: not-yet-available context, phase as data attribute, description
    expect(screen.getByText(/not available yet/i)).toBeInTheDocument();
    expect(screen.getByText("Summary of the active period.")).toBeInTheDocument();
    const section = screen.getByRole("heading", { level: 1, name: "Today" }).closest("section")!;
    expect(section).toHaveAttribute("data-phase", "Phase 7");
  });
});
