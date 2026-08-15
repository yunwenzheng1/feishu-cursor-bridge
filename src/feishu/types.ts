export type MessageAttachmentKind = "image" | "file";

export type MessageAttachment = {
  kind: MessageAttachmentKind;
  /** Feishu image_key or file_key */
  key: string;
  fileName?: string;
};

export type IncomingMessage = {
  openId: string;
  employeeId?: string;
  chatId: string;
  messageId: string;
  rootId: string | null;
  text: string;
  mentionBot: boolean;
  /** Images/files extracted from text / post / image / file messages */
  attachments: MessageAttachment[];
};

export type CardActionType = "select_project" | "confirm" | "cancel" | "switch_project";

export type CardAction = {
  openId: string;
  action: CardActionType;
  projectId?: string;
  token?: string;
  threadKey: string;
};

export type ProjectOption = {
  id: string;
  name: string;
  cwd: string;
  description?: string;
};

export type ConfirmCardOpts = {
  token: string;
  projectName: string;
  cwd: string;
  prompt: string;
  mode: "new" | "resume";
  threadKey: string;
  /** Human-readable risk category labels, e.g. 本机命令 / 库表数据变更 */
  riskCategories?: string[];
  matchedKeywords?: string[];
};

export type CardButtonValue = {
  action: CardActionType;
  projectId?: string;
  token?: string;
  threadKey: string;
};
