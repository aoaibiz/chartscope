"use client";

import { useEffect, useState } from "react";

// Every error the Worker can redirect here with must have a message. A code
// with no entry falls through to silence, which reads as "nothing happened".
const errorMessages = {
  cancelled: "Discordでの認証がキャンセルされました。",
  closed: "ChartScopeは現在、公開の準備中です。もうしばらくお待ちください。",
  expired: "ログイン操作の有効時間が切れました。もう一度お試しください。",
  failed: "Discordログインを完了できませんでした。もう一度お試しください。",
  forbidden:
    "このDiscordアカウントには利用権限がありません。許可されたDiscordサーバーに参加しているアカウントでお試しください。",
  unavailable: "Discordログインは現在準備中です。",
} as const;

type AuthError = keyof typeof errorMessages;

function readAuthError(): AuthError | null {
  const value = new URLSearchParams(window.location.search).get("error");
  return value && value in errorMessages ? (value as AuthError) : null;
}

function DiscordIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path
        d="M19.5 5.35A17.2 17.2 0 0 0 15.3 4l-.52 1.06a15.1 15.1 0 0 0-5.55 0L8.7 4a17.4 17.4 0 0 0-4.2 1.36C1.85 9.28 1.13 13.1 1.5 16.87a17 17 0 0 0 5.15 2.6l1.24-1.7a10.8 10.8 0 0 1-1.95-.94l.48-.37c3.76 1.74 7.84 1.74 11.55 0l.49.37c-.63.37-1.28.68-1.96.94l1.24 1.7a17 17 0 0 0 5.15-2.6c.44-4.37-.76-8.15-3.39-11.52ZM8.72 14.6c-1.13 0-2.06-1.04-2.06-2.31 0-1.28.91-2.32 2.06-2.32 1.16 0 2.08 1.05 2.06 2.32 0 1.27-.91 2.31-2.06 2.31Zm6.56 0c-1.13 0-2.06-1.04-2.06-2.31 0-1.28.91-2.32 2.06-2.32 1.16 0 2.08 1.05 2.06 2.32 0 1.27-.9 2.31-2.06 2.31Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function LoginScreen() {
  const [error, setError] = useState<AuthError | null>(null);

  useEffect(() => {
    setError(readAuthError());
  }, []);

  return (
    <main className="login-shell">
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-hero">
          <div className="login-brand">
            <span className="brand-mark login-brand-mark" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <div>
              <strong>ChartScope</strong>
              <span>Music research</span>
            </div>
          </div>
          <div className="login-value">
            <p className="login-kicker">CHART × COMMENTS</p>
            <h1 id="login-title">
              話題の曲と、その曲に集まった声を、ひとつの画面で。
            </h1>
            <ul>
              <li>Billboard JAPANの公式チャートを月・週から表示</li>
              <li>選んだ曲の動画から、実際のコメントを収集</li>
              <li>投稿日・投稿者・本文をCSVで保存</li>
            </ul>
          </div>
          <p className="login-prototype-note">
            コメント収集にはご自身のYouTube APIキーを使います。
          </p>
        </div>

        <div className="login-action">
          <div className="login-action-inner">
            <span className="login-mini-mark" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <p className="login-eyebrow">MEMBER ACCESS</p>
            <h2>ChartScopeにログイン</h2>
            <p className="login-lead">
              Discordアカウントで本人確認して、調査画面を開きます。
            </p>

            {error ? (
              <p className="login-error" role="alert">
                {errorMessages[error]}
              </p>
            ) : null}

            <a className="discord-login-button" href="/auth/discord/start">
              <DiscordIcon />
              Discordでログイン
            </a>
            <p className="login-safety">
              読み取るのはDiscordの基本プロフィールだけです。投稿・サーバー操作の
              権限は求めません。
            </p>
          </div>
        </div>
      </section>
    </main>
  );
}
