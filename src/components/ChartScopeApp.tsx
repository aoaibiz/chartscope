"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ChartView } from "./ChartView";
import { CommentsView } from "./CommentsView";
import { ConnectionView } from "./ConnectionView";
import { ChartIcon, CommentIcon, SettingsIcon } from "./icons";
import {
  ApiError,
  fetchChartDetail,
  fetchChartWeeks,
  fetchCredentialStatus,
  type ChartDetailResponse,
  type CredentialStatus,
} from "@/lib/api-client";
import type { ChartEntry, ChartWeekRef } from "@/lib/billboard";

type View = "chart" | "comments" | "connection";
type Theme = "violet" | "blue" | "green";
type Surface = "member" | "owner";

type AuthAccount = {
  csrfToken: string;
  displayName: string;
  surface: Surface;
};

export type LoadState = "empty" | "error" | "loading" | "ready";

const navItems = [
  { id: "chart", label: "チャート", icon: ChartIcon },
  { id: "comments", label: "コメント", icon: CommentIcon },
  { id: "connection", label: "接続設定", icon: SettingsIcon },
] satisfies readonly {
  id: View;
  label: string;
  icon: typeof ChartIcon;
}[];

const themes = [
  { id: "violet", label: "バイオレット" },
  { id: "blue", label: "ブルー" },
  { id: "green", label: "グリーン" },
] satisfies readonly { id: Theme; label: string }[];

function isTheme(value: string | null): value is Theme {
  return value === "violet" || value === "blue" || value === "green";
}

function getStoredTheme(): Theme {
  try {
    const value = window.localStorage.getItem("chartscope_theme");
    return isTheme(value) ? value : "violet";
  } catch {
    return "violet";
  }
}

/** The current month and the 23 before it, newest first. */
export function buildMonthOptions(
  now: Date,
): { label: string; value: string }[] {
  const options: { label: string; value: string }[] = [];
  for (let offset = 0; offset < 24; offset += 1) {
    const date = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1),
    );
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    options.push({
      label: `${year}年${month}月`,
      value: `${year}-${String(month).padStart(2, "0")}`,
    });
  }
  return options;
}

function currentMonth(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function ChartScopeApp() {
  const [view, setView] = useState<View>("chart");
  const [theme, setTheme] = useState<Theme>("violet");
  const [authAccount, setAuthAccount] = useState<AuthAccount | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");

  const monthOptions = useMemo(() => buildMonthOptions(new Date()), []);
  const [selectedMonth, setSelectedMonth] = useState(() =>
    currentMonth(new Date()),
  );
  const [weeks, setWeeks] = useState<ChartWeekRef[]>([]);
  const [weeksState, setWeeksState] = useState<LoadState>("loading");
  const [weeksError, setWeeksError] = useState("");
  const [selectedChartDate, setSelectedChartDate] = useState("");
  const [detail, setDetail] = useState<ChartDetailResponse | null>(null);
  const [detailState, setDetailState] = useState<LoadState>("empty");
  const [detailError, setDetailError] = useState("");
  const [selectedEntry, setSelectedEntry] = useState<ChartEntry | null>(null);

  const [credential, setCredential] = useState<CredentialStatus | null>(null);
  const [credentialError, setCredentialError] = useState("");

  const contentRef = useRef<HTMLDivElement | null>(null);
  const shouldFocusViewRef = useRef(false);

  useEffect(() => {
    setTheme(getStoredTheme());
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/auth/me", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status === 401) {
          window.location.replace("/login");
          return;
        }
        if (!response.ok) {
          return;
        }
        const body = (await response.json()) as {
          authenticated?: unknown;
          csrfToken?: unknown;
          surface?: unknown;
          user?: { displayName?: unknown };
        };
        if (
          body.authenticated === true &&
          typeof body.csrfToken === "string" &&
          typeof body.user?.displayName === "string"
        ) {
          setAuthAccount({
            csrfToken: body.csrfToken,
            displayName: body.user.displayName,
            surface: body.surface === "member" ? "member" : "owner",
          });
        }
      })
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setAuthAccount(null);
        }
      });
    return () => controller.abort();
  }, []);

  const refreshCredential = useCallback(async () => {
    try {
      setCredential(await fetchCredentialStatus());
      setCredentialError("");
    } catch (error) {
      setCredential(null);
      setCredentialError(
        error instanceof ApiError
          ? error.message
          : "接続状態を確認できませんでした。",
      );
    }
  }, []);

  useEffect(() => {
    if (!authAccount) {
      return;
    }
    void refreshCredential();
  }, [authAccount, refreshCredential]);

  // Week list for the selected month.
  useEffect(() => {
    if (!authAccount) {
      return;
    }
    let cancelled = false;
    setWeeksState("loading");
    setWeeksError("");
    setWeeks([]);
    setSelectedChartDate("");
    setDetail(null);
    setDetailState("empty");
    setSelectedEntry(null);

    void fetchChartWeeks(selectedMonth)
      .then((response) => {
        if (cancelled) {
          return;
        }
        setWeeks(response.weeks);
        setWeeksState(response.weeks.length === 0 ? "empty" : "ready");
        const latest = response.weeks.at(-1);
        setSelectedChartDate(latest?.chartDate ?? "");
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setWeeks([]);
        setWeeksState("error");
        setWeeksError(
          error instanceof ApiError
            ? error.message
            : "チャートの週一覧を取得できませんでした。",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [authAccount, selectedMonth]);

  // Detail for the selected week.
  useEffect(() => {
    if (!authAccount || !selectedChartDate) {
      return;
    }
    let cancelled = false;
    setDetailState("loading");
    setDetailError("");
    setSelectedEntry(null);

    void fetchChartDetail(selectedMonth, selectedChartDate)
      .then((response) => {
        if (cancelled) {
          return;
        }
        setDetail(response);
        setDetailState(response.entries.length === 0 ? "empty" : "ready");
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setDetail(null);
        setDetailState("error");
        setDetailError(
          error instanceof ApiError
            ? error.message
            : "チャートを取得できませんでした。",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [authAccount, selectedChartDate, selectedMonth]);

  useEffect(() => {
    if (!shouldFocusViewRef.current) {
      return;
    }
    shouldFocusViewRef.current = false;
    const animationFrame = window.requestAnimationFrame(() => {
      contentRef.current?.querySelector<HTMLElement>("h1")?.focus();
    });
    return () => window.cancelAnimationFrame(animationFrame);
  }, [view]);

  function focusCurrentHeading() {
    window.requestAnimationFrame(() => {
      contentRef.current?.querySelector<HTMLElement>("h1")?.focus();
    });
  }

  function handleViewChange(nextView: View) {
    if (nextView === view) {
      focusCurrentHeading();
      return;
    }
    shouldFocusViewRef.current = true;
    setView(nextView);
  }

  function handleThemeChange(nextTheme: Theme) {
    setTheme(nextTheme);
    document.documentElement.dataset.theme = nextTheme;
    try {
      window.localStorage.setItem("chartscope_theme", nextTheme);
    } catch {
      // Theme persistence is optional; the visual change still succeeds.
    }
  }

  function handleChooseSong(entry: ChartEntry) {
    setSelectedEntry(entry);
    handleViewChange("comments");
  }

  async function handleLogout() {
    if (!authAccount || loggingOut) {
      return;
    }
    setLogoutError("");
    setLoggingOut(true);
    try {
      const response = await fetch("/auth/logout", {
        credentials: "same-origin",
        headers: { "x-csrf-token": authAccount.csrfToken },
        method: "POST",
      });
      if (response.status === 204) {
        window.location.assign("/login");
        return;
      }
      setLogoutError(
        "ログアウトできませんでした。時間をおいて、もう一度お試しください。",
      );
    } catch {
      setLogoutError(
        "ログアウトできませんでした。通信を確認して、もう一度お試しください。",
      );
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-block">
          <span className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <div>
            <strong>ChartScope</strong>
            <span>Music research</span>
          </div>
        </div>

        <nav aria-label="メインメニュー" className="main-nav">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                aria-current={view === item.id ? "page" : undefined}
                className={
                  view === item.id ? "nav-item nav-item-active" : "nav-item"
                }
                key={item.id}
                type="button"
                onClick={() => handleViewChange(item.id)}
              >
                <Icon />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="account-panel">
          <span className="account-avatar" aria-hidden="true">
            {authAccount?.displayName.trim().charAt(0).toUpperCase() || "…"}
          </span>
          <span className="account-copy">
            <strong>{authAccount?.displayName ?? "認証確認中"}</strong>
            <span>Discord account</span>
          </span>
          <button
            aria-label="ログアウト"
            className="account-logout"
            disabled={!authAccount || loggingOut}
            type="button"
            onClick={() => void handleLogout()}
          >
            {loggingOut ? "処理中…" : "ログアウト"}
          </button>
        </div>

        <div className="sidebar-footer">
          <p>アクセントカラー</p>
          <div className="theme-picker">
            {themes.map((item) => (
              <button
                aria-label={`${item.label}に変更`}
                aria-pressed={theme === item.id}
                className={`theme-swatch theme-${item.id}`}
                key={item.id}
                title={item.label}
                type="button"
                onClick={() => handleThemeChange(item.id)}
              >
                <span className="sr-only">{item.label}</span>
              </button>
            ))}
          </div>
        </div>
      </aside>

      <main className="main-content">
        <div className="mobile-topbar">
          <div className="brand-block">
            <span className="brand-mark" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <strong>ChartScope</strong>
          </div>
          <button
            className="mobile-account-button"
            disabled={!authAccount || loggingOut}
            type="button"
            onClick={() => void handleLogout()}
          >
            <span aria-hidden="true">
              {authAccount?.displayName.trim().charAt(0).toUpperCase() || "…"}
            </span>
            {loggingOut ? "処理中…" : "ログアウト"}
          </button>
        </div>
        <div className="content-frame" ref={contentRef}>
          {logoutError && (
            <p className="logout-error" role="alert">
              {logoutError}
            </p>
          )}
          {view === "chart" && (
            <ChartView
              detail={detail}
              detailError={detailError}
              detailState={detailState}
              monthOptions={monthOptions}
              selectedChartDate={selectedChartDate}
              selectedMonth={selectedMonth}
              weeks={weeks}
              weeksError={weeksError}
              weeksState={weeksState}
              onChooseSong={handleChooseSong}
              onMonthChange={setSelectedMonth}
              onWeekChange={setSelectedChartDate}
            />
          )}
          {view === "comments" && (
            <CommentsView
              credential={credential}
              csrfToken={authAccount?.csrfToken ?? ""}
              selectedEntry={selectedEntry}
              onBackToChart={() => handleViewChange("chart")}
              onCredentialChanged={() => void refreshCredential()}
              onOpenConnection={() => handleViewChange("connection")}
            />
          )}
          {view === "connection" && (
            <ConnectionView
              credential={credential}
              credentialError={credentialError}
              csrfToken={authAccount?.csrfToken ?? ""}
              onCredentialChanged={setCredential}
            />
          )}
        </div>
      </main>
    </div>
  );
}
