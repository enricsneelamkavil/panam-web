import { z } from "zod";

const attachmentLimit = 4 * 1024 * 1024;
const bodyLimit = 64 * 1024;
const providerId = z.string().regex(/^[a-zA-Z0-9_-]{1,1024}$/);
const listSchema = z.object({
  messages: z
    .array(z.object({ id: providerId }))
    .max(25)
    .default([]),
  nextPageToken: z.string().min(1).max(2048).optional(),
});
const headerSchema = z.object({ name: z.string(), value: z.string() });
const messageSchema = z.object({
  id: providerId,
  internalDate: z.coerce.number().int().min(0).max(8_640_000_000_000_000),
  sizeEstimate: z.number().int().nonnegative(),
  payload: z.object({ headers: z.array(headerSchema).default([]) }),
});
const partBody = z.object({
  attachmentId: providerId.optional(),
  data: z.string().optional(),
  size: z.number().int().nonnegative(),
});
const partSchema = z.object({
  partId: z.string().max(256).optional(),
  filename: z.string().default(""),
  mimeType: z.string().default(""),
  headers: z.array(headerSchema).default([]),
  body: partBody.optional(),
  get parts(): z.ZodDefault<z.ZodArray<typeof partSchema>> {
    return z.array(partSchema).default([]);
  },
});

export class GmailFailure extends Error {
  constructor(
    readonly kind: "reauthorize" | "rate_limited" | "retry" | "invalid_page" | "missing",
    readonly delay = 0,
  ) {
    super("Gmail request did not complete.");
  }
}

function retryDelay(value: string | null) {
  const seconds = value && /^\d+$/.test(value) ? Number(value) : NaN;
  const delay = Number.isNaN(seconds) ? Date.parse(value ?? "") - Date.now() : seconds * 1000;
  return Math.min(3_600_000, Math.max(5000, Number.isNaN(delay) ? 30_000 : delay));
}

export function gmailReader(token: string) {
  const signal = AbortSignal.timeout(12_000);
  async function get(path: string, params?: URLSearchParams, paginated = false): Promise<unknown> {
    const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages${path}`);
    if (params) url.search = params.toString();
    const response = await fetch(url, {
      signal,
      redirect: "error",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (response.status === 401) throw new GmailFailure("reauthorize");
    if (response.status === 404) throw new GmailFailure("missing");
    if (response.status === 400 && paginated) throw new GmailFailure("invalid_page");
    if (response.status === 429 || response.status === 403) {
      const reason = z
        .object({ error: z.object({ errors: z.array(z.object({ reason: z.string() })) }) })
        .safeParse(await response.json().catch(() => null));
      const reasons = reason.data?.error.errors.map((item) => item.reason) ?? [];
      if (
        response.status === 429 ||
        reasons.some((item) =>
          [
            "rateLimitExceeded",
            "userRateLimitExceeded",
            "quotaExceeded",
            "dailyLimitExceeded",
          ].includes(item),
        )
      )
        throw new GmailFailure("rate_limited", retryDelay(response.headers.get("retry-after")));
      if (reasons.includes("insufficientPermissions")) throw new GmailFailure("reauthorize");
    }
    if (!response.ok) throw new GmailFailure("retry");
    return response.json();
  }

  async function bytes(id: string, body: z.infer<typeof partBody>, limit: number) {
    if (!body.size || body.size > limit) return null;
    const data = body.attachmentId
      ? partBody.parse(await get(`/${id}/attachments/${body.attachmentId}`)).data
      : body.data;
    if (!data || !/^[A-Za-z0-9_-]+={0,2}$/.test(data) || data.length > Math.ceil(limit / 3) * 4)
      throw new GmailFailure("retry");
    const decoded = Buffer.from(data, "base64url");
    if (decoded.length !== body.size) throw new GmailFailure("retry");
    return decoded;
  }

  return {
    async list(sender: string, start: Date, end: Date, page: string | null, exactSubject?: string) {
      const params = new URLSearchParams({
        q: `from:"${sender}"${exactSubject ? ` subject:"${exactSubject}"` : ""} after:${Math.floor(start.getTime() / 1000) - 1} before:${Math.ceil(end.getTime() / 1000)}`,
        maxResults: "25",
        fields: "messages(id),nextPageToken",
      });
      if (page) params.set("pageToken", page);
      return listSchema.parse(await get("", params, Boolean(page)));
    },
    async metadata(id: string) {
      const message = messageSchema.parse(
        await get(
          `/${id}`,
          new URLSearchParams([
            ["format", "metadata"],
            ["metadataHeaders", "From"],
            ["metadataHeaders", "Subject"],
            ["fields", "id,internalDate,sizeEstimate,payload(headers)"],
          ]),
        ),
      );
      if (id !== message.id) throw new GmailFailure("retry");
      const headers = (name: string) =>
        message.payload.headers.filter((item) => item.name.toLowerCase() === name);
      const from = headers("from");
      const value = from.length === 1 ? from[0]!.value.trim() : "";
      const sender = (value.match(/<([^<>]+)>$/)?.[1] ?? value).toLowerCase();
      return {
        sender,
        subject: headers("subject")[0]?.value ?? "",
        receivedAt: new Date(message.internalDate),
        sizeEstimate: message.sizeEstimate,
      };
    },
    async content(id: string, sizeEstimate: number) {
      const attachments: {
        partId: string;
        attachmentId: string | null;
        filename: string;
        bytes: Buffer;
      }[] = [];
      let omitted = 0;
      let body: string | null = null;
      let format: "plain" | "html" | null = null;
      if (sizeEstimate > 16 * 1024 * 1024)
        return { body, format, attachments, omitted, contentOmitted: true };

      const { payload } = z
        .object({ payload: partSchema })
        .parse(await get(`/${id}`, new URLSearchParams({ format: "full", fields: "payload" })));
      const queue = [payload];
      let total = 0;
      for (const part of queue) {
        if (!part.filename && part.mimeType.startsWith("multipart/")) queue.push(...part.parts);
        if (part.filename) {
          if (
            !part.body ||
            !part.filename.toLowerCase().endsWith(".pdf") ||
            !["application/pdf", "application/octet-stream"].includes(part.mimeType) ||
            total + part.body.size > attachmentLimit ||
            attachments.length >= 8
          ) {
            omitted++;
            continue;
          }
          let data: Buffer | null;
          try {
            data = await bytes(id, part.body, attachmentLimit);
          } catch (error) {
            if (!(error instanceof GmailFailure) || error.kind !== "missing") throw error;
            data = null;
          }
          if (!data || !data.subarray(0, 1024).includes("%PDF-")) {
            omitted++;
            continue;
          }
          total += data.length;
          attachments.push({
            partId: part.partId ?? "",
            attachmentId: part.body.attachmentId ?? null,
            filename: part.filename.slice(0, 255),
            bytes: data,
          });
          continue;
        }
        const plain = part.mimeType === "text/plain";
        if (
          part.body &&
          !part.headers.some(
            (header) =>
              /^content-disposition$/i.test(header.name) && /^attachment/i.test(header.value),
          ) &&
          (plain ? format !== "plain" : part.mimeType === "text/html" && !format)
        ) {
          const data = await bytes(id, part.body, bodyLimit);
          if (data) {
            body = data.toString("utf8").replaceAll("\u0000", "");
            format = plain ? "plain" : "html";
          }
        }
      }
      return { body, format, attachments, omitted, contentOmitted: false };
    },
  };
}
