import { mkdirSync } from "node:fs";
import { extname, join } from "node:path";
import { createLogger } from "../logging.js";
import type { MessageAttachment } from "./types.js";

const log = createLogger("feishu.attachments");

export type AttachmentDownloader = {
  downloadMessageResource(opts: {
    messageId: string;
    fileKey: string;
    type: "image" | "file";
    destPath: string;
  }): Promise<void>;
};

export type DownloadedAttachment = {
  kind: "image" | "file";
  key: string;
  fileName?: string;
  localPath: string;
};

function sanitizeFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 180);
}

function defaultExt(kind: "image" | "file"): string {
  return kind === "image" ? ".png" : ".bin";
}

function resolveFileName(att: MessageAttachment, index: number): string {
  if (att.fileName && att.fileName.trim()) {
    return sanitizeFileName(att.fileName.trim());
  }
  const ext = defaultExt(att.kind);
  const short = att.key.replace(/[^\w.-]+/g, "_").slice(0, 48);
  return `${att.kind}_${index + 1}_${short}${extname(short) ? "" : ext}`;
}

/**
 * Download Feishu message attachments to `baseDir/<messageId>/…`.
 * Failures are logged and skipped (best-effort).
 */
export async function downloadAttachments(opts: {
  feishu: AttachmentDownloader;
  messageId: string;
  attachments: MessageAttachment[];
  baseDir: string;
}): Promise<DownloadedAttachment[]> {
  const { feishu, messageId, attachments, baseDir } = opts;
  if (!attachments.length) return [];

  const dir = join(baseDir, sanitizeFileName(messageId));
  mkdirSync(dir, { recursive: true });

  const out: DownloadedAttachment[] = [];
  for (let i = 0; i < attachments.length; i++) {
    const att = attachments[i]!;
    const fileName = resolveFileName(att, i);
    const localPath = join(dir, fileName);
    const type = att.kind === "image" ? "image" : "file";
    try {
      await feishu.downloadMessageResource({
        messageId,
        fileKey: att.key,
        type,
        destPath: localPath,
      });
      out.push({
        kind: att.kind,
        key: att.key,
        fileName: att.fileName,
        localPath,
      });
    } catch (err) {
      log.warn("attachment download skipped", {
        messageId,
        key: att.key,
        kind: att.kind,
        err: String(err),
      });
    }
  }
  return out;
}

/** Append local attachment paths to the user-visible prompt text. */
export function appendAttachmentPathsToText(
  text: string,
  downloaded: DownloadedAttachment[],
): string {
  const base = text.trim();
  if (!downloaded.length) {
    return base || text;
  }
  const lines = downloaded.map((d) => {
    const label =
      d.kind === "image"
        ? "图片"
        : d.fileName
          ? `文件(${d.fileName})`
          : "文件";
    return `- ${label}: ${d.localPath}`;
  });
  const block = `【本地附件】\n${lines.join("\n")}`;
  if (!base) return `用户发送了附件，请结合本地文件分析。\n${block}`;
  return `${base}\n\n${block}`;
}
