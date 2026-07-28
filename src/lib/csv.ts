import type { YoutubeComment } from "./youtube";

export type CommentCsvInput = {
  artist: string;
  collectedAt: string;
  collected: number;
  comments: readonly YoutubeComment[];
  requested: number;
  songTitle: string;
  videoId: string;
  videoTitle: string;
};

const spreadsheetFormulaPrefixes = new Set(["=", "+", "-", "@"]);

function beginsWithSpreadsheetFormula(value: string): boolean {
  let index = 0;
  while (index < value.length && value.charCodeAt(index) <= 0x20) {
    index += 1;
  }

  return spreadsheetFormulaPrefixes.has(value[index] ?? "");
}

export function escapeCsvCell(value: string): string {
  const formulaSafeValue = beginsWithSpreadsheetFormula(value)
    ? `'${value}`
    : value;
  const escaped = formulaSafeValue.replaceAll('"', '""');

  return /[",\r\n]/u.test(formulaSafeValue) ? `"${escaped}"` : escaped;
}

/**
 * The export records what was actually collected — including the requested
 * count next to the collected count — so a short result can never be mistaken
 * for a complete one after the file leaves the app.
 */
export function commentsToCsv(input: CommentCsvInput): string {
  const header = [
    "曲名",
    "アーティスト",
    "動画タイトル",
    "動画ID",
    "取得日時",
    "要求件数",
    "取得件数",
    "投稿日",
    "更新日",
    "投稿者",
    "投稿者チャンネルID",
    "コメント",
    "いいね数",
    "返信数",
  ];

  const rows = input.comments.map((comment) => [
    input.songTitle,
    input.artist,
    input.videoTitle,
    input.videoId,
    input.collectedAt,
    String(input.requested),
    String(input.collected),
    comment.publishedAt,
    comment.updatedAt ?? "",
    comment.author,
    comment.authorChannelId ?? "",
    comment.text,
    String(comment.likeCount),
    String(comment.replyCount),
  ]);

  const body = [header, ...rows]
    .map((row) => row.map(escapeCsvCell).join(","))
    .join("\r\n");

  return `\uFEFF${body}\r\n`;
}
