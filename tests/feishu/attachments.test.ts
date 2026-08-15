import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendAttachmentPathsToText,
  downloadAttachments,
} from "../../src/feishu/attachments.js";

describe("appendAttachmentPathsToText", () => {
  it("appends local paths under 【本地附件】", () => {
    const out = appendAttachmentPathsToText("查 TID:abc", [
      { kind: "image", key: "img_1", localPath: "D:/a/1.png" },
      { kind: "file", key: "file_1", fileName: "err.log", localPath: "D:/a/err.log" },
    ]);
    expect(out).toContain("查 TID:abc");
    expect(out).toContain("【本地附件】");
    expect(out).toContain("- 图片: D:/a/1.png");
    expect(out).toContain("- 文件(err.log): D:/a/err.log");
  });

  it("handles attachment-only messages", () => {
    const out = appendAttachmentPathsToText("", [
      { kind: "image", key: "img_1", localPath: "D:/a/1.png" },
    ]);
    expect(out).toContain("用户发送了附件");
    expect(out).toContain("D:/a/1.png");
  });
});

describe("downloadAttachments", () => {
  it("writes files via Feishu downloader", async () => {
    const base = mkdtempSync(join(tmpdir(), "fcb-att-"));
    try {
      const calls: string[] = [];
      const downloaded = await downloadAttachments({
        messageId: "om_1",
        baseDir: base,
        attachments: [
          { kind: "image", key: "img_k" },
          { kind: "file", key: "file_k", fileName: "a.xlsx" },
        ],
        feishu: {
          downloadMessageResource: async ({ destPath, fileKey }) => {
            calls.push(fileKey);
            const { writeFileSync } = await import("node:fs");
            writeFileSync(destPath, Buffer.from(`data:${fileKey}`));
          },
        },
      });
      expect(calls).toEqual(["img_k", "file_k"]);
      expect(downloaded).toHaveLength(2);
      expect(readFileSync(downloaded[0]!.localPath, "utf8")).toBe("data:img_k");
      expect(downloaded[1]!.localPath.endsWith("a.xlsx")).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
