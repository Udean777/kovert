import { pushState, replaceState } from "$app/navigation";
import { page } from "$app/state";
import { untrack } from "svelte";

export type ToolStage = "upload" | "workspace" | "complete";

const STAGE_ORDER: Record<ToolStage, number> = {
  upload: 0,
  workspace: 1,
  complete: 2,
};

export function syncStageHistory(
  getStage: () => ToolStage,
  onBackToStage: (target: ToolStage) => void,
) {
  $effect(() => {
    const uiStage = getStage();
    untrack(() => {
      const historyStage: ToolStage = page.state.kovertStage ?? "upload";
      if (uiStage === historyStage) return;

      if (historyStage === "upload" && uiStage !== "upload") {
        // Push one entry when leaving the initial Select Files screen so Back returns to it.
        pushState("", { kovertStage: uiStage });
      } else {
        // Replace in place between workspace and complete (and on reset) so Back always returns to Select Files.
        replaceState("", { kovertStage: uiStage });
      }
    });
  });

  $effect(() => {
    const historyStage: ToolStage = page.state.kovertStage ?? "upload";
    untrack(() => {
      const uiStage = getStage();
      if (historyStage === uiStage) return;

      if (STAGE_ORDER[historyStage] < STAGE_ORDER[uiStage]) {
        onBackToStage(historyStage);
      } else if (uiStage === "upload" && STAGE_ORDER[historyStage] > 0) {
        window.history.back();
      }
    });
  });
}
