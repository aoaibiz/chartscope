"use client";

import { useEffect, useState } from "react";

import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  CommentIcon,
  DownloadIcon,
  SettingsIcon,
} from "./icons";
import {
  ApiError,
  collectComments,
  lookupVideo,
  searchVideos,
  type CommentCollection,
  type CredentialStatus,
} from "@/lib/api-client";
import type { ChartEntry } from "@/lib/billboard";
import { commentsToCsv } from "@/lib/csv";
import type { CommentOrder, YoutubeVideo } from "@/lib/youtube";

type CommentsViewProps = {
  credential: CredentialStatus | null;
  csrfToken: string;
  selectedEntry: ChartEntry | null;
  onBackToChart: () => void;
  onCredentialChanged: () => void;
  onOpenConnection: () => void;
};

type Step = 1 | 2 | 3 | 4;

const stepLabels: Record<Step, string> = {
  1: "曲を確認",
  2: "動画を決める",
  3: "件数を決める",
  4: "結果",
};

const countPresets = [20, 50, 100, 200] as const;

function formatPublishedAt(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return "—";
  }
  return new Intl.DateTimeFormat("ja-JP", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Tokyo",
  }).format(parsed);
}

export function CommentsView({
  credential,
  csrfToken,
  selectedEntry,
  onBackToChart,
  onCredentialChanged,
  onOpenConnection,
}: CommentsViewProps) {
  const [step, setStep] = useState<Step>(1);
  const [videoInput, setVideoInput] = useState("");
  const [candidates, setCandidates] = useState<YoutubeVideo[]>([]);
  const [video, setVideo] = useState<YoutubeVideo | null>(null);
  const [requested, setRequested] = useState<number>(100);
  const [order, setOrder] = useState<CommentOrder>("time");
  const [collection, setCollection] = useState<CommentCollection | null>(null);
  const [busy, setBusy] = useState<"" | "collect" | "lookup" | "search">("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // A new song restarts the flow rather than carrying the old video forward.
  useEffect(() => {
    setStep(1);
    setVideoInput("");
    setCandidates([]);
    setVideo(null);
    setCollection(null);
    setError("");
    setNotice("");
  }, [selectedEntry]);

  if (!selectedEntry) {
    return (
      <section aria-labelledby="comments-heading" className="screen-stack">
        <header className="page-heading">
          <div>
            <p className="eyebrow">YouTube comments</p>
            <h1 id="comments-heading" tabIndex={-1}>
              コメントを調べる
            </h1>
          </div>
        </header>
        <div className="empty-state">
          <span className="empty-icon">
            <CommentIcon />
          </span>
          <h2>曲がまだ選ばれていません</h2>
          <p>ランキングから1曲選んでください。</p>
          <button className="primary-button" type="button" onClick={onBackToChart}>
            チャートへ戻る
            <ArrowLeftIcon />
          </button>
        </div>
      </section>
    );
  }

  if (credential?.connected !== true) {
    return (
      <section aria-labelledby="comments-heading" className="screen-stack">
        <header className="page-heading page-heading-with-back">
          <div>
            <button className="back-button" type="button" onClick={onBackToChart}>
              <ArrowLeftIcon />
              戻る
            </button>
            <p className="eyebrow">YouTube comments</p>
            <h1 id="comments-heading" tabIndex={-1}>
              コメントを調べる
            </h1>
          </div>
          <span className="status-pill status-offline">未接続</span>
        </header>
        <div className="empty-state">
          <span className="empty-icon">
            <SettingsIcon />
          </span>
          <h2>YouTubeが未接続です</h2>
          <p>
            ご自身のYouTube APIキーを登録すると、実際のコメントを取得できます。
          </p>
          <button className="primary-button" type="button" onClick={onOpenConnection}>
            接続設定へ
            <ArrowRightIcon />
          </button>
        </div>
      </section>
    );
  }

  async function handleLookup() {
    if (busy) {
      return;
    }
    setError("");
    setNotice("");
    setBusy("lookup");
    try {
      const result = await lookupVideo(videoInput.trim(), csrfToken);
      setVideo(result.video);
      setCandidates([]);
      onCredentialChanged();
      setStep(3);
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "動画を確認できませんでした。",
      );
    } finally {
      setBusy("");
    }
  }

  async function handleSearch() {
    if (busy || !selectedEntry) {
      return;
    }
    setError("");
    setNotice("");
    setBusy("search");
    try {
      const result = await searchVideos(
        `${selectedEntry.title} ${selectedEntry.artist}`,
        csrfToken,
      );
      setCandidates(result.candidates);
      onCredentialChanged();
      if (result.candidates.length === 0) {
        setNotice("候補が見つかりませんでした。URLを直接貼る方法もあります。");
      }
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "動画候補を取得できませんでした。",
      );
    } finally {
      setBusy("");
    }
  }

  async function handleCollect() {
    if (busy || !video) {
      return;
    }
    setError("");
    setNotice("");
    setBusy("collect");
    try {
      const result = await collectComments(
        { order, requested, videoId: video.videoId },
        csrfToken,
      );
      setCollection(result);
      onCredentialChanged();
      setStep(4);
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "コメントを取得できませんでした。",
      );
    } finally {
      setBusy("");
    }
  }

  function handleDownloadCsv() {
    if (!collection || !video || !selectedEntry) {
      return;
    }
    const csv = commentsToCsv({
      artist: selectedEntry.artist,
      collectedAt: new Date().toISOString(),
      collected: collection.collected,
      comments: collection.comments,
      requested: collection.requested,
      songTitle: selectedEntry.title,
      videoId: collection.videoId,
      videoTitle: video.title,
    });
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeTitle = selectedEntry.title.replace(/[\\/:*?"<>|]/gu, "_");
    link.href = objectUrl;
    link.download = `chartscope-${safeTitle}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
    setNotice("CSVを保存しました。");
  }

  return (
    <section aria-labelledby="comments-heading" className="screen-stack">
      <header className="page-heading page-heading-with-back">
        <div>
          <button className="back-button" type="button" onClick={onBackToChart}>
            <ArrowLeftIcon />
            戻る
          </button>
          <p className="eyebrow">YouTube comments</p>
          <h1 id="comments-heading" tabIndex={-1}>
            コメントを調べる
          </h1>
        </div>
        <span className="status-pill status-live">接続済み</span>
      </header>

      <ol className="stepper" aria-label="進行状況">
        {([1, 2, 3, 4] as const).map((value) => (
          <li
            aria-current={value === step ? "step" : undefined}
            className={
              value === step
                ? "stepper-item stepper-item-current"
                : value < step
                  ? "stepper-item stepper-item-done"
                  : "stepper-item"
            }
            key={value}
          >
            <span aria-hidden="true">{value < step ? "✓" : value}</span>
            {stepLabels[value]}
          </li>
        ))}
      </ol>

      {step === 1 && (
        <>
          <div className="selected-song-card">
            <span className="selected-rank">{selectedEntry.rank}</span>
            <div>
              <p>選択中の曲</p>
              <h2>{selectedEntry.title}</h2>
              <strong>{selectedEntry.artist}</strong>
            </div>
            <span className="selection-check">
              <CheckIcon />
            </span>
          </div>
          <div className="wizard-actions">
            <button
              className="primary-button"
              type="button"
              onClick={() => setStep(2)}
            >
              次へ
              <ArrowRightIcon />
            </button>
          </div>
        </>
      )}

      {step === 2 && (
        <>
          <fieldset className="setup-card">
            <legend>
              <span>A</span>
              動画のURLを貼る
            </legend>
            <label className="field" htmlFor="video-input">
              <span>YouTubeのURL または 動画ID</span>
              <input
                autoComplete="off"
                id="video-input"
                placeholder="https://www.youtube.com/watch?v=…"
                spellCheck={false}
                type="text"
                value={videoInput}
                onChange={(event) => setVideoInput(event.target.value)}
              />
            </label>
            <button
              className="primary-button"
              disabled={busy !== "" || videoInput.trim().length === 0}
              type="button"
              onClick={() => void handleLookup()}
            >
              {busy === "lookup" ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  確認中…
                </>
              ) : (
                <>
                  この動画にする
                  <ArrowRightIcon />
                </>
              )}
            </button>
            <p className="micro-copy">API使用量 1／10,000</p>
          </fieldset>

          <fieldset className="setup-card">
            <legend>
              <span>B</span>
              曲名から候補を探す
            </legend>
            <button
              className="secondary-button"
              disabled={busy !== "" || credential.quota.remainingSearchCalls === 0}
              type="button"
              onClick={() => void handleSearch()}
            >
              {busy === "search" ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  検索中…
                </>
              ) : (
                "候補を検索する"
              )}
            </button>
            <p className="micro-copy">
              API使用量 100／10,000・検索は1日
              {credential.quota.remainingSearchCalls}回まで残っています。
              公式チャンネルを判定する項目はYouTube側に存在しないため、
              最後はご自身で選んでください。
            </p>
            {candidates.length > 0 && (
              <div className="radio-list">
                {candidates.map((candidate) => (
                  <label
                    className={
                      candidate.videoId === video?.videoId
                        ? "radio-card radio-card-selected"
                        : "radio-card"
                    }
                    key={candidate.videoId}
                  >
                    <input
                      checked={candidate.videoId === video?.videoId}
                      name="candidate"
                      type="radio"
                      value={candidate.videoId}
                      onChange={() => setVideo(candidate)}
                    />
                    <span className="radio-copy">
                      <strong>{candidate.title}</strong>
                      <span>{candidate.channelTitle}</span>
                      <small>{formatPublishedAt(candidate.publishedAt)}</small>
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>

          <div className="wizard-actions">
            <button
              className="secondary-button"
              type="button"
              onClick={() => setStep(1)}
            >
              <ArrowLeftIcon />
              戻る
            </button>
            <button
              className="primary-button"
              disabled={!video}
              type="button"
              onClick={() => setStep(3)}
            >
              次へ
              <ArrowRightIcon />
            </button>
          </div>
        </>
      )}

      {step === 3 && video && (
        <>
          <div className="selected-song-card">
            <span className="selection-check">
              <CheckIcon />
            </span>
            <div>
              <p>選択中の動画</p>
              <h2>{video.title}</h2>
              <strong>{video.channelTitle}</strong>
            </div>
          </div>

          <fieldset className="setup-card">
            <legend>
              <span>3</span>
              取得件数
            </legend>
            <div className="count-options">
              {countPresets.map((count) => (
                <label
                  className={
                    count === requested
                      ? "count-option count-option-selected"
                      : "count-option"
                  }
                  key={count}
                >
                  <input
                    checked={count === requested}
                    name="count"
                    type="radio"
                    value={count}
                    onChange={() => setRequested(count)}
                  />
                  <strong>{count}</strong>
                  <span>件</span>
                </label>
              ))}
            </div>
            <label className="field" htmlFor="comment-order">
              <span>並び順</span>
              <select
                id="comment-order"
                value={order}
                onChange={(event) =>
                  setOrder(event.target.value === "relevance" ? "relevance" : "time")
                }
              >
                <option value="time">新しい順</option>
                <option value="relevance">人気順</option>
              </select>
            </label>
            <button
              className="primary-button collect-button"
              disabled={busy !== ""}
              type="button"
              onClick={() => void handleCollect()}
            >
              {busy === "collect" ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  取得中…
                </>
              ) : (
                <>
                  コメントを取得
                  <CommentIcon />
                </>
              )}
            </button>
            <p className="micro-copy">
              API使用量 {Math.ceil(requested / 100)}／10,000（100件ごとに1）
            </p>
          </fieldset>

          <div className="wizard-actions">
            <button
              className="secondary-button"
              type="button"
              onClick={() => setStep(2)}
            >
              <ArrowLeftIcon />
              戻る
            </button>
          </div>
        </>
      )}

      {step === 4 && collection && video && (
        <section aria-labelledby="result-heading" className="results-section">
          <div className="section-heading result-heading">
            <div>
              <p className="eyebrow">Collected from YouTube</p>
              <h2 id="result-heading">コメント一覧</h2>
              <p>{video.title}</p>
            </div>
            <div className="result-actions">
              <span className="result-count">
                要求 {collection.requested}件 / 取得 {collection.collected}件
              </span>
              <button
                className="secondary-button"
                disabled={collection.collected === 0}
                type="button"
                onClick={handleDownloadCsv}
              >
                <DownloadIcon />
                CSV保存
              </button>
            </div>
          </div>

          {collection.incompleteReason && (
            <p className="inline-notice" role="status">
              {collection.incompleteReason}
            </p>
          )}

          {collection.collected === 0 ? (
            <div className="empty-state">
              <span className="empty-icon">
                <CommentIcon />
              </span>
              <h2>コメントは0件でした</h2>
              <p>
                取得は成功しましたが、この動画に表示できるコメントはありません。
              </p>
            </div>
          ) : (
            <>
              <div className="data-card desktop-table-wrap comments-table">
                <table>
                  <caption className="sr-only">
                    {selectedEntry.title}のYouTubeコメント
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">投稿日</th>
                      <th scope="col">投稿者</th>
                      <th scope="col">コメント</th>
                      <th scope="col">いいね</th>
                      <th scope="col">返信</th>
                    </tr>
                  </thead>
                  <tbody>
                    {collection.comments.map((comment) => (
                      <tr key={comment.id}>
                        <td className="date-cell">
                          {formatPublishedAt(comment.publishedAt)}
                        </td>
                        <td>{comment.author}</td>
                        <td className="comment-cell">{comment.text}</td>
                        <td className="numeric-cell">{comment.likeCount}</td>
                        <td className="numeric-cell">{comment.replyCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mobile-card-list comment-card-list">
                {collection.comments.map((comment) => (
                  <article className="comment-card" key={`${comment.id}-mobile`}>
                    <div className="comment-card-meta">
                      <strong>{comment.author}</strong>
                    </div>
                    <p>{comment.text}</p>
                    <div className="comment-card-footer">
                      <time dateTime={comment.publishedAt}>
                        {formatPublishedAt(comment.publishedAt)}
                      </time>
                      <span>いいね {comment.likeCount}</span>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}

          <div className="wizard-actions">
            <button
              className="secondary-button"
              type="button"
              onClick={() => setStep(3)}
            >
              <ArrowLeftIcon />
              戻る
            </button>
          </div>
        </section>
      )}

      <p aria-live="polite" className="form-status">
        {notice}
      </p>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
