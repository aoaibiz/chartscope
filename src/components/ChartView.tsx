import {
  ArrowRightIcon,
  ExternalLinkIcon,
  InfoIcon,
  MusicIcon,
} from "./icons";
import type { LoadState } from "./ChartScopeApp";
import type { ChartDetailResponse } from "@/lib/api-client";
import type { ChartEntry, ChartMovement, ChartWeekRef } from "@/lib/billboard";

type ChartViewProps = {
  detail: ChartDetailResponse | null;
  detailError: string;
  detailState: LoadState;
  monthOptions: readonly { label: string; value: string }[];
  selectedChartDate: string;
  selectedMonth: string;
  weeks: readonly ChartWeekRef[];
  weeksError: string;
  weeksState: LoadState;
  onChooseSong: (entry: ChartEntry) => void;
  onMonthChange: (month: string) => void;
  onWeekChange: (chartDate: string) => void;
};

const movementLabels: Record<ChartMovement, string> = {
  down: "↓",
  new: "NEW",
  same: "→",
  unknown: "—",
  up: "↑",
};

function weekLabel(week: ChartWeekRef): string {
  const [, month, day] = week.chartDateIso.split("-");
  const published = week.publishedDateIso
    ? `${week.publishedDateIso.slice(5, 7)}/${week.publishedDateIso.slice(8, 10)} 公開`
    : `${week.publishedLabel} 公開`;
  return `${month}/${day} 付（${published}）`;
}

function formatFetchedAt(seconds: number): string {
  return new Intl.DateTimeFormat("ja-JP", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Asia/Tokyo",
  }).format(new Date(seconds * 1000));
}

export function ChartView({
  detail,
  detailError,
  detailState,
  monthOptions,
  selectedChartDate,
  selectedMonth,
  weeks,
  weeksError,
  weeksState,
  onChooseSong,
  onMonthChange,
  onWeekChange,
}: ChartViewProps) {
  return (
    <section aria-labelledby="chart-heading" className="screen-stack">
      <header className="page-heading">
        <div>
          <p className="eyebrow">Billboard JAPAN Hot 100</p>
          <h1 id="chart-heading" tabIndex={-1}>
            月から人気曲を見つける
          </h1>
        </div>
        <span className="status-pill status-live">実データ</span>
      </header>

      <div className="filter-card" aria-label="チャートの条件">
        <label className="field">
          <span>対象月</span>
          <select
            value={selectedMonth}
            onChange={(event) => onMonthChange(event.target.value)}
          >
            {monthOptions.map((month) => (
              <option key={month.value} value={month.value}>
                {month.label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>チャート週</span>
          <select
            value={selectedChartDate}
            disabled={weeksState !== "ready"}
            onChange={(event) => onWeekChange(event.target.value)}
          >
            {weeksState === "loading" && <option value="">読み込み中…</option>}
            {weeksState === "error" && <option value="">取得できません</option>}
            {weeksState === "empty" && (
              <option value="">この月の公開週はありません</option>
            )}
            {weeks.map((week) => (
              <option key={week.chartDate} value={week.chartDate}>
                {weekLabel(week)}
              </option>
            ))}
          </select>
        </label>

        <div className="filter-summary" aria-live="polite">
          <span>表示件数</span>
          <strong>
            {detailState === "ready" ? `${detail?.entries.length ?? 0}曲` : "—"}
          </strong>
        </div>
      </div>

      {weeksState === "error" && (
        <p className="inline-error" role="alert">
          {weeksError}
        </p>
      )}

      {detailState === "loading" && (
        <div className="loading-card" role="status">
          <span className="spinner" aria-hidden="true" />
          <p>Billboardからチャートを読み込んでいます…</p>
        </div>
      )}

      {detailState === "error" && (
        <div className="empty-state" role="alert">
          <span className="empty-icon">
            <InfoIcon />
          </span>
          <h2>チャートを取得できませんでした</h2>
          <p>{detailError}</p>
        </div>
      )}

      {detailState === "empty" && (
        <div className="empty-state">
          <span className="empty-icon">
            <MusicIcon />
          </span>
          <h2>この週のデータはありません</h2>
          <p>別の週を選んでください。</p>
        </div>
      )}

      {detailState === "ready" && detail && (
        <>
          <aside className="source-card" aria-label="データについて">
            <span className="source-icon">
              <InfoIcon />
            </span>
            <div>
              <strong>
                {detail.chartDate.slice(0, 4)}年
                {Number(detail.chartDate.slice(4, 6))}月
                {Number(detail.chartDate.slice(6, 8))}日付 Hot 100
              </strong>
              <p>
                {detail.publishedDateIso
                  ? `${detail.publishedDateIso} 公開分`
                  : "公開日は取得できませんでした"}
                ／取得 {formatFetchedAt(detail.fetchedAt)}
                {detail.cached ? "（保存済みの取得結果）" : "（今回取得）"}
              </p>
            </div>
            <a
              className="text-link source-link"
              href={detail.sourceUrl}
              rel="noreferrer"
              target="_blank"
            >
              公式ページ
              <ExternalLinkIcon />
            </a>
          </aside>

          <div className="data-card desktop-table-wrap">
            <table>
              <caption className="sr-only">
                Billboard JAPAN Hot 100 {detail.chartDate}
              </caption>
              <thead>
                <tr>
                  <th scope="col">順位</th>
                  <th scope="col">曲名 / アーティスト</th>
                  <th scope="col">前回</th>
                  <th scope="col">登場</th>
                  <th scope="col">
                    <span className="sr-only">操作</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {detail.entries.map((entry) => (
                  <tr key={`${entry.rank}-${entry.title}`}>
                    <td>
                      <span
                        className={entry.rank <= 3 ? "rank rank-top" : "rank"}
                      >
                        {entry.rank}
                      </span>
                      <span className={`movement movement-${entry.movement}`}>
                        {movementLabels[entry.movement]}
                      </span>
                    </td>
                    <td>
                      <strong className="song-title">{entry.title}</strong>
                      <span className="artist-name">{entry.artist}</span>
                    </td>
                    <td>
                      <span className="weeks-count">
                        {entry.previousRank ?? "—"}
                      </span>
                    </td>
                    <td>
                      <span className="weeks-count">
                        {entry.weeksOnChart === null
                          ? "—"
                          : `${entry.weeksOnChart}週`}
                      </span>
                    </td>
                    <td className="table-action">
                      <button
                        className="row-action"
                        type="button"
                        onClick={() => onChooseSong(entry)}
                      >
                        コメントを見る
                        <ArrowRightIcon />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mobile-card-list" aria-label="ランキング">
            {detail.entries.map((entry) => (
              <article
                className="song-card"
                key={`${entry.rank}-${entry.title}-mobile`}
              >
                <div className="song-card-main">
                  <span className={entry.rank <= 3 ? "rank rank-top" : "rank"}>
                    {entry.rank}
                  </span>
                  <div>
                    <h3>{entry.title}</h3>
                    <p>{entry.artist}</p>
                  </div>
                  <span className="weeks-count">
                    {entry.weeksOnChart === null
                      ? "—"
                      : `${entry.weeksOnChart}週`}
                  </span>
                </div>
                <button
                  className="row-action mobile-row-action"
                  type="button"
                  onClick={() => onChooseSong(entry)}
                >
                  コメントを見る
                  <ArrowRightIcon />
                </button>
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
