"use client";

import { useState } from "react";

import { CheckIcon, ExternalLinkIcon, LockIcon } from "./icons";
import {
  ApiError,
  deleteApiKey,
  saveApiKey,
  type CredentialStatus,
} from "@/lib/api-client";

type ConnectionViewProps = {
  credential: CredentialStatus | null;
  credentialError: string;
  csrfToken: string;
  onCredentialChanged: (status: CredentialStatus) => void;
};

const setupSteps = [
  {
    body: "Google Cloud コンソールでプロジェクトを作り、YouTube Data API v3 を有効にします。",
    href: "https://console.cloud.google.com/apis/library/youtube.googleapis.com",
    linkLabel: "YouTube Data API v3 を開く",
    number: "1",
    title: "APIを有効にする",
  },
  {
    body: "「認証情報」から APIキー を作ります。OAuthクライアントではなく、APIキーです。",
    href: "https://console.cloud.google.com/apis/credentials",
    linkLabel: "認証情報の画面を開く",
    number: "2",
    title: "APIキーを作る",
  },
  {
    body: "キーの制限で「YouTube Data API v3 のみ」を選びます。サーバーから使うため、ウェブサイト（リファラー）制限は選ばないでください。",
    href: null,
    linkLabel: null,
    number: "3",
    title: "キーに制限をかける",
  },
  {
    body: "下の欄に貼り付けて保存します。保存前に1回だけ疎通確認を行い、使えないキーは保存しません。",
    href: null,
    linkLabel: null,
    number: "4",
    title: "この画面で登録する",
  },
] as const;

function formatTimestamp(seconds: number | null): string {
  if (seconds === null) {
    return "—";
  }
  return new Intl.DateTimeFormat("ja-JP", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Tokyo",
  }).format(new Date(seconds * 1000));
}

export function ConnectionView({
  credential,
  credentialError,
  csrfToken,
  onCredentialChanged,
}: ConnectionViewProps) {
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [formError, setFormError] = useState("");
  const [formNotice, setFormNotice] = useState("");

  const connected = credential?.connected === true;
  const blocked =
    credential !== null &&
    (!credential.encryptionAvailable || !credential.storageAvailable);

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !csrfToken) {
      return;
    }
    setFormError("");
    setFormNotice("");
    setSaving(true);
    try {
      const status = await saveApiKey(apiKey.trim(), csrfToken);
      // The plaintext key never stays in component state after submit.
      setApiKey("");
      onCredentialChanged(status);
      setFormNotice("APIキーを保存しました。");
    } catch (error) {
      setFormError(
        error instanceof ApiError
          ? error.message
          : "APIキーを保存できませんでした。",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove() {
    if (removing || !csrfToken) {
      return;
    }
    setFormError("");
    setFormNotice("");
    setRemoving(true);
    try {
      const status = await deleteApiKey(csrfToken);
      onCredentialChanged(status);
      setFormNotice(
        "接続を解除しました。Google Cloud コンソール側でもキーを削除してください。",
      );
    } catch (error) {
      setFormError(
        error instanceof ApiError
          ? error.message
          : "接続を解除できませんでした。",
      );
    } finally {
      setRemoving(false);
    }
  }

  return (
    <section aria-labelledby="connection-heading" className="screen-stack">
      <header className="page-heading">
        <div>
          <p className="eyebrow">Secure connection</p>
          <h1 id="connection-heading" tabIndex={-1}>
            YouTube接続設定
          </h1>
        </div>
        <span
          className={connected ? "status-pill status-live" : "status-pill status-offline"}
        >
          {connected ? "接続済み" : "未接続"}
        </span>
      </header>

      {credentialError && (
        <p className="inline-error" role="alert">
          {credentialError}
        </p>
      )}

      {blocked && (
        <div className="empty-state" role="alert">
          <span className="empty-icon">
            <LockIcon />
          </span>
          <h2>いまは登録できません</h2>
          <p>
            {credential?.encryptionAvailable === false
              ? "暗号化キーが設定されていないため、APIキーを保存できません（平文では保存しません）。"
              : "保存先のデータベースが接続されていません。"}
          </p>
        </div>
      )}

      {connected && credential && (
        <div className="connection-hero">
          <span className="connection-icon">
            <CheckIcon />
          </span>
          <div>
            <p className="eyebrow">Registered key</p>
            <h2>••••••••{credential.last4}</h2>
            <p>
              登録 {formatTimestamp(credential.createdAt)}／確認{" "}
              {formatTimestamp(credential.verifiedAt)}
            </p>
          </div>
          <div className="connection-state">
            <span>本日の使用量（太平洋時間 {credential.quota.ptDate}）</span>
            <strong>
              {credential.quota.unitsUsed.toLocaleString("ja-JP")} / 10,000
            </strong>
            <span>
              動画検索 {credential.quota.searchCalls} / 100 回
            </span>
          </div>
        </div>
      )}

      {!connected && !blocked && (
        <>
          <ol className="connection-steps">
            {setupSteps.map((step) => (
              <li key={step.number}>
                <span>{step.number}</span>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
                {step.href && (
                  <a
                    className="text-link"
                    href={step.href}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {step.linkLabel}
                    <ExternalLinkIcon />
                  </a>
                )}
              </li>
            ))}
          </ol>

          <form className="credential-form" onSubmit={(event) => void handleSave(event)}>
            <label className="field" htmlFor="youtube-api-key">
              <span>YouTube Data API キー</span>
              <input
                autoComplete="off"
                id="youtube-api-key"
                name="youtubeApiKey"
                placeholder="AIza…"
                required
                spellCheck={false}
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
            </label>
            <button
              className="primary-button"
              disabled={saving || apiKey.trim().length === 0 || !csrfToken}
              type="submit"
            >
              {saving ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  確認しています…
                </>
              ) : (
                <>
                  キーを確認して保存
                  <LockIcon />
                </>
              )}
            </button>
          </form>
        </>
      )}

      <p aria-live="polite" className="form-status">
        {formNotice}
      </p>
      {formError && (
        <p className="inline-error" role="alert">
          {formError}
        </p>
      )}

      {connected && (
        <div className="settings-action-card">
          <div>
            <strong>接続を解除する</strong>
            <p>
              保存したキーを削除します。Google Cloud
              コンソール側でも削除すれば、完全に無効化できます。
            </p>
          </div>
          <button
            className="secondary-button"
            disabled={removing || !csrfToken}
            type="button"
            onClick={() => void handleRemove()}
          >
            {removing ? "解除中…" : "接続を解除"}
          </button>
        </div>
      )}

      <aside className="safety-note">
        <strong>この画面で守っていること</strong>
        <ul>
          <li>キーはこの画面だけで受け取り、チャットやURLには一切載せません</li>
          <li>保存はAES-256-GCMで暗号化し、暗号化できない時は保存を断ります</li>
          <li>保存後は末尾4桁と登録日時だけを表示し、キー本体は二度と表示しません</li>
          <li>キーはあなたのものです。いつでもここと Google 側の両方で無効にできます</li>
        </ul>
      </aside>
    </section>
  );
}
