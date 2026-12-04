import { CloudWorkspacePanel } from "@/components/backup/cloud-workspace-panel";
import { cloudAuthEnabled } from "@/lib/cloud-session";
import type { Metadata } from "next";
import { DriveBackupPanel } from "@/components/google/drive-backup-panel";
import { BackupScreen } from "@/components/backup/backup-screen";
export const metadata: Metadata = { title: "Backup and restore" };
export default function Page() {
  return (
    <>
      <BackupScreen />
      {cloudAuthEnabled ? <CloudWorkspacePanel /> : <DriveBackupPanel />}
    </>
  );
}
