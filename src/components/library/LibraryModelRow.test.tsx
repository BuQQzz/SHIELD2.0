import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { LibraryModelRow } from "./LibraryModelRow";
import { findBetterFile } from "@/config/betterFile";
import { getModelById } from "@/config/models";
import type { DownloadProgress } from "@/types/electron";

vi.mock("./ContextPicker", () => ({ ContextPicker: () => null }));
vi.mock("./RamNotice", () => ({ RamNotice: () => null }));

const model = getModelById("bonsai-2.5-27b")!;
const hardware = { vramGB: 8, ramGB: 16 };

function show(installedFiles: string[], progress?: DownloadProgress) {
  const on = { download: vi.fn(), cancel: vi.fn(), load: vi.fn() };
  render(
    <LibraryModelRow
      model={model}
      hardware={hardware}
      isRecommended={false}
      isInstalled={installedFiles.length > 0}
      better={findBetterFile(model, installedFiles, hardware)}
      isCurrent={false}
      isLoaded={false}
      isModelLoading={false}
      progress={progress}
      onDownload={on.download}
      onCancel={on.cancel}
      onLoad={on.load}
      onDelete={vi.fn()}
    />
  );
  return on;
}

const downloading: DownloadProgress = {
  modelId: model.id,
  status: "downloading",
  progress: 40,
  downloadedBytes: 4,
  totalBytes: 10,
  speed: 0,
  eta: 0,
};

describe("LibraryModelRow, with only the plain file installed", () => {
  const plain = ["Ternary-Bonsai-2.5-27B-PTQ1_0.gguf"];

  it("offers the faster file with its size, and downloads on a click only", () => {
    const on = show(plain);
    expect(screen.getByText(/faster version for your graphics/)).toBeTruthy();
    expect(on.download).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(/Download \(.*GB\)/));
    expect(on.download).toHaveBeenCalledOnce();
  });

  it("keeps Load working during the download, with a way to cancel", () => {
    const on = show(plain, downloading);
    fireEvent.click(screen.getByText("Load"));
    fireEvent.click(screen.getByText("Cancel"));
    expect(on.load).toHaveBeenCalledOnce();
    expect(on.cancel).toHaveBeenCalledOnce();
  });
});

describe("LibraryModelRow otherwise", () => {
  it("says nothing when the faster file is installed", () => {
    show(["Ternary-Bonsai-2.5-27B-PTQ1_0-mtp.gguf"]);
    expect(screen.queryByText(/faster version/)).toBeNull();
    expect(screen.getByText("Load")).toBeTruthy();
  });

  it("shows only Cancel during a first download", () => {
    show([], downloading);
    expect(screen.getByText("Cancel")).toBeTruthy();
    expect(screen.queryByText("Load")).toBeNull();
  });
});
