import { useFeatureSupport } from "@canva/app-hooks";
import { fireEvent, waitFor } from "@testing-library/react";
import { App } from "../app";
import { insertImage } from "../bridge";
import { claimPlacement, discoverPendingPlacement, finishPlacement, reportPlacementItem, startPlacementItem } from "../placement_api";
import { renderInTestProvider } from "../../../utils/test_render";

jest.mock("@canva/app-hooks");
jest.mock("../bridge");
jest.mock("../placement_api", () => ({
  claimPlacement: jest.fn(), finishPlacement: jest.fn(), reportPlacementItem: jest.fn(),
  startPlacementItem: jest.fn(), discoverPendingPlacement: jest.fn(), sanitizeError: (message: string) => message,
}));

const claim = {
  requestId: "plr_test", sessionToken: "session", sessionExpiresAt: "2099-01-01T00:00:00Z",
  assets: [
    { itemId: "one", assetId: "a", filename: "one.png", url: "https://example.test/one.png", thumbnailUrl: "https://example.test/one.png", mimeType: "image/png" as const, altText: "one", aiDisclosure: "none" as const },
    { itemId: "two", assetId: "b", filename: "two.png", url: "https://example.test/two.png", thumbnailUrl: "https://example.test/two.png", mimeType: "image/png" as const, altText: "two", aiDisclosure: "none" as const },
  ],
};
const pending = { requestId: "plr_test", destinationTitle: "Models", assetCount: 2, claimCapability: "secret", claimCapabilityExpiresAt: "2099-01-01T00:00:00Z" };

describe("StyleHub placement", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(useFeatureSupport).mockReturnValue(() => true);
    jest.mocked(discoverPendingPlacement).mockResolvedValue(pending);
    jest.mocked(claimPlacement).mockResolvedValue(claim);
    jest.mocked(startPlacementItem).mockResolvedValue({});
    jest.mocked(reportPlacementItem).mockResolvedValue({});
    jest.mocked(finishPlacement).mockResolvedValue({ request_id: "plr_test", status: "completed_with_errors", total: 2, placed: 1, failed: 1, ambiguous: 0, skipped: 0 });
  });

  it("continues after a per-item insertion failure and reports both results", async () => {
    jest.mocked(insertImage).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Upload failed"));
    const view = renderInTestProvider(<App />);
    await waitFor(() => expect(view.getByText("2 StyleHub assets ready for this Whiteboard")).toBeTruthy());
    fireEvent.click(view.getByRole("button", { name: "Place assets" }));
    await waitFor(() => expect(view.getByText("1 of 2 placed. 1 errors.")).toBeTruthy());
    expect(insertImage).toHaveBeenCalledTimes(2);
    expect(reportPlacementItem).toHaveBeenCalledWith(claim, "one", expect.any(String), "placed");
    expect(reportPlacementItem).toHaveBeenCalledWith(claim, "two", expect.any(String), "failed", expect.any(Error));
    expect(finishPlacement).toHaveBeenCalledWith(claim);
  });

  it("does not offer insertion in unsupported designs", async () => {
    jest.mocked(useFeatureSupport).mockReturnValue(() => false);
    const view = renderInTestProvider(<App />);
    await waitFor(() => expect(view.getByText("2 StyleHub assets ready for this Whiteboard")).toBeTruthy());
    const button = view.getByRole("button", { name: "Place assets" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(claimPlacement).not.toHaveBeenCalled();
  });

  it("shows an empty state when this Whiteboard has no pending request", async () => {
    jest.mocked(discoverPendingPlacement).mockResolvedValue(null);
    const view = renderInTestProvider(<App />);
    await waitFor(() => expect(view.getByText("No StyleHub assets are waiting for this Whiteboard.")).toBeTruthy());
    expect(view.getByRole("button", { name: "Place assets" }).getAttribute("aria-disabled")).toBe("true");
  });
});
