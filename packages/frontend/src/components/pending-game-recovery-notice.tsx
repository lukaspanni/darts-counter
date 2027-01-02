"use client";

import { Button } from "@/components/ui/button";
import type { PendingGameRecovery } from "@/lib/schemas";
import { Download } from "lucide-react";

function downloadRecovery(recovery: PendingGameRecovery) {
  const contents = JSON.stringify(
    {
      format: "darts-counter-match-recovery",
      version: 1,
      recovery,
    },
    null,
    2,
  );
  const url = URL.createObjectURL(
    new Blob([contents], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `darts-counter-recovery-${recovery.snapshot.matchId.replace(
    /[^a-zA-Z0-9_-]/g,
    "_",
  )}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

type PendingGameRecoveryNoticeProps = {
  recoveryGames: PendingGameRecovery[];
  message: string | null;
};

export function PendingGameRecoveryNotice({
  recoveryGames,
  message,
}: PendingGameRecoveryNoticeProps) {
  if (recoveryGames.length === 0 && !message) return null;

  return (
    <section
      role="alert"
      className="border-destructive/40 bg-destructive/5 mb-4 space-y-3 rounded-lg border p-4"
    >
      <div>
        <p className="font-medium">
          {recoveryGames.length > 0
            ? "Saved game conflict — recovery available"
            : "Saved game storage problem"}
        </p>
        <p className="text-muted-foreground mt-1 text-sm">
          {message ??
            "A separate recovery was preserved. Download it before closing this tab; the saved game was not overwritten."}
        </p>
      </div>
      {recoveryGames.map((recovery) => (
        <div
          key={recovery.id}
          className="flex flex-wrap items-center justify-between gap-3"
        >
          <span className="text-sm">
            Local version from{" "}
            {new Date(recovery.snapshot.date).toLocaleString()}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => downloadRecovery(recovery)}
          >
            <Download />
            Download recovery
          </Button>
        </div>
      ))}
    </section>
  );
}
