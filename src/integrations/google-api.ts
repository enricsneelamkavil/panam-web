/** Actual Google Drive/Gmail REST clients; read-only Gmail; no novel endpoints. */
import type { RepoContext } from "@/data/repositories/run";
import { getValidGoogleToken } from "./google";

const DRIVE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
export type DriveBackupFile = {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
  appProperties?: Record<string, string>;
};
export type GmailMessageSummary = { id: string; threadId?: string };
export type GmailAttachment = {
  attachmentId: string;
  messageId: string;
  filename: string;
  mimeType: string;
};

async function token(ctx: RepoContext) {
  return (await getValidGoogleToken(ctx)).accessToken;
}
async function googleFetch(
  ctx: RepoContext,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  let accessToken: string;
  try {
    accessToken = await token(ctx);
  } catch (error) {
    throw error;
  }
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: { ...(init.headers ?? {}), Authorization: `Bearer ${accessToken}` },
    });
  } catch {
    throw new Error("Google network request failed; no silent success; retry. No token shown.");
  }
  if (!response.ok)
    throw new Error(
      `Google API request failed (${response.status}); reauthorize if permission expired; no token shown.`,
    );
  return response;
}

export async function listDriveBackups(
  ctx: RepoContext,
  name?: string,
  readOnlyMobile = false,
): Promise<DriveBackupFile[]> {
  const query = name
    ? `name='${name.replace(/'/g, "\\'")}'`
    : readOnlyMobile
      ? "name='panam_backup.json'"
      : "name contains 'panam-web-'";
  const url = `${DRIVE}/files?spaces=appDataFolder&pageSize=100&fields=files(id,name,mimeType,modifiedTime,size,appProperties)&q=${encodeURIComponent(`${query} and trashed=false`)}`;
  const body = (await (await googleFetch(ctx, url)).json()) as { files?: DriveBackupFile[] };
  return body.files ?? [];
}
export async function discoverMobileDriveBackups(ctx: RepoContext): Promise<DriveBackupFile[]> {
  return listDriveBackups(ctx, "panam_backup.json", true);
}
export async function downloadDriveBackup(ctx: RepoContext, id: string): Promise<string> {
  const response = await googleFetch(ctx, `${DRIVE}/files/${encodeURIComponent(id)}?alt=media`);
  return response.text();
}
export async function uploadDriveBackup(
  ctx: RepoContext,
  json: string,
  format: "v1" | "v2",
): Promise<DriveBackupFile> {
  const name = format === "v2" ? "panam-web-v2.json" : "panam-web-v1.json";
  const boundary = `panam-${Date.now()}`;
  const metadata = JSON.stringify({
    name,
    mimeType: "application/json",
    parents: ["appDataFolder"],
    appProperties: { panamFormat: format, panamProduct: "panam-web" },
  });
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${json}\r\n--${boundary}--`;
  const response = await googleFetch(
    ctx,
    `${DRIVE_UPLOAD}/files?uploadType=multipart&spaces=appDataFolder&fields=id,name,mimeType,modifiedTime,size,appProperties`,
    {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    },
  );
  return (await response.json()) as DriveBackupFile;
}
export async function listGmailMessages(
  ctx: RepoContext,
  query: string,
  maxResults = 50,
): Promise<GmailMessageSummary[]> {
  const response = await googleFetch(
    ctx,
    `${GMAIL}/messages?q=${encodeURIComponent(query)}&maxResults=${Math.max(1, Math.min(100, maxResults))}`,
  );
  const body = (await response.json()) as { messages?: GmailMessageSummary[] };
  return body.messages ?? [];
}
export async function getGmailMessage(ctx: RepoContext, id: string): Promise<unknown> {
  return (await googleFetch(ctx, `${GMAIL}/messages/${encodeURIComponent(id)}?format=full`)).json();
}
export async function getGmailAttachment(
  ctx: RepoContext,
  messageId: string,
  attachmentId: string,
): Promise<Uint8Array> {
  const body = (await (
    await googleFetch(
      ctx,
      `${GMAIL}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    )
  ).json()) as { data?: string };
  if (!body.data) throw new Error("Gmail attachment has no data; no transaction created.");
  return base64UrlToBytes(body.data);
}
export function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
export function gmailQuery(input: {
  senderTerms?: readonly string[];
  subjectTerms?: readonly string[];
  after?: string;
  before?: string;
  newerThan?: string;
  hasAttachment?: boolean;
  transaction?: boolean;
  statement?: boolean;
}): string {
  const parts: string[] = [];
  for (const sender of input.senderTerms ?? [])
    if (sender.trim()) parts.push(`from:(${sender.trim()})`);
  for (const subject of input.subjectTerms ?? [])
    if (subject.trim()) parts.push(`subject:(${subject.trim()})`);
  if (input.after) parts.push(`after:${input.after}`);
  if (input.before) parts.push(`before:${input.before}`);
  if (input.newerThan) parts.push(`newer_than:${input.newerThan}`);
  if (input.hasAttachment) parts.push("has:attachment");
  if (input.transaction)
    parts.push(
      "(subject:(transaction OR debit OR credit OR purchase) OR body:debited OR body:credited)",
    );
  if (input.statement)
    parts.push("(subject:(statement OR e-statement OR account statement) OR has:attachment)");
  return parts.join(" ");
}
export function extractGmailAttachments(message: unknown, messageId: string): GmailAttachment[] {
  const attachments: GmailAttachment[] = [];
  function walk(part: unknown): void {
    if (!part || typeof part !== "object") return;
    const p = part as {
      filename?: string;
      mimeType?: string;
      body?: { attachmentId?: string };
      parts?: unknown[];
    };
    if (p.filename && p.body?.attachmentId)
      attachments.push({
        attachmentId: p.body.attachmentId,
        messageId,
        filename: p.filename,
        mimeType: p.mimeType ?? "application/octet-stream",
      });
    for (const child of p.parts ?? []) walk(child);
  }
  walk(message);
  const payload = (message as { payload?: unknown }).payload;
  if (payload) walk(payload);
  return attachments;
}
