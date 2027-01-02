"use client";

import { useContext, useRef, useState } from "react";
import { Download, FileUp } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  canReplaceBackupDuringGame,
  createLocalDataBackup,
  importLocalDataBackup,
  MAX_BACKUP_BYTES,
  parseLocalDataBackup,
  type BackupImportMode,
  type LocalDataBackup,
} from "@/lib/data-backup";
import { LOCAL_DATA_UPDATED_EVENT } from "@/lib/storage-keys";
import { GameStoreContext, useGameStore } from "@/lib/store-provider";
import { withPendingGameLock } from "@/lib/pending-game-lock";

type DataBackupDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function DataBackupDialog({
  open,
  onOpenChange,
}: DataBackupDialogProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [backup, setBackup] = useState<LocalDataBackup | null>(null);
  const [fileName, setFileName] = useState("");
  const [mode, setMode] = useState<BackupImportMode>("merge");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [message, setMessage] = useState("");
  const gameStore = useContext(GameStoreContext);
  const gamePhase = useGameStore((state) => state.gamePhase);
  const canReplace = canReplaceBackupDuringGame(gamePhase);

  const close = (nextOpen: boolean) => {
    onOpenChange(nextOpen);
    if (!nextOpen) {
      setConfirmOpen(false);
      setBackup(null);
      setFileName("");
      setMessage("");
    }
  };

  const exportBackup = async () => {
    try {
      const data = await withPendingGameLock(() =>
        createLocalDataBackup(window.localStorage),
      );
      const json = JSON.stringify(data, null, 2);
      if (new TextEncoder().encode(json).byteLength > MAX_BACKUP_BYTES) {
        throw new Error("The backup is larger than the 10 MB export limit.");
      }

      const url = URL.createObjectURL(
        new Blob([json], { type: "application/json" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `darts-counter-backup-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      setMessage("Backup downloaded to this device.");
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not create a backup from local data.",
      );
    }
  };

  const readBackupFile = async (file: File | undefined) => {
    setBackup(null);
    setFileName("");
    setMessage("");
    if (!file) return;
    if (file.size > MAX_BACKUP_BYTES) {
      setMessage("Backup files must be 10 MB or smaller.");
      return;
    }

    try {
      const parsed = parseLocalDataBackup(await file.text());
      setBackup(parsed);
      setFileName(file.name);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Could not read this file.",
      );
    }
  };

  const confirmImport = async () => {
    if (!backup) return;
    const currentGamePhase = gameStore?.getState().gamePhase ?? gamePhase;
    if (mode === "replace" && !canReplaceBackupDuringGame(currentGamePhase)) {
      setConfirmOpen(false);
      setMessage(
        "Replace is unavailable while a match is in pre-game, in progress, or showing its result. Reset to New Match first; history merge remains available.",
      );
      return;
    }
    try {
      await importLocalDataBackup(window.localStorage, backup, mode);
      window.dispatchEvent(new Event(LOCAL_DATA_UPDATED_EVENT));
      setConfirmOpen(false);
      setMessage(
        mode === "merge"
          ? "Backup histories merged. Existing records were kept."
          : "Local data replaced with the selected backup.",
      );
    } catch (error) {
      setConfirmOpen(false);
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not import this backup.",
      );
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Back up local data</DialogTitle>
            <DialogDescription>
              Export or restore match history, practice history, display
              settings, and a saved resumable match. The file stays on your
              device; nothing is uploaded or sent to analytics. Backup files are
              not encrypted, so keep downloaded copies private.
            </DialogDescription>
          </DialogHeader>

          <section className="space-y-3 rounded-lg border p-4">
            <h3 className="font-medium">Export a backup</h3>
            <p className="text-muted-foreground text-sm">
              Download a versioned JSON file containing your saved data.
            </p>
            <Button variant="outline" onClick={exportBackup}>
              <Download />
              Download backup
            </Button>
          </section>

          <section className="space-y-3 rounded-lg border p-4">
            <h3 className="font-medium">Import a backup</h3>
            <p className="text-muted-foreground text-sm">
              Choose a Darts Counter JSON backup (up to 10 MB). It is validated
              before any local data is changed.
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              aria-label="Choose a Darts Counter backup file"
              onChange={(event) => {
                void readBackupFile(event.currentTarget.files?.[0]);
                event.currentTarget.value = "";
              }}
            />
            <Button
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
            >
              <FileUp />
              Choose backup file
            </Button>

            {backup && (
              <div className="bg-muted/50 space-y-3 rounded-md p-3 text-sm">
                <p className="font-medium">Ready to import: {fileName}</p>
                <p className="text-muted-foreground">
                  {backup.data.gameHistory.length} matches ·{" "}
                  {backup.data.practiceHistory.length} practice sessions
                  {backup.data.pendingGame ? " · 1 resumable match" : ""}
                </p>
                <fieldset className="space-y-2">
                  <legend className="mb-1 font-medium">Import method</legend>
                  <label className="flex cursor-pointer items-start gap-2">
                    <input
                      type="radio"
                      name="backup-import-mode"
                      value="merge"
                      checked={mode === "merge"}
                      onChange={() => setMode("merge")}
                      className="accent-primary mt-1"
                    />
                    <span>
                      <span className="block font-medium">
                        Merge histories (recommended)
                      </span>
                      <span className="text-muted-foreground">
                        Add records not already present by ID. Keep this
                        device&apos;s settings and saved resumable match.
                      </span>
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2">
                    <input
                      type="radio"
                      name="backup-import-mode"
                      value="replace"
                      checked={mode === "replace"}
                      onChange={() => setMode("replace")}
                      disabled={!canReplace}
                      className="accent-primary mt-1"
                    />
                    <span>
                      <span className="block font-medium">
                        Replace all local data
                      </span>
                      <span className="text-muted-foreground">
                        Replace both histories, settings, and saved resumable
                        match. Data not in this file will be removed.
                      </span>
                    </span>
                  </label>
                </fieldset>
                {!canReplace && (
                  <p role="status" className="text-destructive">
                    Replace is paused while a match is active, in pre-game, or
                    showing its result. Reset to New Match before replacing;
                    merge histories is still available.
                  </p>
                )}
                <Button
                  disabled={mode === "replace" && !canReplace}
                  onClick={() => setConfirmOpen(true)}
                >
                  Continue to import
                </Button>
              </div>
            )}
          </section>

          {message && (
            <p role="status" className="text-muted-foreground text-sm">
              {message}
            </p>
          )}

          <DialogFooter showCloseButton />
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {mode === "merge" ? "Merge this backup?" : "Replace local data?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {mode === "merge"
                ? "New match and practice records will be added. Existing records with the same ID stay unchanged; settings and the saved resumable match are not changed."
                : "This will overwrite both histories, display settings, and the saved resumable match on this device. This cannot be undone unless you have another backup."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setConfirmOpen(false)}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant={mode === "replace" ? "destructive" : "default"}
              disabled={mode === "replace" && !canReplace}
              onClick={confirmImport}
            >
              {mode === "merge" ? "Import and merge" : "Replace local data"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
