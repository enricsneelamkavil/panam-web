import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ProfileAvatar, profileInitials } from "./profile-avatar";

describe("profileInitials", () => {
  it("derives safe initials; missing names and profile images are safe", () => {
    expect(profileInitials("Ada Lovelace")).toBe("AL");
    expect(profileInitials("Ada")).toBe("A");
    expect(profileInitials("  Ada   King   Lovelace ")).toBe("AL");
    expect(profileInitials("Ada.Lovelace")).toBe("AL");
    expect(profileInitials("", "ada.lovelace@example.com")).toBe("AL");
    expect(profileInitials(null, null)).toBeNull();
    expect(profileInitials("", "")).toBeNull();
    expect(profileInitials("   ", "   ")).toBeNull();
  });
});

describe("ProfileAvatar", () => {
  it("renders an existing image when available", () => {
    const { container } = render(
      <ProfileAvatar name="Ada" imageUrl="https://example.invalid/ada.png" />,
    );
    const image = container.querySelector("img");
    expect(image).not.toBeNull();
    expect(image).toHaveAttribute("src", "https://example.invalid/ada.png");
  });

  it("falls back to initials when the image fails to load", () => {
    const { container } = render(
      <ProfileAvatar name="Ada Lovelace" imageUrl="https://example.invalid/broken.png" />,
    );
    const image = container.querySelector("img");
    expect(image).not.toBeNull();
    fireEvent.error(image!);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("AL")).toBeInTheDocument();
  });

  it("falls back to initials when the photo is unavailable", () => {
    render(<ProfileAvatar name="Ada Lovelace" imageUrl={null} />);
    expect(screen.getByText("AL")).toBeInTheDocument();
  });

  it("renders a neutral generic avatar for guests / missing names", () => {
    const { container } = render(<ProfileAvatar />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
    expect(container.textContent).toBe("");
  });
});
