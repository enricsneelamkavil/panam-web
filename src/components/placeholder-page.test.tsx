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
    expect(screen.getByText(/scheduled for Phase 7/i)).toBeInTheDocument();
  });
});
